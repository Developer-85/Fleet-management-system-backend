import DailyOdometer from '../models/DailyOdometer.js';
import * as bf from './batteryFlow.service.js';
import logger from '../utils/logger.js';

const IST = 'Asia/Kolkata';
const DAY_MS = 24 * 60 * 60 * 1000;

let midnightTimer = null;
let unsubscribeLive = null;
let running = false;

export const istDateKey = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(date);

const msUntilNextIstMidnight = () => {
  const today = istDateKey();
  const todayMidnightIst = new Date(`${today}T00:00:05.000+05:30`).getTime();
  const nextMidnightIst = todayMidnightIst + DAY_MS;
  return Math.max(5_000, nextMidnightIst - Date.now());
};

const toNumericOdometer = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
};

const parseObservedAt = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

const isOdometerFresh = (observedAt, nowMs = Date.now()) => {
  if (!observedAt) return true;
  return nowMs - observedAt.getTime() <= DAY_MS;
};

/**
 * Captures each vehicle's odometer reading for the current IST date.
 * At 12:00 AM IST it records `midnightOdometerKm`; on startup it seeds any missing records for today.
 */
export async function captureOdometerSnapshot({ onlyIfMissing = false } = {}) {
  try {
    const liveResult = await bf.getFleetLive();
    const vehicles = Array.isArray(liveResult?.vehicles) ? liveResult.vehicles : [];
    const today = istDateKey();
    const now = new Date();
    const ops = [];

    for (const v of vehicles) {
      const vehicleId = String(v?.vehicle_id || v?.id || '').trim();
      const odo = toNumericOdometer(v?.odometer_km);
      if (!vehicleId || odo === null) continue;
      const observedAt = parseObservedAt(v?.odometer_observed_at);
      const fresh = isOdometerFresh(observedAt, now.getTime());

      if (onlyIfMissing) {
        ops.push({
          updateOne: {
            filter: { vehicleId, date: today },
            update: {
              $setOnInsert: {
                vehicleId,
                date: today,
                midnightOdometerKm: odo,
                odometerObservedAt: observedAt,
                isFresh: fresh,
                capturedAt: now,
              },
              $set: { latestOdometerKm: odo, odometerObservedAt: observedAt },
            },
            upsert: true,
          },
        });
      } else {
        ops.push({
          updateOne: {
            filter: { vehicleId, date: today },
            update: {
              $set: {
                vehicleId,
                date: today,
                midnightOdometerKm: odo,
                latestOdometerKm: odo,
                odometerObservedAt: observedAt,
                isFresh: fresh,
                capturedAt: now,
              },
            },
            upsert: true,
          },
        });
      }
    }

    if (ops.length > 0) {
      await DailyOdometer.bulkWrite(ops, { ordered: false });
      logger.info(`Odometer snapshot (${onlyIfMissing ? 'seed' : '12am IST'}) saved for ${ops.length} vehicles on ${today}`);
    }
  } catch (error) {
    logger.warn(`Odometer snapshot failed: ${error.message}`);
  }
}

const scheduleNextMidnightCapture = () => {
  if (!running) return;
  const delayMs = msUntilNextIstMidnight();
  midnightTimer = setTimeout(async () => {
    if (!running) return;
    await captureOdometerSnapshot({ onlyIfMissing: false });
    scheduleNextMidnightCapture();
  }, delayMs);
  if (typeof midnightTimer.unref === 'function') midnightTimer.unref();
};

export function startOdometerSyncService() {
  if (running) return;
  running = true;

  // Seed today's snapshot if missing and schedule daily 12:00 AM IST capture.
  captureOdometerSnapshot({ onlyIfMissing: true });
  scheduleNextMidnightCapture();

  // Keep today's latestOdometerKm fresh as live telemetry changes arrive.
  unsubscribeLive = bf.subscribeLiveChanges(async ({ changedVehicles = [] }) => {
    if (!running || !changedVehicles.length) return;
    const today = istDateKey();
    const now = new Date();
    const ops = [];
    for (const v of changedVehicles) {
      const vehicleId = String(v?.vehicle_id || v?.id || '').trim();
      const odo = toNumericOdometer(v?.odometer_km);
      if (!vehicleId || odo === null) continue;
      const observedAt = parseObservedAt(v?.odometer_observed_at);
      const fresh = isOdometerFresh(observedAt, now.getTime());
      ops.push({
        updateOne: {
          filter: { vehicleId, date: today },
          update: {
            $setOnInsert: {
              vehicleId,
              date: today,
              midnightOdometerKm: odo,
              odometerObservedAt: observedAt,
              isFresh: fresh,
              capturedAt: now,
            },
            $set: {
              latestOdometerKm: odo,
              odometerObservedAt: observedAt,
              ...(fresh ? { isFresh: true } : {}),
            },
          },
          upsert: true,
        },
      });
    }
    if (ops.length > 0) {
      DailyOdometer.bulkWrite(ops, { ordered: false }).catch((err) => {
        logger.debug?.(`Live odometer update failed: ${err.message}`);
      });
    }
  });
}

export function stopOdometerSyncService() {
  running = false;
  if (midnightTimer) {
    clearTimeout(midnightTimer);
    midnightTimer = null;
  }
  if (unsubscribeLive) {
    unsubscribeLive();
    unsubscribeLive = null;
  }
}
