import { EventEmitter } from 'node:events';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';
import { warmReverseGeocodeCache } from './geocode.service.js';
import { batteryFlowConfig } from '../config/batteryFlow.config.js';

const BASE_URL = (process.env.BATTERYFLOW_BASE_URL || 'https://mobility.batteryflow.io/api/external/v1').replace(/\/+$/, '');
const API_KEY = process.env.BATTERYFLOW_API_KEY || '';
const VEHICLES_TTL_MS = Number(process.env.BATTERYFLOW_VEHICLES_TTL_MS) || 24 * 60 * 60 * 1000;
const LIVE_POLL_MS = Number(process.env.BATTERYFLOW_LIVE_POLL_MS) || 10 * 1000;
const EFFICIENCY_TTL_MS = Number(process.env.BATTERYFLOW_EFFICIENCY_TTL_MS) || 15 * 60 * 1000;
const SOH_1Y_TTL_MS = Number(process.env.BATTERYFLOW_SOH_1Y_TTL_MS) || 60 * 60 * 1000;

let vehiclesCache = { data: null, fetchedAt: 0 };
let liveCache = { data: null, fetchedAt: 0, refreshAfterMs: 10_000 };
let efficiencyCache = { map: new Map(), fetchedAt: 0 };
let efficiencyInflight = null;
const soh1YCache = new Map();
const soh1YInflight = new Map();
const timelineCache = new Map();
const timelineInflight = new Map();
let pollTimer = null;
let pollerRunning = false;
let lastChangedAt = null;

const liveEmitter = new EventEmitter();
liveEmitter.setMaxListeners(100);
const prevLiveFingerprints = new Map();

const buildLiveFingerprint = (v = {}) => JSON.stringify([
  v.state ?? null,
  v.observed_at ?? null,
  v.soc_pct ?? null,
  v.soc_observed_at ?? null,
  v.position?.lat ?? null,
  v.position?.lon ?? null,
  v.position?.speed_kmph ?? null,
  v.position?.heading_deg ?? null,
  v.ignition ?? null,
  v.odometer_km ?? null,
]);

const recordLiveChanges = (vehicles = [], meta = {}) => {
  if (!Array.isArray(vehicles) || vehicles.length === 0) return [];
  const changedVehicles = [];
  for (const v of vehicles) {
    const id = v?.vehicle_id || v?.id;
    if (!id) continue;
    const fp = buildLiveFingerprint(v);
    if (prevLiveFingerprints.get(id) !== fp) {
      prevLiveFingerprints.set(id, fp);
      changedVehicles.push(v);
    }
  }
  warmReverseGeocodeCache(vehicles);
  if (changedVehicles.length > 0) {
    lastChangedAt = new Date().toISOString();
    liveEmitter.emit('change', {
      changedVehicles,
      serverTime: meta.serverTime || lastChangedAt,
      refreshAfterS: Number(meta.refreshAfterS) || 10,
      changedAt: lastChangedAt,
    });
  }
  return changedVehicles;
};

export function subscribeLiveChanges(handler) {
  liveEmitter.on('change', handler);
  return () => liveEmitter.off('change', handler);
}

export function getLastLiveChangeAt() {
  return lastChangedAt;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const buildUrl = (path, query = {}) => {
  const url = new URL(`${BASE_URL}${path.startsWith('/') ? path : `/${path}`}`);
  Object.entries(query).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') {
      url.searchParams.set(k, String(v));
    }
  });
  return url.toString();
};

const ensureIsoWithTz = (value) => {
  if (!value) return undefined;
  const str = String(value).trim();
  if (/([zZ]|[+-]\d{2}:\d{2})$/.test(str)) return str;
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) {
    throw new ApiError(400, `Invalid timestamp "${value}". Must be ISO 8601 with timezone (Z or +05:30).`);
  }
  return d.toISOString();
};

export async function callBatteryFlow(path, query = {}, attempt = 0) {
  if (!API_KEY) {
    throw new ApiError(500, 'BATTERYFLOW_API_KEY is not configured on the server');
  }

  const url = buildUrl(path, query);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(batteryFlowConfig.timeoutMs),
  });

  if (res.status === 429 && attempt < 3) {
    const retryAfter = Number(res.headers.get('retry-after')) || 2;
    logger.warn(`BatteryFlow 429 rate limit on ${path}; retrying in ${retryAfter}s`);
    await sleep(retryAfter * 1000);
    return callBatteryFlow(path, query, attempt + 1);
  }

  if (res.status === 503 && attempt < 3) {
    const backoffMs = 500 * Math.pow(2, attempt);
    logger.warn(`BatteryFlow 503 on ${path}; retrying in ${backoffMs}ms`);
    await sleep(backoffMs);
    return callBatteryFlow(path, query, attempt + 1);
  }

  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { detail: text };
  }

  if (!res.ok) {
    const detail = body?.detail || body?.message || `BatteryFlow upstream error (${res.status})`;
    const ref = body?.ref;
    if (res.status === 403) {
      throw new ApiError(502, `BatteryFlow IP not allowlisted (must call from 168.144.122.6): ${detail}`);
    }
    if (res.status === 401) {
      throw new ApiError(502, `BatteryFlow API key invalid or revoked: ${detail}`);
    }
    if (res.status === 404) {
      throw new ApiError(404, `Vehicle not found in BatteryFlow: ${detail}`);
    }
    if (res.status === 400) {
      throw new ApiError(400, detail);
    }
    throw new ApiError(res.status >= 500 ? 502 : res.status, ref ? `${detail} (ref: ${ref})` : detail);
  }

  return body;
}

