import ApiError from '../utils/ApiError.js';
import Trip from '../models/Trip.js';
import ParkingSession from '../models/ParkingSession.js';
import * as bf from '../services/batteryFlow.service.js';
import { reverseGeocode } from '../services/geocode.service.js';
import { resolveVehicleContext } from '../services/vehicleContext.service.js';
import { getTripSyncStatus } from '../services/tripSync.service.js';
import { getParkingSyncStatus, syncRecentVehicleParking } from '../services/parkingSync.service.js';
import {
  buildParkingSessionsFromRecords,
  enrichParkingSessionLocations,
  enrichStoppageLocations,
  mapBatterySeries,
  mapTimelineResponse,
  mergeVehicleRecord,
} from '../utils/vehicleMapper.js';

const tripDateCategory = (value) => {
  const date = new Date(value);
  const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 24 * 60 * 60 * 1000));
  if (dateString === today) return 'today';
  if (dateString === yesterday) return 'yesterday';
  const ageDays = (Date.now() - date.getTime()) / (24 * 60 * 60 * 1000);
  if (ageDays <= 7) return 'week';
  return ageDays <= 30 ? 'month' : 'older';
};

const serializeStoredTrip = (trip) => ({
  ...trip,
  id: trip.tripId,
  dateCategory: tripDateCategory(trip.startedAt),
  isLastRide: false,
});

const getTabVehicle = async (req, { includeLive = false } = {}) => {
  const { canonicalId, bfVehicle, meta } = await resolveVehicleContext(req.params.vehicle, req.user);
  const cachedEff = bf.getCachedEfficiencyMap();
  const [live, efficiencyMap] = await Promise.all([
    includeLive ? bf.getVehicleLive(canonicalId) : Promise.resolve({}),
    cachedEff.size > 0 ? Promise.resolve(cachedEff) : bf.getFleetEfficiencyMap().catch(() => new Map()),
  ]);
  if (includeLive) {
    // Warm reverse-geocode cache in the background without stalling the tab response.
    reverseGeocode(live?.position?.lat ?? meta.lat, live?.position?.lon ?? meta.lon, { timeoutMs: 0 });
  }
  const bfEfficiency = efficiencyMap.get(canonicalId) || null;
  return {
    canonicalId,
    vehicle: mergeVehicleRecord({ bfVehicle, bfLive: live || {}, bfEfficiency, meta }),
    bfVehicle,
    meta,
  };
};

const getTimeline = async (req, canonicalId) => {
  const to = req.query.to ? new Date(req.query.to) : new Date();
  const from = req.query.from ? new Date(req.query.from) : new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    throw new ApiError(400, 'from and to must be valid ISO 8601 timestamps');
  }
  if (from > to) throw new ApiError(400, 'from must be earlier than or equal to to');
  const raw = await bf.getVehicleTimeline(canonicalId, { from: from.toISOString(), to: to.toISOString() });
  return {
    mapped: mapTimelineResponse(raw, { id: canonicalId }),
    from: from.toISOString(),
    to: to.toISOString(),
  };
};

const sendVehicleTab = async (req, res, tab, options = {}) => {
  const { vehicle } = await getTabVehicle(req, options);
  res.json({ success: true, data: { tab, vehicle } });
};

export const getVehicleLiveTab = async (req, res) => {
  const { canonicalId, bfVehicle, meta } = await resolveVehicleContext(req.params.vehicle, req.user);
  const now = new Date();
  const to = now.toISOString();
  const from24h = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const from7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const cachedEff = bf.getCachedEfficiencyMap();
  const maxCapKwh = Number(bfVehicle?.battery?.rated_energy_kwh ?? meta?.batteryCapacityKwh) || 12.8;
  const [live, rawBattery, rawTimeline, efficiencyMap, soh1Y] = await Promise.all([
    bf.getVehicleLive(canonicalId),
    bf.getVehicleBattery(canonicalId, { from: from24h, to, interval: '1h' }).catch(() => null),
    bf.getVehicleTimeline(canonicalId, { from: from7d, to }).catch(() => null),
    cachedEff.size > 0 ? Promise.resolve(cachedEff) : bf.getFleetEfficiencyMap().catch(() => new Map()),
    bf.getVehicleSohHistory1Y(canonicalId, { maxCapacityKwh: maxCapKwh }).catch(() => null),
  ]);
  // Warm reverse-geocode cache in the background without stalling the tab response.
  reverseGeocode(live?.position?.lat ?? meta.lat, live?.position?.lon ?? meta.lon, { timeoutMs: 0 });

  const batterySeries = rawBattery ? mapBatterySeries(rawBattery, meta) : null;
  const bfEfficiency = efficiencyMap.get(canonicalId) || null;
  const resolvedSoh = batterySeries?.latest?.soh ?? soh1Y?.soh ?? null;
  const vehicle = mergeVehicleRecord({
    bfVehicle,
    bfLive: live || {},
    bfLatestBattery: batterySeries?.latest ? {
      voltage_mean: batterySeries.latest.voltageV,
      current_mean: batterySeries.latest.currentA,
      max_cell_temp_c: batterySeries.latest.maxCellTempC,
      soh_mean: resolvedSoh,
      soc_mean: batterySeries.latest.soc,
      bms_cycle_count: batterySeries.latest.bmsCycleCount,
      current_sign: batterySeries.currentSign,
    } : (resolvedSoh != null ? { soh_mean: resolvedSoh } : null),
    bfEfficiency,
    meta,
  });
  const timeline = rawTimeline ? mapTimelineResponse(rawTimeline, vehicle) : { timelineEvents: [] };
  const [storedTrips, syncStatus] = await Promise.all([
    Trip.find({ vehicleId: canonicalId, startedAt: { $gte: new Date(from7d), $lte: now } }).sort({ startedAt: -1 }).lean(),
    getTripSyncStatus([canonicalId]),
  ]);
  const trips = storedTrips.map(serializeStoredTrip);
  if (trips.length) trips[0].isLastRide = true;
  const sohCurve = soh1Y?.points?.length ? soh1Y : (batterySeries?.sohSummary || null);
  res.json({ success: true, data: {
    tab: 'live',
    vehicle,
    batteryTrend24h: batterySeries?.sparkline24h || { points: [], labels: [] },
    sohCurve,
    recentTimeline: timeline.timelineEvents.slice(0, 5),
    trips,
    historySync: syncStatus[0] || { vehicleId: canonicalId, backfillComplete: false, lastSyncAt: null },
  } });
};

