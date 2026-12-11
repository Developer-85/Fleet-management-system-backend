import Geofence from '../models/Geofence.js';
import logger from '../utils/logger.js';

const syncedHubKeys = new Set();

export const haversineKm = (lat1, lon1, lat2, lon2) => {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

export const parseLatLongString = (val) => {
  if (!val || typeof val !== 'string') return null;
  const parts = val.split(',').map((p) => Number(p.trim()));
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  if (parts[0] < -90 || parts[0] > 90 || parts[1] < -180 || parts[1] > 180) return null;
  return { lat: parts[0], lon: parts[1] };
};

export const filterGeofencesByUserDepots = (geofences, user) => {
  if (!user) return [];
  if (user.role === 'super_admin') return geofences;
  if (!Array.isArray(user.depotIds) || user.depotIds.includes('*')) return geofences;
  if (user.depotIds.length === 0) return [];

  const allowed = new Set(user.depotIds.map((d) => String(d).toLowerCase().trim()));
  return geofences.filter((g) =>
    [g.hubId, g.hubKey, g.hubName, g.name]
      .filter(Boolean)
      .some((val) => allowed.has(String(val).toLowerCase().trim()))
  );
};

export async function syncHubGeofencesFromBatteryFlow({
  bfVehicles = [],
  liveVehicles = [],
  metaDocs = [],
} = {}) {
  if (!Array.isArray(bfVehicles) || bfVehicles.length === 0) return;

  const liveById = new Map();
  liveVehicles.forEach((lv) => {
    const id = lv.vehicle_id || lv.id;
    if (id) liveById.set(id, lv);
  });

  const metaByVehicleId = new Map();
  const metaByImei = new Map();
  metaDocs.forEach((doc) => {
    if (doc.vehicleId) metaByVehicleId.set(doc.vehicleId, doc);
    if (doc.deviceId) metaByImei.set(doc.deviceId, doc);
  });

  const hubs = new Map();
  for (const v of bfVehicles) {
    const hubName = v.hub ? String(v.hub).trim() : '';
    if (!hubName) continue;
    const hubKey = hubName.toLowerCase();
    if (syncedHubKeys.has(hubKey)) continue;

    const id = v.vehicle_id || v.id;
    const meta = (id && metaByVehicleId.get(id)) || (v.imei && metaByImei.get(v.imei)) || {};
    if (meta.archived) continue;

    if (!hubs.has(hubKey)) {
      hubs.set(hubKey, {
        hubKey,
        hubName,
        city: v.city || meta.city || null,
        hubId: meta.hubId || null,
        clientName: meta.clientName || null,
        supervisorName: meta.hubSupervisorName || null,
        supervisorPhone: meta.hubSupervisorPhone || null,
        supervisorEmail: meta.hubSupervisorEmail || null,
        explicitCoord: parseLatLongString(meta.customerHubLatLong),
        liveCoords: [],
      });
    }

    const entry = hubs.get(hubKey);
    if (!entry.explicitCoord && meta.customerHubLatLong) {
      entry.explicitCoord = parseLatLongString(meta.customerHubLatLong);
    }
    if (!entry.hubId && meta.hubId) entry.hubId = meta.hubId;
    if (!entry.clientName && meta.clientName) entry.clientName = meta.clientName;
    if (!entry.supervisorName && meta.hubSupervisorName) entry.supervisorName = meta.hubSupervisorName;
    if (!entry.supervisorPhone && meta.hubSupervisorPhone) entry.supervisorPhone = meta.hubSupervisorPhone;
    if (!entry.supervisorEmail && meta.hubSupervisorEmail) entry.supervisorEmail = meta.hubSupervisorEmail;

    const live = id ? liveById.get(id) : null;
    const lat = live?.position?.lat ?? meta.lat;
    const lon = live?.position?.lon ?? meta.lon;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      entry.liveCoords.push({ lat, lon });
    }
  }

  if (hubs.size === 0) return;

  const ops = [];
  const newlyAttempted = [];

  for (const hub of hubs.values()) {
    let center = hub.explicitCoord;
    if (!center && hub.liveCoords.length > 0) {
      const avgLat = hub.liveCoords.reduce((s, c) => s + c.lat, 0) / hub.liveCoords.length;
      const avgLon = hub.liveCoords.reduce((s, c) => s + c.lon, 0) / hub.liveCoords.length;
      center = { lat: Number(avgLat.toFixed(6)), lon: Number(avgLon.toFixed(6)) };
    }
    if (!center) continue;

    newlyAttempted.push(hub.hubKey);
    ops.push({
      updateOne: {
        filter: { hubKey: hub.hubKey },
        update: {
          $setOnInsert: {
            name: hub.hubName,
            type: 'Depot',
            lat: center.lat,
            lon: center.lon,
            radius: 2.0,
            status: 'Active',
            alerts: 'Entry + exit',
            hubKey: hub.hubKey,
            hubName: hub.hubName,
            ...(hub.hubId ? { hubId: hub.hubId } : {}),
            ...(hub.city ? { city: hub.city } : {}),
            ...(hub.clientName ? { clientName: hub.clientName } : {}),
            ...(hub.supervisorName ? { supervisorName: hub.supervisorName } : {}),
            ...(hub.supervisorPhone ? { supervisorPhone: hub.supervisorPhone } : {}),
            ...(hub.supervisorEmail ? { supervisorEmail: hub.supervisorEmail } : {}),
            autoCreated: true,
          },
        },
        upsert: true,
      },
    });
  }

  if (ops.length > 0) {
    try {
      await Geofence.bulkWrite(ops, { ordered: false });
      newlyAttempted.forEach((k) => syncedHubKeys.add(k));
    } catch (err) {
      logger.warn(`Hub geofence auto-sync skipped: ${err.message}`);
    }
  }
}