// 1. Fleet roster (cached 24h unless forceRefresh = true)
export async function getFleetVehicles(forceRefresh = false) {
  const fresh = vehiclesCache.data && Date.now() - vehiclesCache.fetchedAt < VEHICLES_TTL_MS;
  if (!forceRefresh && fresh) {
    return { vehicles: vehiclesCache.data, cached: true, fetchedAt: vehiclesCache.fetchedAt };
  }

  const raw = await callBatteryFlow('/vehicles');
  const list = Array.isArray(raw) ? raw : raw?.vehicles || raw?.data || [];
  vehiclesCache = { data: list, fetchedAt: Date.now() };
  return { vehicles: list, cached: false, fetchedAt: vehiclesCache.fetchedAt };
}

// 2. Whole-fleet live state (respects refresh_after_s, shared across all UI clients)
export async function getFleetLive({ ids, forceRefresh = false } = {}) {
  if (Array.isArray(ids) && ids.length > 0) {
    const chunk = ids.slice(0, 500).join(',');
    const raw = await callBatteryFlow('/vehicles/live', { ids: chunk });
    return raw;
  }

  const fresh = liveCache.data && Date.now() - liveCache.fetchedAt < liveCache.refreshAfterMs;
  if (!forceRefresh && fresh) {
    return { ...liveCache.data, cached: true };
  }

  const raw = await callBatteryFlow('/vehicles/live');
  const refreshAfterS = Number(raw?.refresh_after_s) || 10;
  liveCache = {
    data: raw,
    fetchedAt: Date.now(),
    refreshAfterMs: Math.max(refreshAfterS * 1000, 10_000),
  };
  recordLiveChanges(raw?.vehicles || [], {
    serverTime: raw?.server_time,
    refreshAfterS,
  });
  return { ...raw, cached: false };
}

// 3. Single-vehicle live state (on demand when drawer opens/refreshes)
export async function getVehicleLive(vehicle) {
  const raw = await callBatteryFlow(`/vehicles/${encodeURIComponent(vehicle)}/live`);
  const id = raw?.vehicle_id || raw?.id;
  if (id) {
    if (Array.isArray(liveCache.data?.vehicles)) {
      const idx = liveCache.data.vehicles.findIndex((v) => (v.vehicle_id || v.id) === id);
      if (idx >= 0) liveCache.data.vehicles[idx] = raw;
    }
    recordLiveChanges([raw], {
      serverTime: raw?.server_time,
      refreshAfterS: liveCache.refreshAfterMs / 1000,
    });
  }
  return raw;
}

// 4. Single-vehicle battery series (interval: 1m | 5m | 15m | 1h)
export async function getVehicleBattery(vehicle, { from, to, interval = '1h' } = {}) {
  const allowed = new Set(['1m', '5m', '15m', '1h']);
  if (!allowed.has(interval)) {
    throw new ApiError(400, 'interval must be one of 1m, 5m, 15m, 1h');
  }
  return callBatteryFlow(`/vehicles/${encodeURIComponent(vehicle)}/battery`, {
    from: ensureIsoWithTz(from),
    to: ensureIsoWithTz(to),
    interval,
  });
}

const extractSohValue = (b = {}) => {
  const raw = b.soh_mean ?? b.soh ?? b.soh_pct;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') {
    const val = raw.mean ?? raw.avg ?? raw.max ?? raw.min ?? null;
    return typeof val === 'number' && !Number.isNaN(val) ? val : null;
  }
  const num = Number(raw);
  return Number.isNaN(num) ? null : num;
};

const extractCyclesValue = (b = {}) => {
  const raw = b.bms_cycle_count ?? b.cycle_count ?? b.cycles;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') {
    const val = raw.max ?? raw.mean ?? raw.min ?? null;
    return typeof val === 'number' && !Number.isNaN(val) ? Math.round(val) : null;
  }
  const num = Number(raw);
  return Number.isNaN(num) ? null : Math.round(num);
};

