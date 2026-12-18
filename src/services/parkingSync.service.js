import VehicleMetadata from '../models/Vehicle.js';
import ParkingSession from '../models/ParkingSession.js';
import ParkingSyncState from '../models/ParkingSyncState.js';
import * as bf from './batteryFlow.service.js';
import { reverseGeocode } from './geocode.service.js';
import { mapTimelineResponse } from '../utils/vehicleMapper.js';
import logger from '../utils/logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 7 * DAY_MS;
const SYNC_INTERVAL_MS = Number(process.env.PARKING_SYNC_INTERVAL_MS) || Number(process.env.TRIP_SYNC_INTERVAL_MS) || 60_000;
const RECENT_SYNC_INTERVAL_MS = Number(process.env.PARKING_RECENT_SYNC_INTERVAL_MS) || Number(process.env.TRIP_RECENT_SYNC_INTERVAL_MS) || 15 * 60_000;
const HISTORY_START = new Date(
  process.env.BATTERYFLOW_PARKING_HISTORY_START_DATE
  || process.env.BATTERYFLOW_TRIP_HISTORY_START_DATE
  || '2010-01-01T00:00:00.000Z'
);

let timer = null;
let running = false;
let active = false;

const isGenericParkingLocation = (location) => {
  const normalized = String(location || '').trim().toLowerCase();
  return !normalized || normalized === 'parked location' || normalized === 'stopped location';
};

const runWithLimit = async (items, limit, fn) => {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      try {
        await fn(item);
      } catch (error) {
        logger.warn(`Parking sync failed for ${item.id}: ${error.message}`);
      }
    }
  }));
};

const processPendingGeocodes = async () => {
  const retryBefore = new Date(Date.now() - 60 * 60 * 1000);
  const pending = await ParkingSession.find({
    needsGeocode: true,
    lat: { $ne: null },
    lon: { $ne: null },
    $or: [{ geocodeAttemptedAt: { $exists: false } }, { geocodeAttemptedAt: { $lt: retryBefore } }],
  })
    .sort({ startedAt: -1 })
    .limit(10)
    .lean();

  for (const session of pending) {
    try {
      const label = await reverseGeocode(session.lat, session.lon, { timeoutMs: 0 });
      if (label) {
        await ParkingSession.updateOne(
          { _id: session._id },
          { $set: { location: label, needsGeocode: false, geocodeAttemptedAt: new Date() } }
        );
        continue;
      }
    } catch (error) {
      logger.warn(`Parking reverse geocode failed (${session.vehicleId}/${session.sessionId}): ${error.message}`);
    }
    await ParkingSession.updateOne({ _id: session._id }, { $set: { geocodeAttemptedAt: new Date() } });
  }
};

export const persistParkingSessionsFromTimeline = async (vehicleId, metadata, rawTimeline) => {
  const mapped = mapTimelineResponse(rawTimeline, {
    ...metadata,
    id: vehicleId,
    customerHubName: metadata?.customerHubName || metadata?.hubName || metadata?.location,
  });

  const validStops = (mapped.stoppages || [])
    .map((stop) => {
      const startedAt = stop.startedAt ? new Date(stop.startedAt) : null;
      const endedAt = stop.endedAt ? new Date(stop.endedAt) : null;
      const sessionId = String(stop.id || (startedAt ? `stop-${startedAt.toISOString()}` : ''));
      return { stop, startedAt, endedAt, sessionId };
    })
    .filter(({ startedAt, sessionId }) => startedAt && !Number.isNaN(startedAt.getTime()) && Boolean(sessionId));

  if (validStops.length === 0) return 0;

  const existingRows = await ParkingSession.find({
    vehicleId,
    sessionId: { $in: validStops.map(({ sessionId }) => sessionId) },
  })
    .select('sessionId location')
    .lean();
  const existingById = new Map(existingRows.map((row) => [row.sessionId, row]));

  const depotName = metadata?.customerHubName || metadata?.hubName || metadata?.location || 'Fleet Hub';
  const ops = [];

  for (const { stop, startedAt, endedAt, sessionId } of validStops) {
    const existing = existingById.get(sessionId);
    const incomingLoc = isGenericParkingLocation(stop.location) ? 'Parked Location' : stop.location;
    const knownLoc = existing?.location;
    const location = isGenericParkingLocation(incomingLoc) && knownLoc && !isGenericParkingLocation(knownLoc)
      ? knownLoc
      : incomingLoc;

    const validEndedAt = endedAt && !Number.isNaN(endedAt.getTime()) ? endedAt : null;
    const document = {
      vehicleId,
      sessionId,
      startedAt,
      endedAt: validEndedAt,
      durationSec: Number.isFinite(stop.durationSec) ? stop.durationSec : 0,
      location,
      depotName,
      needsGeocode: isGenericParkingLocation(location) && stop.lat != null && stop.lon != null,
      lat: stop.lat ?? null,
      lon: stop.lon ?? null,
      startSoc: stop.startSoc ?? null,
      endSoc: stop.endSoc ?? null,
      charging: Boolean(stop.charging),
      isCurrent: Boolean(stop.isCurrent && !validEndedAt),
    };

    ops.push({
      updateOne: {
        filter: { vehicleId, sessionId },
        update: { $set: document, $setOnInsert: { ingestedAt: new Date() } },
        upsert: true,
      },
    });
  }

  if (ops.length) await ParkingSession.bulkWrite(ops, { ordered: false });
  return ops.length;
};

