import VehicleMetadata from '../models/Vehicle.js';
import * as bf from './batteryFlow.service.js';
import ApiError from '../utils/ApiError.js';
import { calculateEsgImpact, esgFactors as factors } from '../config/esg.config.js';

const DAY_MS = 86_400_000;
const MAX_DAILY_WINDOW_DAYS = 90;
const DAILY_CACHE_TTL_MS = 10 * 60 * 1000;
const DAILY_CONCURRENCY = 10;
const IST = 'Asia/Kolkata';

const vehicleDailyCache = new Map();
const inFlightVehicleDaily = new Map();
const dateInIst = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(date);
const istStart = (date) => new Date(`${date}T00:00:00.000+05:30`);
const numeric = (...values) => {
  for (const value of values) {
    if (value === null || value === undefined || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

const depotAllowed = (record, user) => {
  if (user.role === 'super_admin' || !Array.isArray(user.depotIds) || user.depotIds.includes('*')) return true;
  const allowed = new Set(user.depotIds.map((id) => String(id).toLowerCase().trim()));
  return [record.hubId, record.hubKey, record.customerHubName, record.hubName, record.location]
    .filter(Boolean)
    .some((value) => allowed.has(String(value).toLowerCase().trim()));
};

const rowsFrom = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const hasDate = ['date', 'day', 'summary_date', 'local_date', 'date_local', 'summary_day', 'started_at'].some((key) => raw[key] != null);
  const hasDistance = ['distance_km', 'total_distance_km', 'distanceKm', 'daily_distance_km', 'distance'].some((key) => raw[key] != null);
  if (hasDate && hasDistance) return [raw];
  for (const key of ['daily', 'daily_summaries', 'dailySummaries', 'summaries', 'days', 'items', 'results', 'data']) {
    if (raw[key] !== undefined) {
      const rows = rowsFrom(raw[key]);
      if (rows.length) return rows;
    }
  }
  return [];
};

const getDistance = (row) => numeric(row.distance_km, row.total_distance_km, row.daily_distance_km, row.distanceKm, row.distance?.km, row.distance);
const getEnergy = (row) => numeric(row.energy_kwh, row.energy_used_kwh, row.energy_consumed_kwh, row.total_energy_kwh, row.total_energy_used_kwh, row.energyKwh, row.energy?.kwh, row.energy);
const getDay = (row) => {
  const value = row.date || row.day || row.summary_date || row.local_date || row.date_local || row.summary_day || row.started_at || row.timestamp;
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : dateInIst(parsed);
};

const runLimited = async (items, limit, fn) => {
  const output = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      try { output[index] = await fn(items[index]); }
      catch (error) { output[index] = { error }; }
    }
  }));
  return output;
};

const getVehicleDaily90d = async (vehicleId, { from, to, cacheBucket }) => {
  const cacheKey = `${vehicleId}:${cacheBucket}`;
  const nowMs = Date.now();
  const cached = vehicleDailyCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    return cached.rows;
  }

  if (inFlightVehicleDaily.has(cacheKey)) {
    return inFlightVehicleDaily.get(cacheKey);
  }

  const promise = bf.getVehicleDaily(vehicleId, {
    from: from.toISOString(),
    to: to.toISOString(),
  })
    .then((raw) => {
      const rows = rowsFrom(raw);
      vehicleDailyCache.set(cacheKey, { rows, expiresAt: Date.now() + DAILY_CACHE_TTL_MS });
      return rows;
    })
    .finally(() => {
      inFlightVehicleDaily.delete(cacheKey);
    });

  inFlightVehicleDaily.set(cacheKey, promise);
  return promise;
};

