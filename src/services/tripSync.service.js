import VehicleMetadata from '../models/Vehicle.js';
import Trip from '../models/Trip.js';
import TripSyncState from '../models/TripSyncState.js';
import * as bf from './batteryFlow.service.js';
import { reverseGeocode } from './geocode.service.js';
import { mapTimelineResponse } from '../utils/vehicleMapper.js';
import logger from '../utils/logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 7 * DAY_MS;
const SYNC_INTERVAL_MS = Number(process.env.TRIP_SYNC_INTERVAL_MS) || 60_000;
const RECENT_SYNC_INTERVAL_MS = Number(process.env.TRIP_RECENT_SYNC_INTERVAL_MS) || 15 * 60_000;
const HISTORY_START = new Date(process.env.BATTERYFLOW_TRIP_HISTORY_START_DATE || '2010-01-01T00:00:00.000Z');
let timer = null;
let running = false;
let active = false;

const runWithLimit = async (items, limit, fn) => {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      try { await fn(item); }
      catch (error) { logger.warn(`Trip sync failed for ${item.id}: ${error.message}`); }
    }
  }));
};

const isCoordinateLabel = (value) => /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/.test(String(value || '').trim());

const processPendingGeocodes = async () => {
  const retryBefore = new Date(Date.now() - 60 * 60 * 1000);
  const pending = await Trip.find({
    $and: [
      { $or: [{ fromNeedsGeocode: true }, { toNeedsGeocode: true }] },
      { $or: [{ geocodeAttemptedAt: { $exists: false } }, { geocodeAttemptedAt: { $lt: retryBefore } }] },
    ],
  })
    .sort({ startedAt: 1 }).limit(10).lean();
  for (const trip of pending) {
    for (const [field, flag, latField, lonField] of [
      ['from', 'fromNeedsGeocode', 'startLat', 'startLon'],
      ['to', 'toNeedsGeocode', 'endLat', 'endLon'],
    ]) {
      if (!trip[flag] || trip[latField] == null || trip[lonField] == null) continue;
      try {
        const label = await reverseGeocode(trip[latField], trip[lonField], { timeoutMs: 0 });
        if (label) {
          const nameField = field === 'from' ? 'originName' : 'destinationName';
          await Trip.updateOne({ _id: trip._id }, { $set: { [field]: label, [nameField]: label, [flag]: false } });
        }
      } catch (error) {
        logger.warn(`Trip reverse geocode failed (${trip.vehicleId}/${trip.tripId}): ${error.message}`);
      }
    }
    await Trip.updateOne({ _id: trip._id }, { $set: { geocodeAttemptedAt: new Date() } });
  }
};

const fillTripCoordinates = async (vehicleId, trips) => {
  const candidates = trips.filter((trip) => trip.startedAt && trip.endedAt && (
    trip.startLat == null || trip.startLon == null || trip.endLat == null || trip.endLon == null
  )).slice(0, 10);
  await runWithLimit(candidates, 2, async (trip) => {
    try {
      const { points = [] } = await bf.getVehicleLocations(vehicleId, {
        from: trip.startedAt, to: trip.endedAt, limit: 1000, maxPages: 1,
      });
      const getCoordinate = (point) => {
        if (!point) return null;
        const lat = Number(point.lat ?? point.latitude);
        const lon = Number(point.lon ?? point.lng ?? point.longitude);
        return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
      };
      if (trip.startLat == null || trip.startLon == null) {
        const start = getCoordinate(points[0]);
        if (start) { trip.startLat = start.lat; trip.startLon = start.lon; }
      }
      if (trip.endLat == null || trip.endLon == null) {
        const end = getCoordinate(points.at(-1));
        if (end) { trip.endLat = end.lat; trip.endLon = end.lon; }
      }
      if (trip.from === 'Location unavailable' && trip.startLat != null && trip.startLon != null) trip.from = `${trip.startLat.toFixed(4)}, ${trip.startLon.toFixed(4)}`;
      if (trip.to === 'Location unavailable' && trip.endLat != null && trip.endLon != null) trip.to = `${trip.endLat.toFixed(4)}, ${trip.endLon.toFixed(4)}`;
    } catch (error) {
      logger.warn(`Trip coordinate lookup failed (${vehicleId}/${trip.id}): ${error.message}`);
    }
  });
  return trips;
};