/**
 * Fetches 1 year (365 days) of SoH history in 30-day chunks (BatteryFlow max 31d/call)
 * and aggregates into monthly points, cached for 1 hour per vehicle.
 */
export async function getVehicleSohHistory1Y(vehicle, { maxCapacityKwh = 12.8 } = {}) {
  const cached = soh1YCache.get(vehicle);
  if (cached && Date.now() - cached.fetchedAt < SOH_1Y_TTL_MS) {
    return cached.data;
  }
  if (soh1YInflight.has(vehicle)) {
    return soh1YInflight.get(vehicle);
  }

  const request = (async () => {
    const nowMs = Date.now();
    const chunkMs = 30 * 24 * 60 * 60 * 1000;
    const totalDaysMs = 365 * 24 * 60 * 60 * 1000;
    const windows = [];
    for (let end = nowMs; end > nowMs - totalDaysMs; end -= chunkMs) {
      const start = Math.max(nowMs - totalDaysMs, end - chunkMs);
      windows.push({
        from: new Date(start).toISOString(),
        to: new Date(end).toISOString(),
      });
    }
    windows.reverse();

    const allBuckets = [];
    const batchSize = 4;
    for (let i = 0; i < windows.length; i += batchSize) {
      const batch = windows.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map((w) => getVehicleBattery(vehicle, { from: w.from, to: w.to, interval: '1h' }))
      );
      for (const res of results) {
        if (res.status !== 'fulfilled' || !res.value) continue;
        const rows = Array.isArray(res.value)
          ? res.value
          : res.value?.buckets || res.value?.series || res.value?.data || [];
        allBuckets.push(...rows);
      }
    }

    const monthlyMap = new Map();
    for (const b of allBuckets) {
      const soh = extractSohValue(b);
      if (soh === null) continue;
      const ts = b.start || b.bucket_start || b.timestamp || b.time;
      if (!ts) continue;
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) continue;
      const monthKey = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
      }).format(d);
      const cycles = extractCyclesValue(b);
      const prev = monthlyMap.get(monthKey);
      if (!prev || d.getTime() >= prev.tsMs) {
        monthlyMap.set(monthKey, {
          monthKey,
          tsMs: d.getTime(),
          timestamp: ts,
          soh: Number(soh.toFixed(1)),
          cycles,
        });
      }
    }

    const points = [...monthlyMap.values()]
      .sort((a, b) => a.tsMs - b.tsMs)
      .map(({ timestamp, soh, cycles }) => ({ timestamp, soh, cycles }));

    const latestPoint = points[points.length - 1] || null;
    const currentSoh = latestPoint?.soh ?? null;
    const cap = Number(maxCapacityKwh) || 12.8;

    const summary = {
      soh: currentSoh,
      cycles: latestPoint?.cycles ?? null,
      maxCapacityKwh: cap,
      retainedKwh: currentSoh != null ? Number(((currentSoh / 100) * cap).toFixed(1)) : null,
      points,
    };

    soh1YCache.set(vehicle, { data: summary, fetchedAt: Date.now() });
    return summary;
  })().finally(() => {
    soh1YInflight.delete(vehicle);
  });

  soh1YInflight.set(vehicle, request);
  return request;
}

// 5. Single-vehicle timeline (trips, stops, charging sessions; max 7 days/call)
export async function getVehicleTimeline(vehicle, { from, to } = {}) {
  const safeFrom = ensureIsoWithTz(from);
  const safeTo = ensureIsoWithTz(to);
  // Bucket timestamps to 1-minute resolution so requests across drawer tabs
  // (live-tab, trips, charging, parking) share the 30s timeline cache.
  const fromBucket = safeFrom ? Math.floor(Date.parse(safeFrom) / 60_000) : '';
  const toBucket = safeTo ? Math.floor(Date.parse(safeTo) / 60_000) : '';
  const key = `${vehicle}:${fromBucket}:${toBucket}`;
  const cached = timelineCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < 30_000) return cached.data;

  if (timelineInflight.has(key)) {
    return timelineInflight.get(key);
  }

  const request = callBatteryFlow(`/vehicles/${encodeURIComponent(vehicle)}/timeline`, { from: safeFrom, to: safeTo })
    .then((data) => {
      timelineCache.set(key, { data, fetchedAt: Date.now() });
      if (timelineCache.size > 500) {
        const oldestKey = timelineCache.keys().next().value;
        timelineCache.delete(oldestKey);
      }
      return data;
    })
    .finally(() => {
      timelineInflight.delete(key);
    });

  timelineInflight.set(key, request);
  return request;
}