const syncVehicleWindow = async (vehicle, metadata, state) => {
  const end = state.backfillComplete ? new Date() : new Date(state.backfillCursor);
  const start = state.backfillComplete
    ? new Date(end.getTime() - WINDOW_MS)
    : new Date(Math.max(HISTORY_START.getTime(), end.getTime() - WINDOW_MS));

  if (!state.backfillComplete && end <= HISTORY_START) {
    state.backfillComplete = true;
    state.lastSyncAt = new Date();
    state.lastError = undefined;
    await state.save();
    return;
  }

  const raw = await bf.getVehicleTimeline(vehicle.id, { from: start.toISOString(), to: end.toISOString() });
  await persistParkingSessionsFromTimeline(vehicle.id, metadata, raw);

  state.lastSyncAt = new Date();
  state.lastError = undefined;
  if (!state.backfillComplete) {
    state.backfillCursor = start;
    if (start <= HISTORY_START) state.backfillComplete = true;
  }
  await state.save();
};

export async function syncRecentVehicleParking(vehicleId, metadata = {}) {
  const end = new Date();
  const start = new Date(end.getTime() - WINDOW_MS);
  const raw = await bf.getVehicleTimeline(vehicleId, { from: start.toISOString(), to: end.toISOString() });
  const count = await persistParkingSessionsFromTimeline(vehicleId, metadata, raw);
  await ParkingSyncState.updateOne(
    { vehicleId },
    {
      $set: { lastSyncAt: new Date(), lastError: undefined },
      $setOnInsert: { vehicleId, backfillCursor: start, backfillComplete: false },
    },
    { upsert: true }
  );
  return count;
}

export async function getParkingSyncStatus(vehicleIds = []) {
  if (!Array.isArray(vehicleIds) || vehicleIds.length === 0) return [];
  const rows = await ParkingSyncState.find({ vehicleId: { $in: vehicleIds } }).lean();
  const byId = new Map(rows.map((row) => [row.vehicleId, row]));
  return vehicleIds.map((vehicleId) => {
    const row = byId.get(vehicleId);
    return {
      vehicleId,
      backfillComplete: Boolean(row?.backfillComplete),
      backfillCursor: row?.backfillCursor || null,
      lastSyncAt: row?.lastSyncAt || null,
      lastError: row?.lastError || null,
    };
  });
}

const syncPass = async () => {
  if (active || !running || Number.isNaN(HISTORY_START.getTime())) return;
  active = true;
  try {
    const [{ vehicles: roster }, metadataRows] = await Promise.all([
      bf.getFleetVehicles(false),
      VehicleMetadata.find({}).lean(),
    ]);
    const byId = new Map(metadataRows.filter((row) => row.vehicleId).map((row) => [String(row.vehicleId), row]));
    const byDevice = new Map(metadataRows.filter((row) => row.deviceId).map((row) => [String(row.deviceId).toUpperCase(), row]));

    const vehicles = (roster || [])
      .map((raw) => {
        const id = String(raw.vehicle_id || raw.id || '');
        const metadata = byId.get(id) || byDevice.get(String(raw.imei || '').toUpperCase()) || {};
        return { id, raw, metadata };
      })
      .filter((vehicle) => vehicle.id);

    await runWithLimit(vehicles, 2, async (vehicle) => {
      let state = await ParkingSyncState.findOne({ vehicleId: vehicle.id });
      if (!state) {
        state = await ParkingSyncState.create({ vehicleId: vehicle.id, backfillCursor: new Date() });
      }
      if (state.backfillComplete && state.lastSyncAt && Date.now() - state.lastSyncAt.getTime() < RECENT_SYNC_INTERVAL_MS) {
        return;
      }
      try {
        await syncVehicleWindow(vehicle, vehicle.metadata, state);
      } catch (error) {
        state.lastError = String(error.message || error).slice(0, 500);
        await state.save();
        throw error;
      }
    });

    await processPendingGeocodes();
  } catch (error) {
    logger.warn(`BatteryFlow parking sync pass failed: ${error.message}`);
  } finally {
    active = false;
    if (running) {
      timer = setTimeout(syncPass, SYNC_INTERVAL_MS);
      timer.unref?.();
    }
  }
};

export function startParkingSyncService() {
  if (running) return;
  if (Number.isNaN(HISTORY_START.getTime())) {
    logger.error('BatteryFlow parking sync not started: invalid BATTERYFLOW_PARKING_HISTORY_START_DATE');
    return;
  }
  running = true;
  syncPass();
  logger.info(`BatteryFlow parking history sync started (from ${HISTORY_START.toISOString()}, interval ${SYNC_INTERVAL_MS}ms)`);
}

export function stopParkingSyncService() {
  running = false;
  if (timer) clearTimeout(timer);
  timer = null;
}