const persistTrips = async (vehicle, metadata, rawTimeline) => {
  const mapped = mapTimelineResponse(rawTimeline, { ...metadata, driver: metadata.driver || 'Unassigned' });
  const mappedTrips = await fillTripCoordinates(vehicle.id, mapped.trips);
  const validTrips = mappedTrips.map((trip) => ({
    trip,
    startedAt: new Date(trip.startedAt),
    tripId: String(trip.id || `${trip.startedAt || 'unknown'}-${trip.endedAt || ''}-${trip.distanceKm || 0}`),
  })).filter(({ trip, startedAt }) => trip.startedAt && !Number.isNaN(startedAt.getTime()));
  const existingTrips = await Trip.find({ vehicleId: vehicle.id, tripId: { $in: validTrips.map(({ tripId }) => tripId) } })
    .select('tripId originName destinationName from to').lean();
  const existingById = new Map(existingTrips.map((trip) => [trip.tripId, trip]));
  const ops = [];
  for (const { trip, startedAt, tripId } of validTrips) {
    const existing = existingById.get(tripId);
    const incomingFrom = trip.from || 'Location unavailable';
    const incomingTo = trip.to || 'Location unavailable';
    const knownFrom = existing?.originName || existing?.from;
    const knownTo = existing?.destinationName || existing?.to;
    const from = (isCoordinateLabel(incomingFrom) || incomingFrom === 'Location unavailable') && knownFrom && !isCoordinateLabel(knownFrom) && knownFrom !== 'Location unavailable'
      ? knownFrom : incomingFrom;
    const to = (isCoordinateLabel(incomingTo) || incomingTo === 'Location unavailable') && knownTo && !isCoordinateLabel(knownTo) && knownTo !== 'Location unavailable'
      ? knownTo : incomingTo;
    const document = {
      vehicleId: vehicle.id,
      tripId,
      tripNumber: trip.tripNumber,
      startedAt,
      endedAt: trip.endedAt && !Number.isNaN(new Date(trip.endedAt).getTime()) ? new Date(trip.endedAt) : undefined,
      date: trip.date,
      time: trip.time,
      distance: trip.distance,
      from,
      to,
      originName: from,
      destinationName: to,
      fromNeedsGeocode: isCoordinateLabel(from) && trip.startLat != null && trip.startLon != null,
      toNeedsGeocode: isCoordinateLabel(to) && trip.endLat != null && trip.endLon != null,
      startLat: trip.startLat,
      startLon: trip.startLon,
      endLat: trip.endLat,
      endLon: trip.endLon,
      distanceKm: trip.distanceKm,
      durationMin: trip.durationMin,
      duration: trip.duration,
      avgSpeed: trip.avgSpeed,
      startBattery: trip.startBattery,
      endBattery: trip.endBattery,
      batteryUsed: trip.batteryUsed,
      batteryUsedKwh: trip.batteryUsedKwh,
      energyKwh: trip.batteryUsedKwh == null ? undefined : Number.parseFloat(trip.batteryUsedKwh),
      efficiency: trip.efficiency,
      driver: metadata.driver || 'Unassigned',
      status: 'Completed',
    };
    ops.push({ updateOne: { filter: { vehicleId: vehicle.id, tripId }, update: { $set: document, $setOnInsert: { ingestedAt: new Date() } }, upsert: true } });
  }
  if (ops.length) await Trip.bulkWrite(ops, { ordered: false });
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
  await persistTrips(vehicle, metadata, raw);
  state.lastSyncAt = new Date();
  state.lastError = undefined;
  if (!state.backfillComplete) {
    state.backfillCursor = start;
    if (start <= HISTORY_START) state.backfillComplete = true;
  }
  await state.save();
};

const syncPass = async () => {
  if (active || !running || Number.isNaN(HISTORY_START.getTime())) return;
  active = true;
  try {
    const [{ vehicles: roster }, metadataRows] = await Promise.all([bf.getFleetVehicles(false), VehicleMetadata.find({}).lean()]);
    const byId = new Map(metadataRows.filter((row) => row.vehicleId).map((row) => [String(row.vehicleId), row]));
    const byDevice = new Map(metadataRows.filter((row) => row.deviceId).map((row) => [String(row.deviceId).toUpperCase(), row]));
    const vehicles = (roster || []).map((raw) => {
      const id = String(raw.vehicle_id || raw.id || '');
      const metadata = byId.get(id) || byDevice.get(String(raw.imei || '').toUpperCase()) || {};
      return { id, raw, metadata };
    }).filter((vehicle) => vehicle.id);

    await runWithLimit(vehicles, 2, async (vehicle) => {
      let state = await TripSyncState.findOne({ vehicleId: vehicle.id });
      if (!state) {
        state = await TripSyncState.create({ vehicleId: vehicle.id, backfillCursor: new Date() });
      }
      if (state.backfillComplete && state.lastSyncAt && Date.now() - state.lastSyncAt.getTime() < RECENT_SYNC_INTERVAL_MS) return;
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
    logger.warn(`BatteryFlow trip sync pass failed: ${error.message}`);
  } finally {
    active = false;
    if (running) {
      timer = setTimeout(syncPass, SYNC_INTERVAL_MS);
      timer.unref?.();
    }
  }
};

export function startTripSyncService() {
  if (running) return;
  if (Number.isNaN(HISTORY_START.getTime())) {
    logger.error('BatteryFlow trip sync not started: invalid BATTERYFLOW_TRIP_HISTORY_START_DATE');
    return;
  }
  running = true;
  syncPass();
  logger.info(`BatteryFlow trip history sync started (from ${HISTORY_START.toISOString()}, interval ${SYNC_INTERVAL_MS}ms)`);
}

export function stopTripSyncService() {
  running = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

export async function getTripSyncStatus(vehicleIds = []) {
  const states = await TripSyncState.find({ vehicleId: { $in: vehicleIds } }).lean();
  const byVehicle = new Map(states.map((state) => [state.vehicleId, state]));
  return vehicleIds.map((vehicleId) => {
    const state = byVehicle.get(vehicleId);
    return {
      vehicleId,
      backfillComplete: Boolean(state?.backfillComplete),
      backfillCursor: state?.backfillCursor || null,
      lastSyncAt: state?.lastSyncAt || null,
      lastError: state?.lastError || null,
    };
  });
}