export async function calculateEsgReport({ period = '3m', depot = 'all', user }) {
  const days = { '7d': 7, '30d': 30, '3m': 90 }[period];
  if (!days) throw new ApiError(400, 'period must be one of 7d, 30d, or 3m');
  const now = new Date();
  const toDate = dateInIst(now);
  const fromDate = dateInIst(new Date(istStart(toDate).getTime() - (days - 1) * DAY_MS));
  const from = istStart(fromDate);

  const [{ vehicles: roster }, metadata] = await Promise.all([
    bf.getFleetVehicles(false),
    VehicleMetadata.find({}).lean(),
  ]);
  const metaById = new Map(metadata.filter((m) => m.vehicleId).map((m) => [m.vehicleId, m]));
  const metaByDevice = new Map(metadata.filter((m) => m.deviceId).map((m) => [String(m.deviceId).toUpperCase(), m]));
  let vehicles = roster.map((vehicle) => {
    const id = vehicle.vehicle_id || vehicle.id;
    const meta = metaById.get(id) || metaByDevice.get(String(vehicle.imei || '').toUpperCase()) || {};
    const hub = vehicle.hub || {};
    const record = {
      ...meta,
      hubId: meta.hubId || hub.hub_id || vehicle.hub_id,
      hubName: meta.hubName || (typeof hub === 'string' ? hub : hub.name) || vehicle.hub_name,
      customerHubName: meta.customerHubName || vehicle.customer_hub_name,
      location: meta.location || vehicle.location,
    };
    return { id, meta, record };
  }).filter(({ id, meta, record }) => id && !meta.archived && depotAllowed(record, user));

  if (depot !== 'all') {
    const wanted = depot.toLowerCase().trim();
    const aliases = {
      pune: ['pune'],
      okhla: ['okhla'],
      blr: ['blr', 'bengaluru', 'bangalore'],
    }[wanted] || [wanted];
    vehicles = vehicles.filter(({ record }) =>
      [record.hubId, record.hubName, record.customerHubName, record.location].some((value) => {
        const candidate = String(value || '').toLowerCase().trim();
        return candidate && aliases.some((alias) => candidate === alias || candidate.includes(alias) || alias.includes(candidate));
      })
    );
  }

  const from90Date = dateInIst(new Date(istStart(toDate).getTime() - (MAX_DAILY_WINDOW_DAYS - 1) * DAY_MS));
  const from90 = istStart(from90Date);
  const end = now;
  const results = await runLimited(vehicles, DAILY_CONCURRENCY, (vehicle) =>
    getVehicleDaily90d(vehicle.id, { from: from90, to: end, cacheBucket: toDate })
  );

  const daily = new Map();
  let failedRequests = 0;
  let summaryRows = 0;
  let rowsWithDistance = 0;
  let rowsWithEnergy = 0;
  for (const result of results) {
    if (result?.error) { failedRequests += 1; continue; }
    for (const row of result) {
      const day = getDay(row);
      if (!day || day < fromDate || day > toDate) continue;
      const distance = getDistance(row);
      const energy = getEnergy(row);
      const current = daily.get(day) || { distance: 0, energy: 0, distanceRows: 0, energyRows: 0, summaryRows: 0 };
      if (distance !== null) { current.distance += distance; current.distanceRows += 1; rowsWithDistance += 1; }
      if (energy !== null) { current.energy += energy; current.energyRows += 1; rowsWithEnergy += 1; }
      summaryRows += 1;
      current.summaryRows += 1;
      daily.set(day, current);
    }
  }

  const trendMap = new Map();
  for (const [date, row] of [...daily.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const dayDate = istStart(date);
    const elapsedDays = Math.floor((dayDate.getTime() - from.getTime()) / DAY_MS);
    const key = period === '7d' ? date : period === '30d' ? `week-${Math.floor(elapsedDays / 7) + 1}` : date.slice(0, 7);
    const label = period === '7d'
      ? new Intl.DateTimeFormat('en', { timeZone: IST, weekday: 'short' }).format(dayDate)
      : period === '30d'
        ? `Week ${Math.floor(elapsedDays / 7) + 1}`
        : new Intl.DateTimeFormat('en', { timeZone: IST, month: 'short' }).format(dayDate);
    const bucket = trendMap.get(key) || { label, distanceKm: 0, energyKwh: 0, distanceRows: 0, energyRows: 0, summaryRows: 0 };
    bucket.distanceKm += row.distance;
    bucket.energyKwh += row.energy;
    bucket.distanceRows += row.distanceRows;
    bucket.energyRows += row.energyRows;
    bucket.summaryRows += row.summaryRows;
    trendMap.set(key, bucket);
  }

  if (period === '3m') {
    const [firstYear, firstMonth] = fromDate.slice(0, 7).split('-').map(Number);
    const [lastYear, lastMonth] = toDate.slice(0, 7).split('-').map(Number);
    for (let index = firstYear * 12 + firstMonth - 1; index <= lastYear * 12 + lastMonth - 1; index += 1) {
      const year = Math.floor(index / 12);
      const month = (index % 12) + 1;
      const key = `${year}-${String(month).padStart(2, '0')}`;
      if (!trendMap.has(key)) {
        const date = new Date(Date.UTC(year, month - 1, 15));
        const label = new Intl.DateTimeFormat('en', { timeZone: IST, month: 'short' }).format(date);
        trendMap.set(key, { label, distanceKm: 0, energyKwh: 0, distanceRows: 0, energyRows: 0, summaryRows: 0 });
      }
    }
  }

  const distance = [...daily.values()].reduce((sum, row) => sum + row.distance, 0);
  const energy = [...daily.values()].reduce((sum, row) => sum + row.energy, 0);
  const distanceKm = rowsWithDistance ? distance : null;
  const energyKwh = rowsWithEnergy ? energy : null;
  const impact = calculateEsgImpact(distanceKm, energyKwh);

  return {
    period, depot, from: from.toISOString(), to: end.toISOString(), generatedAt: new Date().toISOString(),
    metrics: {
      distanceKm: distanceKm === null ? null : Number(distanceKm.toFixed(2)),
      energyKwh: energyKwh === null ? null : Number(energyKwh.toFixed(2)),
      co2AvoidedKg: impact.co2AvoidedKg === null ? null : Number(impact.co2AvoidedKg.toFixed(2)),
      dieselSavedLiters: impact.dieselSavedLiters === null ? null : Number(impact.dieselSavedLiters.toFixed(2)),
      treesEquivalent: impact.treesEquivalent === null ? null : Number(impact.treesEquivalent.toFixed(1)),
      costSavingsInr: impact.costSavingsInr === null ? null : Number(impact.costSavingsInr.toFixed(2)),
    },
    trend: [...trendMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => ({
      label: row.label,
      hasData: row.summaryRows > 0,
      distanceKm: Number(row.distanceKm.toFixed(2)),
      energyKwh: Number(row.energyKwh.toFixed(2)),
      co2AvoidedKg: row.distanceRows && row.energyRows ? Number(((row.distanceKm / factors.dieselKmPerLiter * factors.dieselKgCo2PerLiter) - row.energyKwh * factors.gridKgCo2PerKwh).toFixed(2)) : null,
      dieselSavedLiters: Number((row.distanceRows ? row.distanceKm / factors.dieselKmPerLiter : 0).toFixed(2)),
    })),
    dataQuality: { vehicles: vehicles.length, dailySummaryRequests: vehicles.length, failedRequests, summaryRows, rowsWithDistance, rowsWithEnergy },
    coverage: {
      firstSummaryDate: daily.size ? [...daily.keys()].sort()[0] : null,
      lastSummaryDate: daily.size ? [...daily.keys()].sort().at(-1) : null,
      monthsWithSummaries: [...trendMap.values()].filter((row) => row.summaryRows > 0).length,
      monthsInRange: period === '3m' ? trendMap.size : null,
    },
    methodology: { isEstimate: true, currency: 'INR', factors },
  };
}
