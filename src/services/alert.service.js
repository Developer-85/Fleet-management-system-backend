import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import Alert from '../models/Alert.js';
import Geofence from '../models/Geofence.js';
import VehicleMetadata from '../models/Vehicle.js';
import * as bf from './batteryFlow.service.js';
import { haversineKm } from './geofence.service.js';
import { getSettings } from './settings.service.js';
import logger from '../utils/logger.js';
import { formatVehicleName, formatVehiclePlate } from '../utils/vehicleMapper.js';

const IST_TZ = 'Asia/Kolkata';
const ALERT_COOLDOWN_MS = Number(process.env.ALERT_COOLDOWN_MS) || 30 * 60 * 1000;
const LOW_BATTERY_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours
const CRITICAL_BATTERY_PCT = 10;
const OFFLINE_RECOVERY_MIN_MS = 2 * 24 * 60 * 60 * 1000; // 2 days

const alertEmitter = new EventEmitter();
alertEmitter.setMaxListeners(100);

const vehicleTelemetryState = new Map(); // canonicalId -> { soc, isCharging, overspeed, highTemp, rawState, offlineSince }
const vehicleGeofenceState = new Map(); // `${canonicalId}:${geofenceId}` -> boolean
let unsubscribeLive = null;

export const isVehicleCharging = (vehicleId) => {
  if (!vehicleId) return false;
  return Boolean(vehicleTelemetryState.get(String(vehicleId))?.isCharging);
};

export const formatAlert = (doc) => {
  const d = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const occurred = new Date(d.occurredAt || d.createdAt || Date.now());
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: IST_TZ }).format(occurred);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(occurred);

  return {
    id: String(d._id),
    sev: d.sev,
    type: d.type,
    vehicleId: d.vehicleId || null,
    deviceId: d.deviceId || null,
    plate: d.plate || null,
    vehicle: d.vehicle,
    hubName: d.hubName || null,
    hubId: d.hubId || null,
    msg: d.msg,
    actionable: Boolean(d.actionable),
    read: Boolean(d.read),
    dismissed: Boolean(d.dismissed),
    dismissedAt: d.dismissedAt || null,
    metadata: d.metadata || null,
    date,
    time,
    timestamp: occurred.getTime(),
  };
};

export function subscribeAlerts(handler) {
  alertEmitter.on('new_alert', handler);
  return () => alertEmitter.off('new_alert', handler);
}

export function canUserAccessAlert(alert, user) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  if (!Array.isArray(user.depotIds) || user.depotIds.includes('*')) return true;
  if (user.depotIds.length === 0) return false;

  const allowed = new Set(user.depotIds.map((d) => String(d).toLowerCase().trim()));
  return [alert.hubId, alert.hubKey, alert.hubName]
    .filter(Boolean)
    .some((val) => allowed.has(String(val).toLowerCase().trim()));
}

const COOLDOWN_DEDUP_TYPES = ['LOW_BATTERY', 'OVERSPEED', 'DEVICE_OFFLINE', 'DEVICE_ONLINE', 'CHARGING', 'FULLY_CHARGED'];

const createAndEmitAlert = async (payload, cooldownMs = ALERT_COOLDOWN_MS) => {
  const recentCutoff = new Date(Date.now() - cooldownMs);
  if (COOLDOWN_DEDUP_TYPES.includes(payload.type)) {
    const query = {
      vehicleId: payload.vehicleId,
      type: payload.type,
      dismissed: false,
      occurredAt: { $gte: recentCutoff },
    };
    if (payload.type === 'LOW_BATTERY') {
      query.sev = payload.sev;
    }
    const exists = await Alert.exists(query);
    if (exists) return null;
  }

  const created = await Alert.create(payload);
  const formatted = formatAlert(created);
  alertEmitter.emit('new_alert', { alert: formatted, hubKey: payload.hubKey, hubId: payload.hubId });
  return formatted;
};

