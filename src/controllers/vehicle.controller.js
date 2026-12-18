import VehicleMetadata from '../models/Vehicle.js';
import logger from '../utils/logger.js';
import * as bf from '../services/batteryFlow.service.js';
import { warmReverseGeocodeCache } from '../services/geocode.service.js';
import { syncHubGeofencesFromBatteryFlow } from '../services/geofence.service.js';
import {
  buildMergedVehicles,
  filterByUserDepots,
  findMetadataState,
  isArchivedVehicle,
  matchArchivedMeta,
  matchMeta,
} from '../services/vehicle.service.js';
import { resolveVehicleContext } from '../services/vehicleContext.service.js';
import { getVehicleEmptyFieldsReport, mergeVehicleRecord } from '../utils/vehicleMapper.js';

// GET /api/vehicles?status=&search=&refresh=1
export const listVehicles = async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const [{ vehicles: bfVehicles, cached, fetchedAt }, bfLiveRes, metaState] = await Promise.all([
    bf.getFleetVehicles(forceRefresh),
    bf.getFleetLive({ forceRefresh }),
    findMetadataState(),
  ]);
  const efficiencyMap = await bf.getFleetEfficiencyMap(bfVehicles, { forceRefresh }).catch((err) => {
    logger.warn(`Fleet efficiency map skipped: ${err.message}`);
    return bf.getCachedEfficiencyMap();
  });
  const liveVehicles = Array.isArray(bfLiveRes?.vehicles) ? bfLiveRes.vehicles : [];
  warmReverseGeocodeCache(liveVehicles);
  syncHubGeofencesFromBatteryFlow({ bfVehicles, liveVehicles, metaDocs: metaState.docs }).catch((err) => {
    logger.warn(`Geofence auto-sync error: ${err.message}`);
  });
  let merged = buildMergedVehicles({
    bfVehicles,
    liveVehicles,
    metaState,
    efficiencyMap,
    user: req.user,
    source: 'fleet',
  });
  // Optional server-side filtering (matches VehicleTable / FilterChips)
  const { status, search } = req.query;
  if (status && status !== 'all') {
    merged = merged.filter((v) => v.status === String(status).toLowerCase());
  }
  if (search && String(search).trim()) {
    const q = String(search).trim().toLowerCase();
    merged = merged.filter((v) =>
      [v.name, v.plate, v.deviceId, v.model, v.driver, v.location]
        .filter(Boolean)
        .some((val) => String(val).toLowerCase().includes(q))
    );
  }
  res.json({
    success: true,
    cached,
    fetchedAt: new Date(fetchedAt).toISOString(),
    serverTime: bfLiveRes?.server_time || new Date().toISOString(),
    refreshAfterS: bfLiveRes?.refresh_after_s || 10,
    lastChangedAt: bf.getLastLiveChangeAt(),
    count: merged.length,
    data: merged,
  });
};

// GET /api/vehicles/archived (super_admin only)
export const listArchivedVehicles = async (req, res) => {
  const [{ vehicles: bfVehicles }, metaState] = await Promise.all([
    bf.getFleetVehicles(false),
    findMetadataState(),
  ]);

  let archived = bfVehicles
    .filter((v) => isArchivedVehicle(v, metaState))
    .map((v) => {
      const meta = matchArchivedMeta(v, metaState);
      return {
        ...mergeVehicleRecord({ bfVehicle: v, meta }),
        archived: true,
        archivedAt: meta.updatedAt || null,
      };
    });

  archived = filterByUserDepots(archived, req.user);
  res.json({ success: true, count: archived.length, data: archived });
};

// GET /api/vehicles/empty-fields
export const listEmptyFields = async (req, res) => {
  const [{ vehicles: bfVehicles }, metaState] = await Promise.all([
    bf.getFleetVehicles(false),
    findMetadataState(),
  ]);

  const activeVehicles = bfVehicles.filter((v) => !isArchivedVehicle(v, metaState));
  const reports = activeVehicles
    .filter((v) => {
      const meta = matchMeta(v, {}, metaState);
      return filterByUserDepots([mergeVehicleRecord({ bfVehicle: v, meta })], req.user).length > 0;
    })
    .map((v) => {
      const meta = matchMeta(v, {}, metaState);
      return getVehicleEmptyFieldsReport({ bfVehicle: v, meta });
    });

  res.json({ success: true, count: reports.length, data: reports });
};

// PATCH /api/vehicles/:vehicle/archive (super_admin only; by vehicleId or imei)
export const archiveVehicle = async (req, res) => {
  const { canonicalId, canonicalImei, canonicalPlate } = await resolveVehicleContext(
    req.params.vehicle,
    req.user,
    { allowArchived: true }
  );

  await VehicleMetadata.findOneAndUpdate(
    { vehicleId: canonicalId },
    {
      $set: {
        vehicleId: canonicalId,
        ...(canonicalImei ? { deviceId: canonicalImei } : {}),
        ...(canonicalPlate ? { plate: canonicalPlate } : {}),
        archived: true,
      },
    },
    { upsert: true }
  );

  res.json({
    success: true,
    message: 'Vehicle archived from fleet roster',
    data: { id: canonicalId, deviceId: canonicalImei, archived: true },
  });
};

// PATCH /api/vehicles/:vehicle/restore (super_admin only; by vehicleId or imei)
export const restoreVehicle = async (req, res) => {
  const { canonicalId, canonicalImei, canonicalPlate } = await resolveVehicleContext(
    req.params.vehicle,
    req.user,
    { allowArchived: true }
  );

  await VehicleMetadata.findOneAndUpdate(
    { vehicleId: canonicalId },
    {
      $set: {
        vehicleId: canonicalId,
        ...(canonicalImei ? { deviceId: canonicalImei } : {}),
        ...(canonicalPlate ? { plate: canonicalPlate } : {}),
        archived: false,
      },
    },
    { upsert: true }
  );

  res.json({
    success: true,
    message: 'Vehicle restored to active fleet roster',
    data: { id: canonicalId, deviceId: canonicalImei, archived: false },
  });
};

// GET /api/vehicles/:vehicle/empty-fields (by vehicleId or imei)
export const getVehicleEmptyFields = async (req, res) => {
  const { bfVehicle, meta } = await resolveVehicleContext(req.params.vehicle, req.user);
  res.json({
    success: true,
    data: getVehicleEmptyFieldsReport({ bfVehicle, meta }),
  });
};
