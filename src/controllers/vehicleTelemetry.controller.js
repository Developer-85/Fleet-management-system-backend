import VehicleMetadata from '../models/Vehicle.js';
import logger from '../utils/logger.js';
import * as bf from '../services/batteryFlow.service.js';
import { reverseGeocode, warmReverseGeocodeCache } from '../services/geocode.service.js';
import {
  buildMergedVehicles,
  filterByUserDepots,
  findMetadataState,
} from '../services/vehicle.service.js';
import { resolveVehicleContext } from '../services/vehicleContext.service.js';
import { initSseStream } from '../utils/sse.js';
import {
  enrichParkingSessionLocations,
  mapBatterySeries,
  mapTimelineResponse,
  mergeVehicleRecord,
} from '../utils/vehicleMapper.js';

// GET /api/vehicles/live?ids=id1,id2&refresh=1
export const getFleetLive = async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const ids = req.query.ids
    ? String(req.query.ids).split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;

  const [{ vehicles: bfVehicles }, bfLiveRes, metaState] = await Promise.all([
    bf.getFleetVehicles(false),
    bf.getFleetLive({ ids, forceRefresh }),
    findMetadataState(),
  ]);
  const liveVehicles = Array.isArray(bfLiveRes?.vehicles) ? bfLiveRes.vehicles : [];
  let efficiencyMap = bf.getCachedEfficiencyMap();
  if (efficiencyMap.size === 0 && bfVehicles.length > 0) {
    bf.getFleetEfficiencyMap(bfVehicles).catch(() => {});
  }
  warmReverseGeocodeCache(liveVehicles);
  const merged = buildMergedVehicles({
    bfVehicles,
    liveVehicles,
    metaState,
    efficiencyMap,
    user: req.user,
    source: 'live',
  });

  res.json({
    success: true,
    cached: Boolean(bfLiveRes?.cached),
    serverTime: bfLiveRes?.server_time || new Date().toISOString(),
    refreshAfterS: bfLiveRes?.refresh_after_s || 10,
    lastChangedAt: bf.getLastLiveChangeAt(),
    count: merged.length,
    data: merged,
  });
};

// GET /api/vehicles/live/stream?ids=id1,id2 (SSE auto-push whenever BatteryFlow live state changes)
export const streamFleetLive = async (req, res) => {
  const idFilter = req.query.ids
    ? new Set(String(req.query.ids).split(',').map((s) => s.trim()).filter(Boolean))
    : null;

  const [{ vehicles: bfVehicles }, bfLiveRes, metaState] = await Promise.all([
    bf.getFleetVehicles(false),
    bf.getFleetLive({ ids: idFilter ? [...idFilter] : undefined }),
    findMetadataState(),
  ]);
  const initialLive = Array.isArray(bfLiveRes?.vehicles) ? bfLiveRes.vehicles : [];
  const initialMerged = buildMergedVehicles({
    bfVehicles,
    liveVehicles: initialLive,
    metaState,
    efficiencyMap: bf.getCachedEfficiencyMap(),
    user: req.user,
    source: 'live',
  });

  let unsubscribe = null;
  const { sendEvent } = initSseStream(req, res, () => unsubscribe);

  sendEvent('snapshot', {
    serverTime: bfLiveRes?.server_time || new Date().toISOString(),
    refreshAfterS: bfLiveRes?.refresh_after_s || 10,
    lastChangedAt: bf.getLastLiveChangeAt(),
    count: initialMerged.length,
    data: initialMerged,
  });

  unsubscribe = bf.subscribeLiveChanges(async ({ changedVehicles, serverTime, refreshAfterS, changedAt }) => {
    try {
      const relevant = idFilter
        ? changedVehicles.filter((v) => idFilter.has(v.vehicle_id || v.id))
        : changedVehicles;
      if (relevant.length === 0) return;

      if (relevant.length <= 3) {
        await Promise.allSettled(
          relevant.map((v) => reverseGeocode(v.position?.lat, v.position?.lon, { timeoutMs: 1200 }))
        );
      } else {
        warmReverseGeocodeCache(relevant);
      }

      const [{ vehicles: latestBfVehicles }, latestMetaState] = await Promise.all([
        bf.getFleetVehicles(false),
        findMetadataState(),
      ]);
      const merged = buildMergedVehicles({
        bfVehicles: latestBfVehicles,
        liveVehicles: relevant,
        metaState: latestMetaState,
        efficiencyMap: bf.getCachedEfficiencyMap(),
        user: req.user,
        source: 'live',
      });
      if (merged.length === 0) return;

      sendEvent('vehicle_live_update', {
        serverTime,
        refreshAfterS,
        changedAt,
        count: merged.length,
        data: merged,
      });
    } catch (err) {
      logger.warn(`Fleet live SSE broadcast skipped: ${err.message}`);
    }
  });
};