export async function evaluateLiveVehicleAlerts(changedVehicles = []) {
  if (mongoose.connection.readyState !== 1) return [];
  if (!Array.isArray(changedVehicles) || changedVehicles.length === 0) return [];

  const [{ vehicles: bfVehicles }, metaDocs, activeGeofences, policy] = await Promise.all([
    bf.getFleetVehicles(false).catch(() => ({ vehicles: [] })),
    VehicleMetadata.find({}).lean(),
    Geofence.find({ status: 'Active' }).lean(),
    getSettings(),
  ]);
  const lowBatteryPct = Number(policy.lowBattery) || 20;
  const overspeedKmph = Number(policy.overspeed) || 30;
  const highTempC = Number(policy.highBatteryTemp) || 45;

  const bfById = new Map();
  bfVehicles.forEach((v) => {
    const id = v.vehicle_id || v.id;
    if (id) bfById.set(id, v);
  });

  const metaById = new Map();
  const metaByImei = new Map();
  const archivedIds = new Set();
  const archivedImeis = new Set();

  metaDocs.forEach((doc) => {
    const imei = doc.deviceId ? String(doc.deviceId).toUpperCase().trim() : '';
    if (doc.archived) {
      if (doc.vehicleId) archivedIds.add(doc.vehicleId);
      if (imei) archivedImeis.add(imei);
      return;
    }
    if (doc.vehicleId) metaById.set(doc.vehicleId, doc);
    if (imei) metaByImei.set(imei, doc);
  });

  const emitted = [];

  for (const lv of changedVehicles) {
    const canonicalId = lv.vehicle_id || lv.id;
    if (!canonicalId) continue;

    const bfVehicle = bfById.get(canonicalId) || {};
    const imei = String(lv.imei || bfVehicle.imei || '').trim();
    const imeiUpper = imei.toUpperCase();
    if (archivedIds.has(canonicalId) || (imeiUpper && archivedImeis.has(imeiUpper))) {
      continue;
    }

    const meta = metaById.get(canonicalId) || (imeiUpper && metaByImei.get(imeiUpper)) || {};
    const rawPlate = bfVehicle.registration || lv.registration || meta.plate || '—';
    const model = bfVehicle.model || meta.model || null;
    const plate = formatVehiclePlate({ model, plate: rawPlate });
    const vehicleName = formatVehicleName({ name: meta.name, label: bfVehicle.label, plate: rawPlate });
    const hubName = bfVehicle.hub || meta.customerHubName || meta.hubName || null;
    const hubKey = hubName ? String(hubName).toLowerCase().trim() : null;
    const hubId = meta.hubId || null;

    const baseInfo = {
      vehicleId: canonicalId,
      deviceId: imei || null,
      plate,
      vehicle: vehicleName,
      hubKey,
      hubId,
      hubName,
      occurredAt: lv.observed_at ? new Date(lv.observed_at) : new Date(),
    };

    const prev = vehicleTelemetryState.get(canonicalId);
    const rawSoc = lv.soc_pct !== null && lv.soc_pct !== undefined ? Number(lv.soc_pct) : null;
    const soc = rawSoc !== null && Number.isFinite(rawSoc) ? rawSoc : null;
    const speed = lv.position?.speed_kmph !== null && lv.position?.speed_kmph !== undefined
      ? Number(lv.position.speed_kmph)
      : null;
    const tempC = lv.battery_temp_c ?? lv.temp_c ?? lv.max_cell_temp_c ?? null;
    const numTempC = tempC !== null && tempC !== undefined ? Number(tempC) : null;

    const rawState = lv.state || 'no_data';
    const isOnline = rawState !== 'offline' && rawState !== 'no_data';
    const isCriticalBattery = isOnline && soc !== null && soc <= CRITICAL_BATTERY_PCT;
    const isWarningBattery = isOnline && soc !== null && soc > CRITICAL_BATTERY_PCT && soc <= lowBatteryPct;
    const isOverspeed = speed !== null && Number.isFinite(speed) && speed > overspeedKmph;
    const isHighTemp = numTempC !== null && Number.isFinite(numTempC) && numTempC >= highTempC;

    const explicitCharging = lv.charging === true || lv.is_charging === true;
    const socIncreasedWhileStopped =
      isOnline &&
      rawState !== 'moving' &&
      prev &&
      prev.soc !== null &&
      soc !== null &&
      soc > prev.soc;
    const continuingCharge =
      isOnline &&
      rawState !== 'moving' &&
      Boolean(prev?.isCharging) &&
      soc !== null &&
      prev?.soc !== null &&
      soc >= prev.soc &&
      soc < 100;
    const isCharging = isOnline && (explicitCharging || socIncreasedWhileStopped || continuingCharge);
    const isFullyCharged = isOnline && soc !== null && soc >= 100;

    // 1. Low battery: <= 10% critical (every 2h), <= policy.lowBattery (20%) warning (every 2h)
    if (isCriticalBattery) {
      const alert = await createAndEmitAlert(
        {
          ...baseInfo,
          sev: 'critical',
          type: 'LOW_BATTERY',
          msg: `Critical battery at ${Math.round(soc)}% (≤ ${CRITICAL_BATTERY_PCT}%) — immediate charge required`,
          actionable: true,
          metadata: { soc: Math.round(soc), thresholdPct: CRITICAL_BATTERY_PCT },
        },
        LOW_BATTERY_COOLDOWN_MS,
      );
      if (alert) emitted.push(alert);
    } else if (isWarningBattery) {
      const alert = await createAndEmitAlert(
        {
          ...baseInfo,
          sev: 'warning',
          type: 'LOW_BATTERY',
          msg: `Low battery at ${Math.round(soc)}% (≤ ${lowBatteryPct}%) — return to depot recommended`,
          actionable: true,
          metadata: { soc: Math.round(soc), thresholdPct: lowBatteryPct },
        },
        LOW_BATTERY_COOLDOWN_MS,
      );
      if (alert) emitted.push(alert);
    }

    // 2. Overspeed (> policy.overspeed, default 30 km/h) -> critical
    if (isOverspeed && (!prev || !prev.overspeed)) {
      const alert = await createAndEmitAlert({
        ...baseInfo,
        sev: 'critical',
        type: 'OVERSPEED',
        msg: `Overspeed alert: ${Math.round(speed)} km/h recorded (limit: ${overspeedKmph} km/h)`,
        actionable: true,
        metadata: { speedKmph: Math.round(speed), limitKmph: overspeedKmph, lat: lv.position?.lat ?? null, lon: lv.position?.lon ?? null },
      });
      if (alert) emitted.push(alert);
    }

    // 3. High battery temperature (>= policy.highBatteryTemp)
    if (isHighTemp && (!prev || !prev.highTemp)) {
      const alert = await createAndEmitAlert({
        ...baseInfo,
        sev: 'critical',
        type: 'HIGH_BATTERY_TEMP',
        msg: `Battery temperature exceeded threshold (${numTempC.toFixed(1)}°C ≥ ${highTempC}°C)`,
        actionable: true,
        metadata: { tempC: numTempC, thresholdC: highTempC },
      });
      if (alert) emitted.push(alert);
    }

    // 4. Offline & back-online transitions
    let offlineSince = null;
    if (rawState === 'offline') {
      const observedMs = lv.observed_at ? new Date(lv.observed_at).getTime() : NaN;
      const ageMs = Number.isFinite(Number(lv.age_s)) ? Date.now() - Number(lv.age_s) * 1000 : NaN;
      offlineSince = prev?.offlineSince ?? (Number.isFinite(observedMs) ? observedMs : Number.isFinite(ageMs) ? ageMs : Date.now());
    }

    if (prev && prev.rawState !== 'offline' && rawState === 'offline') {
      const alert = await createAndEmitAlert({
        ...baseInfo,
        sev: 'critical',
        type: 'DEVICE_OFFLINE',
        msg: 'Device offline — no live telemetry received',
        actionable: true,
        metadata: { previousState: prev.rawState, ageS: lv.age_s ?? null },
      });
      if (alert) emitted.push(alert);
    } else if (prev && prev.rawState === 'offline' && isOnline) {
      let prevOfflineSince = prev.offlineSince;
      if (!prevOfflineSince) {
        const lastOfflineAlert = await Alert.findOne({ vehicleId: canonicalId, type: 'DEVICE_OFFLINE' })
          .sort({ occurredAt: -1 })
          .select('occurredAt')
          .lean();
        prevOfflineSince = lastOfflineAlert?.occurredAt ? new Date(lastOfflineAlert.occurredAt).getTime() : null;
      }
      const offlineDurationMs = prevOfflineSince ? Date.now() - prevOfflineSince : 0;
      if (offlineDurationMs >= OFFLINE_RECOVERY_MIN_MS) {
        const offlineDays = Math.floor(offlineDurationMs / (24 * 60 * 60 * 1000));
        const alert = await createAndEmitAlert({
          ...baseInfo,
          sev: 'info',
          type: 'DEVICE_ONLINE',
          msg: `Device back online after ${offlineDays} day${offlineDays === 1 ? '' : 's'}`,
          actionable: false,
          metadata: {
            offlineDays,
            offlineSince: new Date(prevOfflineSince).toISOString(),
            previousState: prev.rawState,
          },
        });
        if (alert) emitted.push(alert);
      }
    }

    // 5. Charging & fully charged info alerts
    if (isCharging && (!prev || !prev.isCharging) && (soc === null || soc < 100)) {
      const alert = await createAndEmitAlert({
        ...baseInfo,
        sev: 'info',
        type: 'CHARGING',
        msg: `Vehicle is charging${soc !== null ? ` (${Math.round(soc)}%)` : ''}`,
        actionable: false,
        metadata: { soc: soc !== null ? Math.round(soc) : null },
      });
      if (alert) emitted.push(alert);
    }

    if (isFullyCharged && prev && prev.soc !== null && prev.soc < 100) {
      const alert = await createAndEmitAlert({
        ...baseInfo,
        sev: 'info',
        type: 'FULLY_CHARGED',
        msg: 'Vehicle is fully charged (100%)',
        actionable: false,
        metadata: { soc: 100 },
      });
      if (alert) emitted.push(alert);
    }

    vehicleTelemetryState.set(canonicalId, {
      soc,
      isCharging,
      overspeed: isOverspeed,
      highTemp: isHighTemp,
      rawState,
      offlineSince,
    });

    // 5. Geofence entry / exit transitions (respecting global policy + zone alerts)
    const lat = lv.position?.lat;
    const lon = lv.position?.lon;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      for (const zone of activeGeofences) {
        const key = `${canonicalId}:${zone._id}`;
        const distanceKm = haversineKm(lat, lon, zone.lat, zone.lon);
        const inside = distanceKm <= zone.radius;
        const prevInside = vehicleGeofenceState.get(key);

        if (prevInside === undefined) {
          vehicleGeofenceState.set(key, inside);
          continue;
        }

        if (prevInside !== inside) {
          vehicleGeofenceState.set(key, inside);
          const isRestricted = zone.type === 'Restricted';

          if (!prevInside && inside && policy.geofenceEntry && zone.alerts !== 'Exit only') {
            const alert = await createAndEmitAlert({
              ...baseInfo,
              sev: isRestricted ? 'warning' : 'info',
              type: 'GEOFENCE_ENTRY',
              msg: `Geofence entered: ${zone.name}`,
              actionable: isRestricted,
              metadata: { geofenceId: String(zone._id), geofenceName: zone.name, geofenceType: zone.type, lat, lon, distanceKm: Number(distanceKm.toFixed(2)) },
            });
            if (alert) emitted.push(alert);
          } else if (prevInside && !inside && policy.geofenceExit && zone.alerts !== 'Entry only') {
            const alert = await createAndEmitAlert({
              ...baseInfo,
              sev: isRestricted ? 'warning' : 'info',
              type: 'GEOFENCE_EXIT',
              msg: `Geofence exited: ${zone.name}`,
              actionable: isRestricted,
              metadata: { geofenceId: String(zone._id), geofenceName: zone.name, geofenceType: zone.type, lat, lon, distanceKm: Number(distanceKm.toFixed(2)) },
            });
            if (alert) emitted.push(alert);
          }
        }
      }
    }
  }

  return emitted;
}

export function startAlertEvaluator() {
  if (unsubscribeLive) return;
  unsubscribeLive = bf.subscribeLiveChanges(async ({ changedVehicles }) => {
    try {
      await evaluateLiveVehicleAlerts(changedVehicles);
    } catch (err) {
      logger.warn(`Alert evaluation skipped: ${err.message}`);
    }
  });
  logger.info('Alert evaluator started (dynamic thresholds from Settings)');
}

export function stopAlertEvaluator() {
  unsubscribeLive?.();
  unsubscribeLive = null;
}