export const getVehicleTripsTab = async (req, res) => {
  const { canonicalId, vehicle } = await getTabVehicle(req);
  const from = req.query.from ? new Date(req.query.from) : null;
  const to = req.query.to ? new Date(req.query.to) : null;
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
    throw new ApiError(400, 'from and to must be valid ISO 8601 timestamps');
  }
  if (from && to && from > to) throw new ApiError(400, 'from must be earlier than or equal to to');
  const tripFilter = { vehicleId: canonicalId };
  if (from || to) tripFilter.startedAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const [storedTrips, syncStatus] = await Promise.all([
    Trip.find(tripFilter).sort({ startedAt: -1 }).lean(),
    getTripSyncStatus([canonicalId]),
  ]);
  const trips = storedTrips.map(serializeStoredTrip);
  if (trips.length) trips[0].isLastRide = true;
  res.json({ success: true, data: {
    tab: 'trips', vehicle, trips,
    from: trips.at(-1)?.startedAt?.toISOString?.() || from?.toISOString() || null,
    to: trips[0]?.startedAt?.toISOString?.() || to?.toISOString() || new Date().toISOString(),
    historySync: syncStatus[0] || { vehicleId: canonicalId, backfillComplete: false, lastSyncAt: null },
  } });
};

export const getVehicleChargingTab = async (req, res) => {
  const { canonicalId, vehicle } = await getTabVehicle(req);
  const { mapped, from, to } = await getTimeline(req, canonicalId);
  res.json({ success: true, data: { tab: 'charging', vehicle, sessions: mapped.chargingSessions, from, to } });
};

export const getVehicleParkingTab = async (req, res) => {
  const { canonicalId, vehicle, meta } = await getTabVehicle(req);
  const from = req.query.from ? new Date(req.query.from) : null;
  const to = req.query.to ? new Date(req.query.to) : null;
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
    throw new ApiError(400, 'from and to must be valid ISO 8601 timestamps');
  }
  if (from && to && from > to) throw new ApiError(400, 'from must be earlier than or equal to to');

  const filter = { vehicleId: canonicalId };
  if (from || to) {
    filter.startedAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  }

  let [storedSessions, syncStatus] = await Promise.all([
    ParkingSession.find(filter).sort({ startedAt: -1 }).lean(),
    getParkingSyncStatus([canonicalId]),
  ]);

  if (storedSessions.length === 0 && !syncStatus[0]?.lastSyncAt) {
    await syncRecentVehicleParking(canonicalId, meta).catch(() => 0);
    [storedSessions, syncStatus] = await Promise.all([
      ParkingSession.find(filter).sort({ startedAt: -1 }).lean(),
      getParkingSyncStatus([canonicalId]),
    ]);
  }

  const sessions = buildParkingSessionsFromRecords(storedSessions, vehicle);
  await enrichParkingSessionLocations(sessions);

  res.json({
    success: true,
    data: {
      tab: 'parking',
      vehicle,
      sessions,
      from: storedSessions.at(-1)?.startedAt?.toISOString?.() || from?.toISOString() || null,
      to: storedSessions[0]?.startedAt?.toISOString?.() || to?.toISOString() || new Date().toISOString(),
      historySync: syncStatus[0] || { vehicleId: canonicalId, backfillComplete: false, lastSyncAt: null },
    },
  });
};

export const getVehicleStoppageTab = async (req, res) => {
  const { canonicalId, vehicle } = await getTabVehicle(req);
  const { mapped, from, to } = await getTimeline(req, canonicalId);
  await enrichStoppageLocations(mapped.stoppages);
  res.json({ success: true, data: { tab: 'stoppage', vehicle, stoppages: mapped.stoppages, from, to } });
};

export const getVehicleHardwareTab = async (req, res) => sendVehicleTab(req, res, 'hardware', { includeLive: true });
export const getVehicleBatterySpecsTab = async (req, res) => sendVehicleTab(req, res, 'specs');
export const getVehicleComplianceTab = async (req, res) => sendVehicleTab(req, res, 'compliance');
export const getVehiclePassportTab = async (req, res) => sendVehicleTab(req, res, 'passport');
export const getVehicleDriverTab = async (req, res) => sendVehicleTab(req, res, 'driver');
export const getVehicleManageTab = async (req, res) => sendVehicleTab(req, res, 'manage');
