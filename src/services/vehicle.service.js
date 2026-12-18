import VehicleMetadata from '../models/Vehicle.js';
import { mergeVehicleRecord } from '../utils/vehicleMapper.js';

export const filterByUserDepots = (vehicles, user) => {
  if (!user) return [];
  // Super admins always see all vehicles (they are created with depotIds: [])
  if (user.role === 'super_admin') return vehicles;
  if (!Array.isArray(user.depotIds) || user.depotIds.includes('*')) return vehicles;
  if (user.depotIds.length === 0) return [];

  const allowed = new Set(user.depotIds.map((d) => String(d).toLowerCase().trim()));
  return vehicles.filter((v) => {
    const hub = String(v.hubId || v.customerHubName || v.location || '').toLowerCase().trim();
    return allowed.has(hub);
  });
};

export const findMetadataState = async () => {
  const docs = await VehicleMetadata.find({}).lean();
  const byVehicleId = new Map();
  const byPlate = new Map();
  const byDeviceId = new Map();
  const archivedByVehicleId = new Map();
  const archivedByPlate = new Map();
  const archivedByDeviceId = new Map();
  const archivedIds = new Set();
  const archivedImeis = new Set();
  const archivedPlates = new Set();

  docs.forEach((doc) => {
    const plateUpper = doc.plate ? String(doc.plate).toUpperCase().trim() : '';
    const imeiUpper = doc.deviceId ? String(doc.deviceId).toUpperCase().trim() : '';
    if (doc.archived) {
      if (doc.vehicleId) {
        archivedIds.add(doc.vehicleId);
        archivedByVehicleId.set(doc.vehicleId, doc);
      }
      if (imeiUpper) {
        archivedImeis.add(imeiUpper);
        archivedByDeviceId.set(imeiUpper, doc);
      }
      if (plateUpper) {
        archivedPlates.add(plateUpper);
        archivedByPlate.set(plateUpper, doc);
      }
      return;
    }
    if (doc.vehicleId) byVehicleId.set(doc.vehicleId, doc);
    if (plateUpper) byPlate.set(plateUpper, doc);
    if (imeiUpper) byDeviceId.set(imeiUpper, doc);
  });

  return {
    docs,
    byVehicleId,
    byPlate,
    byDeviceId,
    archivedByVehicleId,
    archivedByPlate,
    archivedByDeviceId,
    archivedIds,
    archivedImeis,
    archivedPlates,
  };
};

export const isArchivedVehicle = (record = {}, metaState, bfFallback = {}) => {
  const id = record.vehicle_id || record.id || bfFallback.vehicle_id || bfFallback.id;
  const imei = String(record.imei || bfFallback.imei || '').toUpperCase().trim();
  const plate = String(record.registration || bfFallback.registration || '').toUpperCase().trim();
  return (
    (id && metaState.archivedIds.has(id)) ||
    (imei && metaState.archivedImeis.has(imei)) ||
    (plate && metaState.archivedPlates.has(plate))
  );
};

export const matchArchivedMeta = (bfVehicle = {}, maps) => {
  const id = bfVehicle.id || bfVehicle.vehicle_id;
  const plate = String(bfVehicle.registration || '').toUpperCase().trim();
  const imei = String(bfVehicle.imei || '').toUpperCase().trim();
  return (
    (id && maps.archivedByVehicleId.get(id)) ||
    (imei && maps.archivedByDeviceId.get(imei)) ||
    (plate && maps.archivedByPlate.get(plate)) ||
    {}
  );
};

export const matchMeta = (bfVehicle, bfLive, maps) => {
  const id = bfVehicle.id || bfVehicle.vehicle_id || bfLive.vehicle_id;
  const plate = String(bfVehicle.registration || bfLive.registration || '').toUpperCase().trim();
  const imei = String(bfVehicle.imei || bfLive.imei || '').toUpperCase().trim();
  return (
    (id && maps.byVehicleId.get(id)) ||
    (plate && maps.byPlate.get(plate)) ||
    (imei && maps.byDeviceId.get(imei)) ||
    {}
  );
};

export const buildMergedVehicles = ({
  bfVehicles = [],
  liveVehicles = [],
  metaState,
  efficiencyMap = null,
  user,
  source = 'fleet',
}) => {
  const bfById = new Map();
  bfVehicles.forEach((v) => {
    const id = v.id || v.vehicle_id;
    if (id) bfById.set(id, v);
  });

  const liveById = new Map();
  liveVehicles.forEach((lv) => {
    const id = lv.vehicle_id || lv.id;
    if (id) liveById.set(id, lv);
  });

  let merged;
  if (source === 'live') {
    merged = liveVehicles
      .filter((lv) => !isArchivedVehicle(lv, metaState, bfById.get(lv.vehicle_id || lv.id)))
      .map((lv) => {
        const id = lv.vehicle_id || lv.id;
        const bfVehicle = bfById.get(id) || {};
        const meta = matchMeta(bfVehicle, lv, metaState);
        const bfEfficiency = efficiencyMap?.get(id) || null;
        return mergeVehicleRecord({ bfVehicle, bfLive: lv, bfEfficiency, meta });
      });
  } else {
    const baseVehicles = bfVehicles.length > 0 ? bfVehicles : liveVehicles;
    merged = baseVehicles
      .filter((v) => !isArchivedVehicle(v, metaState))
      .map((v) => {
        const id = v.id || v.vehicle_id;
        const live = liveById.get(id) || {};
        const meta = matchMeta(v, live, metaState);
        const bfEfficiency = efficiencyMap?.get(id) || null;
        return mergeVehicleRecord({ bfVehicle: v, bfLive: live, bfEfficiency, meta });
      });
  }

  return filterByUserDepots(merged, user);
};