// 6. Single-vehicle GPS locations with automatic next_cursor pagination (max 24h/call, 90d history)
export async function getVehicleLocations(vehicle, { from, to, limit = 1000, maxPages = 10 } = {}) {
  const safeFrom = ensureIsoWithTz(from);
  const safeTo = ensureIsoWithTz(to);
  const allPoints = [];
  let cursor = undefined;
  let pages = 0;

  do {
    const res = await callBatteryFlow(`/vehicles/${encodeURIComponent(vehicle)}/locations`, {
      from: safeFrom,
      to: safeTo,
      limit: Math.min(Number(limit) || 1000, 1000),
      cursor,
    });
    const rows = Array.isArray(res) ? res : res?.locations || res?.positions || res?.data || [];
    allPoints.push(...rows);
    cursor = res?.next_cursor || null;
    pages += 1;
  } while (cursor && pages < maxPages);

  return { points: allPoints, next_cursor: cursor };
}

// 7. Single-vehicle daily summaries (Asia/Kolkata, max 90 days/call)
export async function getVehicleDaily(vehicle, { from, to } = {}) {
  return callBatteryFlow(`/vehicles/${encodeURIComponent(vehicle)}/daily`, {
    from: ensureIsoWithTz(from),
    to: ensureIsoWithTz(to),
  });
}

export function getCachedEfficiencyMap() {
  return efficiencyCache.map;
}

/**
 * Computes 30-day distance-weighted efficiency (Wh/km) from BatteryFlow `/vehicles/:id/daily`
 * (matching the BatteryFlow dashboard) and caches it for 15 minutes.
 */
export async function getFleetEfficiencyMap(vehicles = [], { forceRefresh = false } = {}) {
  const fresh = efficiencyCache.map.size > 0 && Date.now() - efficiencyCache.fetchedAt < EFFICIENCY_TTL_MS;
  if (!forceRefresh && fresh) {
    return efficiencyCache.map;
  }
  if (efficiencyInflight) {
    return efficiencyInflight;
  }

  efficiencyInflight = (async () => {
    const fleet = Array.isArray(vehicles) && vehicles.length > 0
      ? vehicles
      : (await getFleetVehicles(false)).vehicles;

    const to = liveCache.data?.server_time || new Date().toISOString();
    const from = new Date(Date.parse(to) - 30 * 24 * 60 * 60 * 1000).toISOString();

    const nextMap = new Map();
    const batchSize = 5;
    for (let i = 0; i < fleet.length; i += batchSize) {
      const batch = fleet.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map(async (v) => {
          const id = v.vehicle_id || v.id;
          if (!id) return null;
          const daily = await getVehicleDaily(id, { from, to });
          const rows = Array.isArray(daily) ? daily : daily?.days || daily?.daily || daily?.data || [];
          const totalDistKm = rows.reduce((sum, d) => sum + (Number(d.distance_km) || 0), 0);
          const totalEnergyKwh = rows.reduce((sum, d) => sum + (Number(d.energy_used_kwh) || 0), 0);
          if (totalDistKm <= 0 || totalEnergyKwh <= 0) return null;
          return {
            id,
            whPerKm: Math.round((totalEnergyKwh / totalDistKm) * 1000),
            source: 'batteryflow_30d',
          };
        })
      );

      for (const res of results) {
        if (res.status === 'fulfilled' && res.value) {
          nextMap.set(res.value.id, {
            whPerKm: res.value.whPerKm,
            source: res.value.source,
          });
        }
      }
    }

    efficiencyCache = { map: nextMap, fetchedAt: Date.now() };
    return nextMap;
  })().finally(() => {
    efficiencyInflight = null;
  });

  return efficiencyInflight;
}

// Background poller matching BatteryFlow refresh_after_s (default 10s)
export function startLiveTelemetryPoller() {
  if (pollerRunning || !API_KEY) return;
  pollerRunning = true;

  const scheduleNext = (delayMs) => {
    if (!pollerRunning) return;
    pollTimer = setTimeout(run, delayMs);
    pollTimer.unref?.();
  };

  const run = async () => {
    let nextDelayMs = LIVE_POLL_MS;
    try {
      const res = await getFleetLive({ forceRefresh: true });
      const serverRefreshMs = Number(res?.refresh_after_s) * 1000;
      if (!Number.isNaN(serverRefreshMs) && serverRefreshMs >= 5_000) {
        nextDelayMs = Math.max(serverRefreshMs, LIVE_POLL_MS);
      }
    } catch (err) {
      logger.warn(`BatteryFlow live poll skipped: ${err.message}`);
    } finally {
      scheduleNext(nextDelayMs);
    }
  };

  run();
  logger.info(`BatteryFlow live poller started (${LIVE_POLL_MS}ms base interval)`);
}

export function stopLiveTelemetryPoller() {
  pollerRunning = false;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}
