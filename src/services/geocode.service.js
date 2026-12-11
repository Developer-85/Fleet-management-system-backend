import logger from '../utils/logger.js';

const NOMINATIM_URL = (process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
const USER_AGENT = process.env.NOMINATIM_USER_AGENT || 'ElectrieFleetBackend/1.0';
const CACHE_TTL_MS = Number(process.env.GEOCODE_CACHE_TTL_MS) || 24 * 60 * 60 * 1000;
const MIN_INTERVAL_MS = 1100; // Nominatim usage policy: max 1 req/sec
const MAX_CACHE_ENTRIES = 2000;

const coordCache = new Map(); // key -> { label, expiresAt }
const inflight = new Map(); // key -> Promise<string | null>
let queueTail = Promise.resolve();
let lastRequestAt = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const makeKey = (lat, lon) => {
  const nLat = Number(lat);
  const nLon = Number(lon);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return null;
  if (nLat === 0 && nLon === 0) return null;
  return `${nLat.toFixed(4)},${nLon.toFixed(4)}`;
};

const formatNominatimAddress = (data) => {
  if (!data || typeof data !== 'object') return null;
  const addr = data.address || {};
  const primary =
    data.name ||
    addr.road ||
    addr.pedestrian ||
    addr.neighbourhood ||
    addr.suburb ||
    addr.village ||
    addr.town ||
    addr.county;
  const area = addr.suburb || addr.neighbourhood || addr.village || addr.town || addr.county;
  const city = addr.city || addr.state_district || addr.state;

  const parts = [];
  for (const part of [primary, area, city]) {
    if (part && typeof part === 'string') {
      const trimmed = part.trim();
      if (trimmed && !parts.includes(trimmed)) parts.push(trimmed);
    }
  }
  if (parts.length > 0) return parts.slice(0, 3).join(', ');
  return data.display_name ? String(data.display_name).split(',').slice(0, 3).join(',').trim() : null;
};

const setCached = (key, label) => {
  if (coordCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = coordCache.keys().next().value;
    if (oldestKey) coordCache.delete(oldestKey);
  }
  coordCache.set(key, {
    label,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
};

export function getCachedLocation(lat, lon) {
  const key = makeKey(lat, lon);
  if (!key) return null;
  const entry = coordCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    coordCache.delete(key);
    return null;
  }
  return entry.label;
}

const fetchNominatim = async (lat, lon) => {
  const url = `${NOMINATIM_URL}/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&zoom=16&addressdetails=1`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`Nominatim HTTP ${res.status}`);
  }
  const data = await res.json();
  return formatNominatimAddress(data);
};

const withTimeout = (promise, timeoutMs, fallbackFn) => {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallbackFn()), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
};

export function reverseGeocode(lat, lon, { timeoutMs = 2000 } = {}) {
  const key = makeKey(lat, lon);
  if (!key) return Promise.resolve(null);

  const cached = getCachedLocation(lat, lon);
  if (cached !== null) return Promise.resolve(cached);

  if (inflight.has(key)) {
    return withTimeout(inflight.get(key), timeoutMs, () => getCachedLocation(lat, lon));
  }

  const job = queueTail
    .then(async () => {
      // Re-check cache in case an earlier queued item populated the same rounded cell
      const existing = getCachedLocation(lat, lon);
      if (existing !== null) return existing;

      const waitMs = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastRequestAt));
      if (waitMs > 0) await sleep(waitMs);
      lastRequestAt = Date.now();

      try {
        const label = await fetchNominatim(lat, lon);
        if (label) setCached(key, label);
        return label;
      } catch (err) {
        logger.warn(`Reverse geocode skipped for ${key}: ${err.message}`);
        return null;
      }
    })
    .finally(() => {
      inflight.delete(key);
    });

  queueTail = job.catch(() => null);
  inflight.set(key, job);

  return withTimeout(job, timeoutMs, () => getCachedLocation(lat, lon));
}

export function warmReverseGeocodeCache(vehicles = []) {
  if (!Array.isArray(vehicles)) return;
  for (const v of vehicles) {
    const lat = v?.position?.lat ?? v?.lat;
    const lon = v?.position?.lon ?? v?.lon;
    const key = makeKey(lat, lon);
    if (key && getCachedLocation(lat, lon) === null && !inflight.has(key)) {
      reverseGeocode(lat, lon, { timeoutMs: 0 });
    }
  }
}