// GET /api/vehicles/:vehicle/live
export const getSingleVehicleLive = async (req, res) => {
  const { canonicalId, bfVehicle, meta } = await resolveVehicleContext(req.params.vehicle, req.user);
  const live = await bf.getVehicleLive(canonicalId);
  await reverseGeocode(live?.position?.lat ?? meta.lat, live?.position?.lon ?? meta.lon, { timeoutMs: 2000 });
  res.json({
    success: true,
    data: mergeVehicleRecord({ bfVehicle, bfLive: live || {}, meta }),
  });
};

// GET /api/vehicles/:vehicle/live/stream (SSE auto-push whenever this vehicle's BatteryFlow live state changes)
export const streamSingleVehicleLive = async (req, res) => {
  const { canonicalId, canonicalImei, canonicalPlate, bfVehicle, meta } = await resolveVehicleContext(
    req.params.vehicle,
    req.user
  );
  const live = await bf.getVehicleLive(canonicalId);
  await reverseGeocode(live?.position?.lat ?? meta.lat, live?.position?.lon ?? meta.lon, { timeoutMs: 1500 });
  const initialRecord = mergeVehicleRecord({ bfVehicle, bfLive: live || {}, meta });

  let unsubscribe = null;
  const { sendEvent } = initSseStream(req, res, () => unsubscribe);

  sendEvent('snapshot', {
    serverTime: live?.server_time || new Date().toISOString(),
    lastChangedAt: bf.getLastLiveChangeAt(),
    data: initialRecord,
  });

  unsubscribe = bf.subscribeLiveChanges(async ({ changedVehicles, serverTime, changedAt }) => {
    try {
      const matchedLive = changedVehicles.find(
        (v) =>
          (v.vehicle_id || v.id) === canonicalId ||
          (canonicalImei && v.imei === canonicalImei) ||
          (canonicalPlate && v.registration && v.registration.toUpperCase() === canonicalPlate)
      );
      if (!matchedLive) return;

      const latestMeta = await VehicleMetadata.findOne({ vehicleId: canonicalId }).lean();
      if (latestMeta?.archived) return;

      await reverseGeocode(
        matchedLive.position?.lat ?? latestMeta?.lat ?? meta?.lat,
        matchedLive.position?.lon ?? latestMeta?.lon ?? meta?.lon,
        { timeoutMs: 1200 }
      );

      const updated = mergeVehicleRecord({
        bfVehicle,
        bfLive: matchedLive,
        meta: latestMeta || meta || {},
      });
      if (filterByUserDepots([updated], req.user).length === 0) return;

      sendEvent('vehicle_live_update', {
        serverTime,
        changedAt,
        data: updated,
      });
    } catch (err) {
      logger.warn(`Single vehicle live SSE broadcast skipped: ${err.message}`);
    }
  });
};

// GET /api/vehicles/:vehicle/battery?from=&to=&interval=1h
export const getVehicleBattery = async (req, res) => {
  const { canonicalId, meta } = await resolveVehicleContext(req.params.vehicle, req.user);
  const { from, to, interval = '1h' } = req.query;
  const raw = await bf.getVehicleBattery(canonicalId, { from, to, interval });
  res.json({ success: true, data: mapBatterySeries(raw, meta) });
};

// GET /api/vehicles/:vehicle/timeline?from=&to=
export const getVehicleTimeline = async (req, res) => {
  const { canonicalId, bfVehicle, meta } = await resolveVehicleContext(req.params.vehicle, req.user);
  const { from, to } = req.query;
  const raw = await bf.getVehicleTimeline(canonicalId, { from, to });
  const mapped = mapTimelineResponse(raw, {
    ...meta,
    location: meta.location || null,
    customerHubName: bfVehicle.hub || meta.customerHubName || meta.hubName,
  });
  await enrichParkingSessionLocations(mapped.parkingSessions);
  res.json({ success: true, data: mapped });
};

// GET /api/vehicles/:vehicle/locations?from=&to= (Route Playback in VehicleLeftMap)
export const getVehicleLocations = async (req, res) => {
  const { canonicalId } = await resolveVehicleContext(req.params.vehicle, req.user);
  const { from, to, limit } = req.query;
  const { points, next_cursor } = await bf.getVehicleLocations(canonicalId, { from, to, limit });

  // Format matched directly to MapLeaflet / generateTripRoute consumers
  const formatted = points.map((p, idx) => ({
    timestamp: p.observed_at || p.timestamp,
    lat: p.lat,
    lon: p.lon,
    speed: p.speed_kmph !== null && p.speed_kmph !== undefined ? Math.round(p.speed_kmph) : 0,
    battery: p.soc_pct ?? p.battery ?? null,
    heading: p.heading_deg ?? p.heading ?? 0,
    locationName: `Waypoint #${idx + 1}`,
  }));

  res.json({ success: true, count: formatted.length, next_cursor, data: formatted });
};

// GET /api/vehicles/:vehicle/daily?from=&to=
export const getVehicleDaily = async (req, res) => {
  const { canonicalId } = await resolveVehicleContext(req.params.vehicle, req.user);
  const { from, to } = req.query;
  const raw = await bf.getVehicleDaily(canonicalId, { from, to });
  res.json({ success: true, data: raw });
};
