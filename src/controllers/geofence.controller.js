import mongoose from 'mongoose';
import Geofence from '../models/Geofence.js';
import VehicleMetadata from '../models/Vehicle.js';
import ApiError from '../utils/ApiError.js';
import * as bf from '../services/batteryFlow.service.js';
import { mergeVehicleRecord } from '../utils/vehicleMapper.js';
import {
  syncHubGeofencesFromBatteryFlow,
  enrichGeofencesWithVehicles,
  filterGeofencesByUserDepots,
} from '../services/geofence.service.js';

const UPDATABLE_GEOFENCE_FIELDS = [
  'name',
  'type',
  'lat',
  'lon',
  'radius',
  'status',
  'alerts',
  'hubId',
  'hubName',
  'city',
  'clientName',
  'supervisorName',
  'supervisorPhone',
  'supervisorEmail',
];

const loadActiveFleetForGeofences = async () => {
  const [{ vehicles: bfVehicles }, bfLiveRes, metaDocs] = await Promise.all([
    bf.getFleetVehicles(false),
    bf.getFleetLive({ forceRefresh: false }),
    VehicleMetadata.find({}).lean(),
  ]);

  const liveVehicles = Array.isArray(bfLiveRes?.vehicles) ? bfLiveRes.vehicles : [];
  await syncHubGeofencesFromBatteryFlow({ bfVehicles, liveVehicles, metaDocs });

  const liveById = new Map();
  liveVehicles.forEach((lv) => {
    const id = lv.vehicle_id || lv.id;
    if (id) liveById.set(id, lv);
  });

  const byId = new Map();
  const byImei = new Map();
  const byPlate = new Map();
  const archivedIds = new Set();
  const archivedImeis = new Set();
  const archivedPlates = new Set();

  metaDocs.forEach((doc) => {
    const plate = doc.plate ? String(doc.plate).toUpperCase().trim() : '';
    const imei = doc.deviceId ? String(doc.deviceId).toUpperCase().trim() : '';
    if (doc.archived) {
      if (doc.vehicleId) archivedIds.add(doc.vehicleId);
      if (imei) archivedImeis.add(imei);
      if (plate) archivedPlates.add(plate);
      return;
    }
    if (doc.vehicleId) byId.set(doc.vehicleId, doc);
    if (imei) byImei.set(imei, doc);
    if (plate) byPlate.set(plate, doc);
  });

  const activeVehicles = bfVehicles
    .filter((v) => {
      const id = v.vehicle_id || v.id;
      const imei = String(v.imei || '').toUpperCase().trim();
      const plate = String(v.registration || '').toUpperCase().trim();
      return !(
        (id && archivedIds.has(id)) ||
        (imei && archivedImeis.has(imei)) ||
        (plate && archivedPlates.has(plate))
      );
    })
    .map((v) => {
      const id = v.vehicle_id || v.id;
      const live = liveById.get(id) || {};
      const imei = String(v.imei || '').toUpperCase().trim();
      const plate = String(v.registration || '').toUpperCase().trim();
      const meta = (id && byId.get(id)) || (imei && byImei.get(imei)) || (plate && byPlate.get(plate)) || {};
      return mergeVehicleRecord({ bfVehicle: v, bfLive: live, meta });
    });

  return activeVehicles;
};

// GET /api/geofences
export const listGeofences = async (req, res) => {
  const activeVehicles = await loadActiveFleetForGeofences();
  const docs = await Geofence.find({}).sort({ createdAt: -1 }).lean();
  const visible = filterGeofencesByUserDepots(docs, req.user);
  const enriched = enrichGeofencesWithVehicles(visible, activeVehicles);

  res.json({
    success: true,
    count: enriched.length,
    data: enriched,
  });
};

// GET /api/geofences/:id
export const getGeofence = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new ApiError(400, 'Invalid geofence ID');
  }
  const zone = await Geofence.findById(req.params.id).lean();
  if (!zone) {
    throw new ApiError(404, 'Geofence not found');
  }
  if (filterGeofencesByUserDepots([zone], req.user).length === 0) {
    throw new ApiError(403, 'You do not have access to this geofence');
  }

  const activeVehicles = await loadActiveFleetForGeofences();
  const [enriched] = enrichGeofencesWithVehicles([zone], activeVehicles);
  res.json({ success: true, data: enriched });
};

// POST /api/geofences (super_admin only)
export const createGeofence = async (req, res) => {
  const { name, lat, lon, radius = 2.0, type = 'Depot', status = 'Active', alerts = 'Entry + exit' } = req.body;
  if (!name || !String(name).trim()) {
    throw new ApiError(400, 'Geofence name is required');
  }
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) {
    throw new ApiError(400, 'Valid numeric lat and lon are required');
  }

  const payload = {
    name: String(name).trim(),
    type,
    lat: Number(lat),
    lon: Number(lon),
    radius: Number(radius) || 2.0,
    status,
    alerts,
    autoCreated: false,
  };

  for (const field of ['hubId', 'hubName', 'city', 'clientName', 'supervisorName', 'supervisorPhone', 'supervisorEmail']) {
    if (req.body[field] !== undefined) payload[field] = req.body[field];
  }
  if (payload.hubName) {
    payload.hubKey = String(payload.hubName).toLowerCase().trim();
  }

  const doc = await Geofence.create(payload);
  const activeVehicles = await loadActiveFleetForGeofences();
  const [enriched] = enrichGeofencesWithVehicles([doc], activeVehicles);

  res.status(201).json({ success: true, data: enriched });
};

// PATCH /api/geofences/:id (super_admin & admin within depot)
export const updateGeofence = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new ApiError(400, 'Invalid geofence ID');
  }
  const existing = await Geofence.findById(req.params.id).lean();
  if (!existing) {
    throw new ApiError(404, 'Geofence not found');
  }
  if (filterGeofencesByUserDepots([existing], req.user).length === 0) {
    throw new ApiError(403, 'You do not have access to this geofence');
  }

  const updates = {};
  for (const field of UPDATABLE_GEOFENCE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(req.body, field)) continue;
    if (['lat', 'lon', 'radius'].includes(field)) {
      const num = Number(req.body[field]);
      if (!Number.isFinite(num)) {
        throw new ApiError(400, `${field} must be a valid number`);
      }
      updates[field] = num;
    } else {
      updates[field] = req.body[field];
    }
  }
  if (updates.hubName) {
    updates.hubKey = String(updates.hubName).toLowerCase().trim();
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, 'No valid geofence fields provided to update');
  }

  const updated = await Geofence.findByIdAndUpdate(
    req.params.id,
    { $set: updates },
    { new: true, runValidators: true }
  ).lean();

  const activeVehicles = await loadActiveFleetForGeofences();
  const [enriched] = enrichGeofencesWithVehicles([updated], activeVehicles);
  res.json({ success: true, data: enriched });
};

// DELETE /api/geofences/:id (super_admin only)
export const deleteGeofence = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new ApiError(400, 'Invalid geofence ID');
  }
  const deleted = await Geofence.findByIdAndDelete(req.params.id).lean();
  if (!deleted) {
    throw new ApiError(404, 'Geofence not found');
  }
  res.json({ success: true, message: 'Geofence deleted' });
};