export function resetGeofenceSyncCache() {
  syncedHubKeys.clear();
}

export function enrichGeofencesWithVehicles(geofences = [], vehicles = []) {
  return geofences.map((zone) => {
    const z = typeof zone.toObject === 'function' ? zone.toObject() : zone;
    const zoneKey = String(z.hubKey || z.hubName || z.name || '').toLowerCase().trim();

    const assignedHubVehiclesCount = vehicles.filter((v) => {
      const vHub = String(v.customerHubName || '').toLowerCase().trim();
      const vHubId = String(v.hubId || '').toLowerCase().trim();
      return (zoneKey && vHub === zoneKey) || (z.hubId && vHubId === String(z.hubId).toLowerCase().trim());
    }).length;

    const members = [];
    if (z.status === 'Active') {
      for (const v of vehicles) {
        if (!Number.isFinite(v.lat) || !Number.isFinite(v.lon)) continue;
        const distanceKm = haversineKm(v.lat, v.lon, z.lat, z.lon);
        if (distanceKm <= z.radius) {
          members.push({
            id: v.id,
            name: v.name,
            plate: v.plate,
            deviceId: v.deviceId,
            status: v.status,
            battery: v.battery,
            speed: v.speed,
            lat: v.lat,
            lon: v.lon,
            distanceKm: Number(distanceKm.toFixed(2)),
          });
        }
      }
    }

    return {
      id: String(z._id),
      name: z.name,
      type: z.type,
      lat: z.lat,
      lon: z.lon,
      radius: z.radius,
      status: z.status,
      alerts: z.alerts,
      hubId: z.hubId || null,
      hubName: z.hubName || null,
      city: z.city || null,
      clientName: z.clientName || null,
      supervisorName: z.supervisorName || null,
      supervisorPhone: z.supervisorPhone || null,
      supervisorEmail: z.supervisorEmail || null,
      autoCreated: Boolean(z.autoCreated),
      vehicles: members.length,
      assignedHubVehiclesCount,
      counts: {
        total: members.length,
        online: members.filter((m) => m.status === 'online').length,
        idle: members.filter((m) => m.status === 'idle').length,
        alert: members.filter((m) => m.status === 'alert').length,
        offline: members.filter((m) => m.status === 'offline').length,
      },
      members,
      createdAt: z.createdAt,
      updatedAt: z.updatedAt,
    };
  });
}
