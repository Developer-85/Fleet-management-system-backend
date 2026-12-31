import { getCachedLocation, reverseGeocode } from '../services/geocode.service.js';

const IST_TZ = 'Asia/Kolkata';

export function formatRelativeTime(iso) {
  if (!iso) return 'Offline';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return 'Recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function computeSignal(bfLive = {}) {
  const state = bfLive?.state ? String(bfLive.state).toLowerCase() : '';
  if (state === 'offline' || state === 'no_data') return 0;

  let ageS = bfLive?.age_s;
  if (ageS === null || ageS === undefined || !Number.isFinite(Number(ageS))) {
    if (!bfLive?.observed_at) return 0;
    const observedMs = Date.parse(bfLive.observed_at);
    if (Number.isNaN(observedMs)) return 0;
    ageS = Math.max(0, (Date.now() - observedMs) / 1000);
  } else {
    ageS = Math.max(0, Number(ageS));
  }

  if (ageS <= 30) return 5;
  if (ageS <= 120) return 4;
  if (ageS <= 300) return 3;
  if (ageS <= 900) return 2;
  return 1;
}

export function mapBatteryFlowStateToUiStatus(bfState, socPct, batteryTempC, statusOverride) {
  if (statusOverride) return statusOverride;
  if (socPct !== null && socPct !== undefined && Number(socPct) <= 15 && bfState !== 'offline' && bfState !== 'no_data') {
    return 'alert';
  }
  if (batteryTempC !== null && batteryTempC !== undefined && Number(batteryTempC) >= 45) {
    return 'alert';
  }
  switch (bfState) {
    case 'moving':
      return 'online';
    case 'stopped':
      return 'idle';
    case 'offline':
    case 'no_data':
    default:
      return 'offline';
  }
}

/**
 * Formats a concise vehicle display name using custom metadata, BatteryFlow label, or plate.
 */
export function formatVehicleName({ name, label, plate } = {}) {
  const customName = name ? String(name).trim() : '';
  if (customName) return customName;
  const bfLabel = label ? String(label).trim() : '';
  if (bfLabel) return bfLabel;
  return plate ? String(plate).trim() : '—';
}

/**
 * Formats the display plate as `model (plate)` when model is available.
 */
export function formatVehiclePlate({ model, plate } = {}) {
  const cleanPlate = plate ? String(plate).trim() : '—';
  if (!cleanPlate || cleanPlate === '—') return '—';
  const cleanModel = model ? String(model).trim() : '';
  if (cleanModel && cleanModel !== '—') {
    return `${cleanModel} (${cleanPlate})`;
  }
  return cleanPlate;
}

export const BATTERYFLOW_FIELD_EXTRACTORS = {
  plate: (bf = {}) => bf.registration,
  deviceId: (bf = {}) => bf.imei,
  oem: (bf = {}) => bf.make,
  model: (bf = {}) => bf.model,
  assetType: (bf = {}) => bf.vehicle_type,
  color: (bf = {}) => bf.color || bf.colour,
  chassisNumber: (bf = {}) => bf.chassis_number || bf.vin,
  dataSourcePlatform: (bf = {}) => bf.telematics_vendor,
  batterySerial: (bf = {}) => bf.battery?.serial_number ?? bf.battery_serial,
  batteryCapacityKwh: (bf = {}) => bf.battery?.rated_energy_kwh ?? bf.rated_kwh ?? bf.battery_capacity_kwh,
  city: (bf = {}) => bf.city,
  hubId: (bf = {}) => bf.hub_id,
  customerHubName: (bf = {}) => bf.hub,
};

// Metadata fields editable via PATCH /api/vehicles/:vehicle and PATCH /api/vehicles/bulk
// Excludes live sensor telemetry, id/vehicleId, and archived.
export const UPDATABLE_METADATA_SPECS = {
  name: 'string',
  plate: 'string',
  type: 'string',
  assetType: 'string',
  cartType: 'string',
  oem: 'string',
  model: 'string',
  variant: 'string',
  color: 'string',
  chassisNumber: 'string',
  deliveryDate: 'string',
  regType: 'string',
  registrationDate: 'string',
  tempRegNumber: 'string',
  tempRegDate: 'string',
  tempRegExpiry: 'string',
  commissionDate: 'string',

  simNumber: 'string',
  firmware: 'string',
  dataSourcePlatform: 'string',
  locked: 'boolean',

  batterySerial: 'string',
  batteryCapacityKwh: 'number',
  batteryCapacityAh: 'number',
  batteryChemistry: 'string',
  batteryType: 'string',
  batteryNominalVoltage: 'string',
  totalRangeKm: 'number',
  chargerVariant: 'string',
  chargerSerialNo: 'string',
  chargerCapacity: 'string',

  location: 'string',
  city: 'string',
  hubId: 'string',
  customerHubName: 'string',
  customerHubLatLong: 'string',
  clientName: 'string',
  driver: 'string',
  driverPhone: 'string',
  hubSupervisorName: 'string',
  hubSupervisorPhone: 'string',
  hubSupervisorEmail: 'string',

  insurerName: 'string',
  insuranceExpiry: 'string',
  insuranceStatus: 'string',
  insuranceAttachment: 'string',
  fitnessExpiry: 'string',
  warrantyStartDate: 'string',
  warrantyDuration: 'string',
  warrantyExpiry: 'string',
  warrantyCycles: 'number',
  warrantyKm: 'number',
  amcCoverage: 'string',
  amcStartDate: 'string',
  amcEndDate: 'string',

  financingType: 'string',
  ownerName: 'string',
  hypothecation: 'string',
  hypothecatedTo: 'string',
  invoiceNumber: 'string',
  invoiceDate: 'string',
  invoiceValue: 'number',
  parties: 'array',
  statusOverride: 'string',
};

export const isFieldPresent = (val, fieldName) => {
  if (val === null || val === undefined) return false;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return false;
    if (fieldName === 'driver' && trimmed.toLowerCase() === 'unassigned') return false;
    return true;
  }
  if (typeof val === 'number') return Number.isFinite(val);
  return true;
};

const coerceMetadataValue = (val, kind) => {
  if (val === null || val === undefined) return val;
  if (kind === 'number') {
    if (val === '') return undefined;
    const num = Number(val);
    return Number.isFinite(num) ? num : undefined;
  }
  if (kind === 'boolean') {
    if (typeof val === 'boolean') return val;
    const str = String(val).trim().toLowerCase();
    if (['true', '1', 'yes'].includes(str)) return true;
    if (['false', '0', 'no'].includes(str)) return false;
    return undefined;
  }
  if (kind === 'array') {
    return Array.isArray(val) ? val : undefined;
  }
  return typeof val === 'string' ? val.trim() : String(val);
};

export function pickNonBatteryFlowFields(input = {}, bfVehicle = {}, { skipEmpty = false } = {}) {
  const updates = {};
  const skippedBatteryFlowFields = [];
  const normalizedInput = { ...input };
  if (normalizedInput.status && !normalizedInput.statusOverride) {
    normalizedInput.statusOverride = normalizedInput.status;
  }

  for (const [field, kind] of Object.entries(UPDATABLE_METADATA_SPECS)) {
    if (!Object.prototype.hasOwnProperty.call(normalizedInput, field)) continue;

    const bfExtractor = BATTERYFLOW_FIELD_EXTRACTORS[field];
    if (bfExtractor && isFieldPresent(bfExtractor(bfVehicle), field)) {
      if (isFieldPresent(normalizedInput[field], field)) {
        skippedBatteryFlowFields.push(field);
      }
      continue;
    }

    const rawVal = normalizedInput[field];
    if (skipEmpty && !isFieldPresent(rawVal, field)) continue;

    const coerced = coerceMetadataValue(rawVal, kind);
    if (coerced === undefined) continue;
    if (skipEmpty && !isFieldPresent(coerced, field)) continue;

    updates[field] = coerced;
  }

  return { updates, skippedBatteryFlowFields };
}

export function getVehicleEmptyFieldsReport({ bfVehicle = {}, meta = {} }) {
  const emptyFields = [];
  const populatedFromBatteryFlow = [];
  const populatedFromMetadata = [];

  for (const field of Object.keys(UPDATABLE_METADATA_SPECS)) {
    if (field === 'statusOverride') continue;

    const bfExtractor = BATTERYFLOW_FIELD_EXTRACTORS[field];
    if (bfExtractor && isFieldPresent(bfExtractor(bfVehicle), field)) {
      populatedFromBatteryFlow.push(field);
      continue;
    }

    if (isFieldPresent(meta[field], field)) {
      populatedFromMetadata.push(field);
    } else {
      emptyFields.push(field);
    }
  }

  return {
    id: bfVehicle.vehicle_id || bfVehicle.id || meta.vehicleId || null,
    plate: bfVehicle.registration || meta.plate || null,
    deviceId: bfVehicle.imei || meta.deviceId || null,
    emptyCount: emptyFields.length,
    emptyFields,
    populatedFromBatteryFlow,
    populatedFromMetadata,
  };
}

export function mergeVehicleRecord({
  bfVehicle = {},
  bfLive = {},
  bfLatestBattery = null,
  bfEfficiency = null,
  meta = {},
}) {
  const id = bfVehicle.id || bfVehicle.vehicle_id || bfLive.vehicle_id || meta.vehicleId;
  const rawPlate = bfVehicle.registration || bfLive.registration || meta.plate || '—';
  const deviceId = bfVehicle.imei || bfLive.imei || meta.deviceId || id;

  const soc = bfLive.soc_pct ?? bfLatestBattery?.soc_mean ?? bfLatestBattery?.soc ?? null;
  const soh = bfLatestBattery?.soh_mean ?? bfLatestBattery?.soh ?? bfLatestBattery?.soh_pct ?? null;
  const voltageV = bfLatestBattery?.voltage_mean ?? bfLatestBattery?.pack_voltage_mean ?? bfLatestBattery?.voltage_v ?? null;
  const currentA = bfLatestBattery?.current_mean ?? bfLatestBattery?.current_a ?? null;
  const batteryTempC =
    bfLatestBattery?.max_cell_temp_c ??
    bfLatestBattery?.cell_temp_max ??
    bfLatestBattery?.temp_c ??
    null;

  const capacityKwh =
    bfVehicle.battery?.rated_energy_kwh ??
    bfVehicle.rated_kwh ??
    bfVehicle.battery_capacity_kwh ??
    meta.batteryCapacityKwh ??
    null;

  // Method 2: Rolling 7d Wh/km (with model/hub median fallback) + SoH + 5% reserve SoC
  const RESERVE_SOC_PCT = 5;
  const efficiencyWhPerKm = bfEfficiency?.whPerKm ? Math.round(bfEfficiency.whPerKm) : null;
  const kwhPerKm = efficiencyWhPerKm ? efficiencyWhPerKm / 1000 : null;
  const sohFactor = soh !== null && soh !== undefined ? Number(soh) / 100 : 1;
  const usableCapacityKwh = capacityKwh ? Number(capacityKwh) * sohFactor : null;

  const totalRangeKm =
    meta.totalRangeKm ??
    (usableCapacityKwh && kwhPerKm
      ? Math.round(usableCapacityKwh / kwhPerKm)
      : capacityKwh
      ? Math.round(capacityKwh * 4.5)
      : null);

  const usableSocFraction =
    soc !== null && soc !== undefined
      ? kwhPerKm
        ? Math.max(0, (Number(soc) - RESERVE_SOC_PCT) / (100 - RESERVE_SOC_PCT))
        : Number(soc) / 100
      : null;

  const rangeKm =
    meta.rangeKm ??
    (usableSocFraction !== null && totalRangeKm !== null
      ? Math.round(usableSocFraction * totalRangeKm)
      : null);

  const lat = bfLive.position?.lat ?? meta.lat ?? null;
  const lon = bfLive.position?.lon ?? meta.lon ?? null;
  const speed = bfLive.position?.speed_kmph !== null && bfLive.position?.speed_kmph !== undefined
    ? Math.round(bfLive.position.speed_kmph)
    : 0;

  const status = mapBatteryFlowStateToUiStatus(bfLive.state, soc, batteryTempC, meta.statusOverride);
  const oem = bfVehicle.make || meta.oem || null;
  const model = bfVehicle.model || meta.model || null;
  const plate = formatVehiclePlate({ model, plate: rawPlate });
  const customerHubName = bfVehicle.hub || meta.customerHubName || meta.hubName || null;

  return {
    // Core IDs
    id,
    name: formatVehicleName({ name: meta.name, label: bfVehicle.label, plate: rawPlate }),
    plate,
    type: meta.type || null,
    assetType: bfVehicle.vehicle_type || meta.assetType || null,
    cartType: meta.cartType || null,
    oem,
    model,
    variant: meta.variant || null,
    color: bfVehicle.color || bfVehicle.colour || meta.color || null,
    chassisNumber: bfVehicle.chassis_number || bfVehicle.vin || meta.chassisNumber || null,

    // Live Telemetry (VehicleTable + LiveTelemetryTab + VehicleLeftMap)
    status,
    rawState: bfLive.state || 'no_data',
    battery: soc !== null && soc !== undefined ? Math.round(Number(soc)) : 0,
    socObservedAt: bfLive.soc_observed_at || null,
    health: soh !== null && soh !== undefined ? Number(Number(soh).toFixed(1)) : null,
    voltageV: voltageV !== null && voltageV !== undefined ? Number(Number(voltageV).toFixed(1)) : null,
    currentA: currentA !== null && currentA !== undefined ? Number(Number(currentA).toFixed(1)) : null,
    currentSign: bfLatestBattery?.current_sign || null,
    batteryTempC: batteryTempC !== null && batteryTempC !== undefined ? Number(Number(batteryTempC).toFixed(1)) : null,
    speed,
    headingDeg: bfLive.position?.heading_deg ?? null,
    ignition: bfLive.ignition ?? null,
    odometerKm: bfLive.odometer_km ?? null,
    odometerObservedAt: bfLive.odometer_observed_at || null,
    lat,
    lon,
    location: bfLive.location || getCachedLocation(lat, lon) || meta.location || null,
    lastSeen: formatRelativeTime(bfLive.observed_at),
    observedAt: bfLive.observed_at || null,
    ageS: bfLive.age_s ?? null,
    rangeKm,
    totalRangeKm,
    efficiencyWhPerKm,
    efficiencySource: bfEfficiency?.source || null,
    locked: meta.locked ?? false,
    signal: computeSignal(bfLive),

    // Hardware & Telematics (HardwareTab + BatterySpecsTab)
    deviceId,
    simNumber: meta.simNumber || null,
    firmware: meta.firmware || null,
    dataSourcePlatform: bfVehicle.telematics_vendor || meta.dataSourcePlatform || null,

    // Battery & Charger Specs (BatterySpecsTab)
    batterySerial: bfVehicle.battery?.serial_number || bfVehicle.battery_serial || meta.batterySerial || null,
    batteryCapacityKwh: capacityKwh,
    batteryCapacityAh: meta.batteryCapacityAh ?? null,
    batteryChemistry: meta.batteryChemistry || null,
    batteryType: meta.batteryType || null,
    batteryNominalVoltage: meta.batteryNominalVoltage || null,
    chargerVariant: meta.chargerVariant || null,
    chargerSerialNo: meta.chargerSerialNo || null,
    chargerCapacity: meta.chargerCapacity || null,

    // Driver & Hub Contacts (DriverContactsTab)
    driver: meta.driver || null,
    driverPhone: meta.driverPhone || null,
    hubId: meta.hubId || bfVehicle.hub_id || null,
    city: bfVehicle.city || meta.city || null,
    customerHubName,
    customerHubLatLong: meta.customerHubLatLong || null,
    clientName: meta.clientName || null,
    hubSupervisorName: meta.hubSupervisorName || null,
    hubSupervisorPhone: meta.hubSupervisorPhone || null,
    hubSupervisorEmail: meta.hubSupervisorEmail || null,

    // Compliance & Passport (ComplianceDocsTab + PassportTab)
    insurerName: meta.insurerName || null,
    insuranceExpiry: meta.insuranceExpiry || null,
    insuranceStatus: meta.insuranceStatus || (meta.insuranceExpiry ? 'Valid' : 'Not Set'),
    insuranceAttachment: meta.insuranceAttachment || null,
    fitnessExpiry: meta.fitnessExpiry || null,
    warrantyStartDate: meta.warrantyStartDate || null,
    warrantyDuration: meta.warrantyDuration || null,
    warrantyExpiry: meta.warrantyExpiry || null,
    warrantyCycles: meta.warrantyCycles ?? null,
    warrantyKm: meta.warrantyKm ?? null,
    amcCoverage: meta.amcCoverage || null,
    amcStartDate: meta.amcStartDate || null,
    amcEndDate: meta.amcEndDate || null,
    regType: meta.regType || null,
    registrationDate: meta.registrationDate || null,
    tempRegNumber: meta.tempRegNumber || null,
    tempRegDate: meta.tempRegDate || null,
    tempRegExpiry: meta.tempRegExpiry || null,
    financingType: meta.financingType || null,
    ownerName: meta.ownerName || null,
    hypothecation: meta.hypothecation || null,
    hypothecatedTo: meta.hypothecatedTo || null,
    invoiceNumber: meta.invoiceNumber || null,
    invoiceDate: meta.invoiceDate || null,
    invoiceValue: meta.invoiceValue ?? null,
    parties: meta.parties,
    bmsCycleCount: bfLatestBattery?.bms_cycle_count ?? bfLatestBattery?.cycle_count ?? null,
  };
}

// Date formatting helpers in Asia/Kolkata
const toIstDateStr = (iso) => {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: IST_TZ }).format(new Date(iso));
};

const toIstTimeLabel = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  const dateStr = toIstDateStr(iso);
  const todayStr = toIstDateStr(new Date().toISOString());
  const yestStr = toIstDateStr(new Date(Date.now() - 86_400_000).toISOString());
  const timePart = new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
  if (dateStr === todayStr) return `Today, ${timePart}`;
  if (dateStr === yestStr) return `Yesterday, ${timePart}`;
  return `${dateStr}, ${timePart}`;
};

const getDateCategory = (iso) => {
  if (!iso) return 'month';
  const dateStr = toIstDateStr(iso);
  const todayStr = toIstDateStr(new Date().toISOString());
  const yestStr = toIstDateStr(new Date(Date.now() - 86_400_000).toISOString());
  if (dateStr === todayStr) return 'today';
  if (dateStr === yestStr) return 'yesterday';
  const ageDays = (Date.now() - new Date(iso).getTime()) / 86_400_000;
  return ageDays <= 7 ? 'week' : 'month';
};

const formatDuration = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

// Map BatteryFlow /timeline response into: timelineEvents, trips, chargingSessions, parkingSessions
export function mapTimelineResponse(rawTimeline, vehicleMeta = {}) {
  const extractItems = (raw) => {
    if (Array.isArray(raw)) return raw;
    if (!raw || typeof raw !== 'object') return [];
    if (raw.trip_id) return [raw];
    for (const key of ['trips', 'items', 'events', 'timeline', 'data']) {
      const value = raw[key];
      if (Array.isArray(value) && value.length) return value;
      if (value && typeof value === 'object') {
        const nested = extractItems(value);
        if (nested.length) return nested;
      }
    }
    return [];
  };
  const items = extractItems(rawTimeline);

  const trips = [];
  const chargingSessions = [];
  const parkingSessions = [];
  const stoppages = [];
  const seenParkingSessions = new Set();
  const seenStoppages = new Set();
  const timelineEvents = [];

  items.forEach((item, idx) => {
    const kind = String(item.type || item.kind || item.event_type || '').toLowerCase();
    const isTripRecord = kind === 'trip' || kind === 'trip_completed' || (!kind && Boolean(item.trip_id));
    const startAt = item.start || item.start_time || item.started_at || item.startedAt || item.timestamp;
    const endAt = item.end || item.end_time || item.ended_at || item.endedAt || startAt;
    const durationSec =
      item.duration_s ??
      (startAt && endAt ? Math.max(0, (new Date(endAt) - new Date(startAt)) / 1000) : 0);
    const startSoc = item.soc_start ?? item.start_soc ?? item.start_soc_pct ?? null;
    const endSoc = item.soc_end ?? item.end_soc ?? item.end_soc_pct ?? null;
    const distanceKm = item.distance_km ?? 0;
    const energyKwh = item.energy_kwh ?? item.energy_used_kwh ?? item.energy_charged_kwh ?? null;
    const startPos = item.start_position || item.startPosition || item.origin_position || item.originPosition || item.position || {};
    const endPos = item.end_position || item.endPosition || item.destination_position || item.destinationPosition || startPos;
    const coordinate = (value) => {
      if (value == null || value === '') return null;
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };
    const startLat = coordinate(startPos.lat ?? startPos.latitude ?? item.start_lat ?? item.origin_lat);
    const startLon = coordinate(startPos.lon ?? startPos.lng ?? startPos.longitude ?? item.start_lon ?? item.start_lng ?? item.origin_lon ?? item.origin_lng);
    const endLat = coordinate(endPos.lat ?? endPos.latitude ?? item.end_lat ?? item.destination_lat);
    const endLon = coordinate(endPos.lon ?? endPos.lng ?? endPos.longitude ?? item.end_lon ?? item.end_lng ?? item.destination_lon ?? item.destination_lng);
    const locationLabel = (value) => typeof value === 'string' ? value : value?.name || value?.address || value?.label || '';
    const originName = locationLabel(item.start_location || item.startLocation || item.origin || item.from_location || item.from);
    const destinationName = locationLabel(item.end_location || item.endLocation || item.destination || item.to_location || item.to);

    if (isTripRecord) {
      const socDelta = startSoc != null && endSoc != null ? Math.max(0, Math.round(startSoc - endSoc)) : null;
      trips.push({
        id: String(item.trip_id || item.id || `trip-${startAt || 'unknown'}-${endAt || 'unknown'}-${Number(distanceKm) || 0}`),
        tripNumber: `Trip #${item.trip_number || idx + 1}`,
        time: toIstTimeLabel(startAt),
        date: toIstDateStr(startAt),
        dateCategory: getDateCategory(startAt),
        startedAt: startAt,
        endedAt: endAt,
        distance: `${Number(distanceKm).toFixed(1)} km`,
        distanceKm: Number(distanceKm),
        duration: formatDuration(durationSec),
        durationMin: Math.round(durationSec / 60),
        from: originName || (startLat !== null && startLon !== null ? `${startLat.toFixed(4)}, ${startLon.toFixed(4)}` : 'Location unavailable'),
        to: destinationName || (endLat !== null && endLon !== null ? `${endLat.toFixed(4)}, ${endLon.toFixed(4)}` : 'Location unavailable'),
        startLat,
        startLon,
        endLat,
        endLon,
        startBattery: startSoc,
        endBattery: endSoc,
        batteryUsed: socDelta !== null ? `${socDelta}% used` : null,
        batteryUsedKwh: energyKwh !== null ? `${Number(energyKwh).toFixed(2)} kWh` : null,
        avgSpeed: item.avg_speed_kmph != null ? `${Math.round(item.avg_speed_kmph)} km/h` : null,
        maxSpeed: item.max_speed_kmph != null ? `${Math.round(item.max_speed_kmph)} km/h` : null,
        efficiency: distanceKm > 0 && energyKwh != null ? `${(energyKwh / distanceKm).toFixed(2)} kWh/km` : null,
        driver: vehicleMeta.driver || 'Unassigned',
        status: 'Completed',
        isLastRide: false,
      });

      timelineEvents.push({
        id: String(item.trip_id || `evt-trip-${idx}`),
        timestamp: formatRelativeTime(endAt),
        eventType: 'TRIP_COMPLETED',
        message: `Completed ${Number(distanceKm).toFixed(1)} km trip (${formatDuration(durationSec)})`,
        severity: 'info',
        color: 'var(--color-accent)',
        location: item.end_location || vehicleMeta.location || 'Route End',
        metadata: `Avg: ${Math.round(item.avg_speed_kmph || 0)} km/h${startSoc != null && endSoc != null ? `, SoC: ${startSoc}% → ${endSoc}%` : ''}`,
      });
    } else if (kind === 'charge' || kind === 'charging') {
      const kwh = Number(energyKwh ?? item.energy_charged_kwh ?? 0);
      chargingSessions.push({
        id: String(item.id || `CS-${toIstDateStr(startAt).replace(/-/g, '')}-${idx + 1}`),
        title: kwh >= 6 ? 'Full Recharge Session' : 'Top-Up Charge',
        date: toIstTimeLabel(startAt),
        isoDate: toIstDateStr(startAt),
        period: getDateCategory(startAt),
        duration: formatDuration(durationSec),
        durationMin: Math.round(durationSec / 60),
        kwh: Number(kwh.toFixed(2)),
        startSoc,
        endSoc,
        station: item.location || vehicleMeta.location || 'Depot Charger',
        connector: vehicleMeta.chargerVariant || 'On Board',
        peak: vehicleMeta.chargerCapacity || '3.3 kW',
        isRecent: idx === 0,
      });

      timelineEvents.push({
        id: String(item.id || `evt-chg-${idx}`),
        timestamp: formatRelativeTime(endAt),
        eventType: 'CHARGING_SESSION',
        message: `Charged +${kwh.toFixed(2)} kWh (${startSoc ?? '—'}% → ${endSoc ?? '—'}% SoC)`,
        severity: 'success',
        color: 'var(--color-green)',
        location: item.location || vehicleMeta.location || 'Charging Bay',
        metadata: `Duration: ${formatDuration(durationSec)}`,
      });
    } else if (['stop', 'stopped', 'park', 'parked', 'parking', 'dwell', 'vehicle_stop', 'vehicle_stopped'].includes(kind)) {
      // Stop / parking dwell
      const socDelta = startSoc != null && endSoc != null ? Number((endSoc - startSoc).toFixed(1)) : 0;
      const rawLocation = typeof item.location === 'string'
        ? item.location
        : item.location?.name || item.location?.address || item.location?.label || '';
      const parkLat = startLat ?? vehicleMeta.lat ?? null;
      const parkLon = startLon ?? vehicleMeta.lon ?? null;
      const location = rawLocation || getCachedLocation(parkLat, parkLon) || vehicleMeta.location || 'Parked Location';
      const sessionId = item.id || item.session_id || item.event_id;
      const checkIn = toIstTimeLabel(startAt);
      const checkOut = endAt ? toIstTimeLabel(endAt) : 'Present';
      // Some upstream responses repeat the same session in both event and timeline arrays.
      // Collapse only exact duplicate records so later visits to the same place remain distinct.
      const dedupeKey = item.session_id
        ? `session:${item.session_id}`
        : `${location}|${startAt || ''}|${endAt || ''}`;
      if (!seenParkingSessions.has(dedupeKey)) {
        seenParkingSessions.add(dedupeKey);
        parkingSessions.push({
          id: String(sessionId || `park-${idx + 1}`),
          location,
          depotName: vehicleMeta.customerHubName || vehicleMeta.hubName || vehicleMeta.location || 'Fleet Hub',
          lat: parkLat,
          lon: parkLon,
          checkIn,
          checkOut,
          duration: formatDuration(durationSec),
          period: getDateCategory(startAt),
          status: endAt ? 'Completed' : 'Active',
          isCurrent: !endAt,
          startSoc,
          endSoc,
          drainPercent: `${socDelta >= 0 ? '+' : ''}${socDelta}%`,
          _startMs: new Date(startAt).getTime(),
          _endMs: new Date(endAt).getTime(),
          _startAt: startAt,
          _endAt: endAt,
        });
      }

      const rawEndAt = item.end || item.end_time || item.ended_at || item.endedAt || null;
      const stopDurationSec = item.duration_s
        ?? (startAt ? Math.max(0, ((rawEndAt ? new Date(rawEndAt).getTime() : Date.now()) - new Date(startAt).getTime()) / 1000) : 0);
      const stopLocation = rawLocation || getCachedLocation(parkLat, parkLon) || vehicleMeta.location || 'Stopped Location';
      const drainPct = startSoc != null && endSoc != null
        ? Math.max(0, Number((startSoc - endSoc).toFixed(1)))
        : null;
      const stopDedupeKey = item.session_id
        ? `session:${item.session_id}`
        : `${stopLocation}|${startAt || ''}|${rawEndAt || ''}`;
      if (!seenStoppages.has(stopDedupeKey)) {
        seenStoppages.add(stopDedupeKey);
        stoppages.push({
          id: String(sessionId || `stop-${idx + 1}`),
          locationName: stopLocation,
          location: stopLocation,
          address: stopLocation,
          lat: parkLat,
          lon: parkLon,
          startTime: toIstTimeLabel(startAt),
          endTime: rawEndAt ? toIstTimeLabel(rawEndAt) : 'Ongoing',
          dateLabel: toIstDateStr(startAt),
          date: toIstDateStr(startAt),
          duration: formatDuration(stopDurationSec),
          durationSec: Math.round(stopDurationSec),
          period: getDateCategory(startAt),
          isCurrent: !rawEndAt,
          startSoc,
          endSoc,
          drainPct,
          charging: Boolean(item.charging),
          startedAt: startAt || null,
          endedAt: rawEndAt,
          _startMs: startAt ? new Date(startAt).getTime() : 0,
        });
      }

      if (!timelineEvents.some((event) => event.id === String(sessionId || `evt-stop-${idx}`))) timelineEvents.push({
        id: String(sessionId || `evt-stop-${idx}`),
        timestamp: formatRelativeTime(endAt),
        eventType: 'VEHICLE_STOP',
        message: `Stopped for ${formatDuration(durationSec)}`,
        severity: 'info',
        color: 'var(--color-gray)',
        location,
        metadata: startSoc != null ? `SoC: ${startSoc}% → ${endSoc ?? startSoc}%` : undefined,
      });
    }
  });

  if (trips.length > 0) {
    trips[trips.length - 1].isLastRide = true;
  }

  const normalizedParking = buildParkingSessionsFromRecords(parkingSessions);

  const normalizedStoppages = stoppages
    .sort((a, b) => b._startMs - a._startMs)
    .map(({ _startMs, ...stop }) => stop);

  return {
    trips: trips.reverse(), // newest first for TripsTab
    chargingSessions: chargingSessions.reverse(),
    parkingSessions: normalizedParking,
    stoppages: normalizedStoppages,
    timelineEvents: timelineEvents.reverse().slice(0, 20),
  };
}

/**
 * Merge nearby same-place stops (<= 500 m, <= 10 min gap) and group repeated
 * parking visits on a ~100 m grid or by location name.
 * Accepts either raw timeline parking entries or MongoDB ParkingSession docs.
 */
export function buildParkingSessionsFromRecords(records = [], vehicleMeta = {}) {
  if (!Array.isArray(records) || records.length === 0) return [];

  const normalizedInputs = records.map((record, idx) => {
    if (Number.isFinite(record._startMs)) return record;

    const startIso = record.startedAt instanceof Date
      ? record.startedAt.toISOString()
      : record.startedAt;
    const endIso = record.endedAt instanceof Date
      ? record.endedAt.toISOString()
      : (record.endedAt || null);
    const startMs = startIso ? new Date(startIso).getTime() : NaN;
    const endMs = endIso
      ? new Date(endIso).getTime()
      : (Number.isFinite(startMs) && Number.isFinite(record.durationSec)
        ? startMs + record.durationSec * 1000
        : Date.now());
    const startSoc = record.startSoc ?? null;
    const endSoc = record.endSoc ?? null;
    const socDelta = startSoc != null && endSoc != null ? Number((endSoc - startSoc).toFixed(1)) : 0;
    const lat = record.lat ?? null;
    const lon = record.lon ?? null;
    const location = record.location
      || getCachedLocation(lat, lon)
      || vehicleMeta.location
      || GENERIC_PARKED_LOCATION;
    const isCurrent = Boolean(record.isCurrent || !endIso);

    return {
      id: String(record.sessionId || record.id || `park-${idx + 1}`),
      location,
      depotName: record.depotName || vehicleMeta.customerHubName || vehicleMeta.hubName || vehicleMeta.location || 'Fleet Hub',
      lat,
      lon,
      date: toIstDateStr(startIso),
      checkIn: toIstTimeLabel(startIso),
      checkOut: endIso ? toIstTimeLabel(endIso) : 'Present',
      duration: formatDuration(record.durationSec ?? Math.max(0, (endMs - startMs) / 1000)),
      period: getDateCategory(startIso),
      status: isCurrent ? 'Active' : 'Completed',
      isCurrent,
      startSoc,
      endSoc,
      drainPercent: `${socDelta >= 0 ? '+' : ''}${socDelta}%`,
      _startMs: startMs,
      _endMs: endMs,
      _startAt: startIso,
      _endAt: endIso,
    };
  });

  // A vehicle can produce several short stop events while it remains at one site.
  // Treat nearby same-place stops separated by at most 10 minutes as one visit.
  const distanceMeters = (a, b) => {
    if (![a.lat, a.lon, b.lat, b.lon].every((value) => Number.isFinite(Number(value)))) return Infinity;
    const radians = (value) => Number(value) * Math.PI / 180;
    const dLat = radians(b.lat - a.lat);
    const dLon = radians(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2
      + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 6_371_000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  };

  const chronologicalParking = normalizedInputs
    .filter((session) => Number.isFinite(session._startMs))
    .sort((a, b) => a._startMs - b._startMs);
  const mergedParking = [];
  for (const session of chronologicalParking) {
    const previous = mergedParking[mergedParking.length - 1];
    const samePlace = previous
      && previous.location.trim().toLowerCase() === session.location.trim().toLowerCase()
      && distanceMeters(previous, session) <= 500;
    const gapMs = samePlace ? session._startMs - previous._endMs : Infinity;
    if (samePlace && gapMs <= 10 * 60 * 1000 && session._endMs >= previous._startMs) {
      previous._endMs = Math.max(previous._endMs, session._endMs);
      previous._endAt = previous._endMs === session._endMs ? session._endAt : previous._endAt;
      previous.checkOut = previous._endAt ? toIstTimeLabel(previous._endAt) : 'Present';
      previous.duration = formatDuration(Math.max(0, (previous._endMs - previous._startMs) / 1000));
      previous.endSoc = session.endSoc;
      if (previous.startSoc != null && previous.endSoc != null) {
        const socDelta = Number((previous.endSoc - previous.startSoc).toFixed(1));
        previous.drainPercent = `${socDelta >= 0 ? '+' : ''}${socDelta}%`;
      }
      previous.status = session.status;
      previous.isCurrent = session.isCurrent;
    } else {
      mergedParking.push({ ...session });
    }
  }
  return groupRepeatedParkingSessions(mergedParking);
}

const GRID_STEP_DEG = 0.0009; // ~100 m latitude step
const GENERIC_PARKED_LOCATION = 'Parked Location';
const parkingDurationSecMap = new WeakMap();

const hasCoordinates = (session) => (
  [session.lat, session.lon].every((value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)))
);

const isGenericLocation = (location) => {
  const normalized = String(location || '').trim().toLowerCase();
  return !normalized || normalized === GENERIC_PARKED_LOCATION.toLowerCase();
};

const getParkingLocationKey = (session) => {
  const dayKey = session.date || session.period || 'unknown';
  if (hasCoordinates(session)) {
    const latCell = Math.round(Number(session.lat) / GRID_STEP_DEG);
    const lonCell = Math.round(Number(session.lon) / GRID_STEP_DEG);
    return `${dayKey}|grid:${latCell}|${lonCell}`;
  }
  const name = String(session.location || '').trim().toLowerCase();
  return isGenericLocation(name) ? `${dayKey}|id:${session.id}` : `${dayKey}|name:${name}`;
};

const formatParkCountLabel = (count) => `${count} ${count === 1 ? 'time' : 'times'} park here`;

const buildVisitEntry = (session) => ({
  id: session.id,
  checkIn: session.checkIn,
  checkOut: session.checkOut,
  duration: session.duration,
  startSoc: session.startSoc ?? null,
  endSoc: session.endSoc ?? null,
  drainPercent: session.drainPercent || '0%',
  isCurrent: Boolean(session.isCurrent),
});

const parseSocDelta = (session) => {
  if (session.startSoc != null && session.endSoc != null) {
    return Number((session.endSoc - session.startSoc).toFixed(1));
  }
  const parsed = Number.parseFloat(String(session.drainPercent || '0').replace('%', ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Merge parking entries (already ordered newest-first) that share the same
 * day and non-generic location name into a single entry.
 */
function mergeParkingByLocationName(sessions) {
  const byName = new Map();

  for (const session of sessions) {
    const dayKey = session.date || session.period || 'unknown';
    const normalized = String(session.location || '').trim().toLowerCase();
    const key = isGenericLocation(normalized) ? `${dayKey}|id:${session.id}` : `${dayKey}|name:${normalized}`;
    const existing = byName.get(key);
    const sessionDurationSec = parkingDurationSecMap.get(session) ?? 0;

    if (!existing) {
      const clone = { ...session, visits: Array.isArray(session.visits) ? [...session.visits] : [buildVisitEntry(session)] };
      parkingDurationSecMap.set(clone, sessionDurationSec);
      byName.set(key, clone);
      continue;
    }

    const totalCount = (existing.parkCount || 1) + (session.parkCount || 1);
    const totalDurationSec = (parkingDurationSecMap.get(existing) ?? 0) + sessionDurationSec;
    const totalDelta = Number((parseSocDelta(existing) + parseSocDelta(session)).toFixed(1));
    existing.parkCount = totalCount;
    existing.parkCountLabel = formatParkCountLabel(totalCount);
    existing.duration = formatDuration(totalDurationSec);
    existing.drainPercent = `${totalDelta >= 0 ? '+' : ''}${totalDelta}%`;
    existing.visits = [...(existing.visits || []), ...(session.visits || [buildVisitEntry(session)])];
    parkingDurationSecMap.set(existing, totalDurationSec);
  }

  return Array.from(byName.values());
}

/**
 * Collapse repeated parking visits on the same day and ~100 m grid (or by name
 * when coordinates are unavailable) into one entry with accumulated duration,
 * total battery drain %, and individual visit windows.
 */
function groupRepeatedParkingSessions(mergedParking) {
  const grouped = new Map();

  for (const session of mergedParking) {
    const visitDurationSec = Number.isFinite(session._endMs)
      ? Math.max(0, (session._endMs - session._startMs) / 1000)
      : 0;
    const visitDelta = parseSocDelta(session);
    const visitEntry = buildVisitEntry(session);
    const key = getParkingLocationKey(session);
    const existing = grouped.get(key);

    if (!existing) {
      grouped.set(key, {
        ...session,
        parkCount: 1,
        _totalDurationSec: visitDurationSec,
        _totalSocDelta: visitDelta,
        _visits: [{ ...visitEntry, _startMs: session._startMs }],
      });
      continue;
    }

    existing.parkCount += 1;
    existing._totalDurationSec += visitDurationSec;
    existing._totalSocDelta = Number((existing._totalSocDelta + visitDelta).toFixed(1));
    existing._visits.push({ ...visitEntry, _startMs: session._startMs });

    if (session._startMs >= existing._startMs) {
      const { parkCount, _totalDurationSec, _totalSocDelta, _visits, location: existingLocation } = existing;
      const preferredLocation = isGenericLocation(session.location) && !isGenericLocation(existingLocation)
        ? existingLocation
        : session.location;
      Object.assign(existing, session, {
        location: preferredLocation,
        parkCount,
        _totalDurationSec,
        _totalSocDelta,
        _visits,
      });
    }
  }

  const normalized = Array.from(grouped.values())
    .sort((a, b) => b._startMs - a._startMs)
    .map(({ _startMs, _endMs, _startAt, _endAt, _totalDurationSec, _totalSocDelta, _visits, ...session }) => {
      const visits = _visits
        .sort((a, b) => b._startMs - a._startMs)
        .map(({ _startMs: _vStart, ...visit }) => visit);
      const entry = {
        ...session,
        duration: formatDuration(_totalDurationSec),
        drainPercent: `${_totalSocDelta >= 0 ? '+' : ''}${_totalSocDelta}%`,
        parkCount: session.parkCount,
        parkCountLabel: formatParkCountLabel(session.parkCount),
        visits,
      };
      parkingDurationSecMap.set(entry, _totalDurationSec);
      return entry;
    });

  return mergeParkingByLocationName(normalized);
}

/**
 * Resolve coordinate-only trip labels through the shared, rate-limited cache.
 * Wait for a few labels so the first response is useful; warm the rest async.
 */
export async function enrichTripLocations(trips = [], { maxWaitLookups = 4, timeoutMs = 3500 } = {}) {
  if (!Array.isArray(trips) || trips.length === 0) return trips;

  const points = new Map();
  for (const trip of trips) {
    for (const [label, lat, lon] of [
      [trip.from, trip.startLat, trip.startLon],
      [trip.to, trip.endLat, trip.endLon],
    ]) {
      if (!label || !/^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/.test(String(label).trim())) continue;
      if (lat == null || lon == null) continue;
      points.set(`${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`, [lat, lon]);
    }
  }

  await Promise.all([...points.values()].map(async ([lat, lon], index) => {
    if (index < maxWaitLookups) await reverseGeocode(lat, lon, { timeoutMs });
    else reverseGeocode(lat, lon, { timeoutMs: 0 });
  }));

  return trips.map((trip) => ({
    ...trip,
    from: getCachedLocation(trip.startLat, trip.startLon) || trip.from,
    to: getCachedLocation(trip.endLat, trip.endLon) || trip.to,
  }));
}

const GENERIC_STOPPED_LOCATION = 'Stopped Location';

async function resolveGenericLocations(entries, { isGeneric, applyLocation, timeoutMs = 1500, maxLookups = 5 } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return entries;

  let lookups = 0;
  for (const entry of entries) {
    if (!isGeneric(entry) || !hasCoordinates(entry)) continue;

    const cached = getCachedLocation(entry.lat, entry.lon);
    if (cached) {
      applyLocation(entry, cached);
      continue;
    }

    if (lookups < maxLookups) {
      lookups += 1;
      const geocoded = await reverseGeocode(entry.lat, entry.lon, { timeoutMs });
      if (geocoded) applyLocation(entry, geocoded);
    } else {
      // Warm remaining uncached coordinates in the background without blocking the response.
      reverseGeocode(entry.lat, entry.lon, { timeoutMs: 0 });
    }
  }

  return entries;
}

/**
 * Reverse-geocode grouped parking sessions whose location is still generic
 * ('Parked Location') when valid coordinates are present, then merge any
 * sessions that resolve to the same location name.
 */
export async function enrichParkingSessionLocations(sessions, { timeoutMs = 1500, maxLookups = 5 } = {}) {
  if (!Array.isArray(sessions) || sessions.length === 0) return sessions;

  await resolveGenericLocations(sessions, {
    isGeneric: (session) => isGenericLocation(session.location),
    applyLocation: (session, label) => {
      session.location = label;
    },
    timeoutMs,
    maxLookups,
  });

  const merged = mergeParkingByLocationName(sessions);
  sessions.splice(0, sessions.length, ...merged);
  return sessions;
}

/**
 * Reverse-geocode stoppage entries whose location is still generic
 * ('Stopped Location') when valid coordinates are present.
 */
export async function enrichStoppageLocations(stoppages, { timeoutMs = 1500, maxLookups = 5 } = {}) {
  return resolveGenericLocations(stoppages, {
    isGeneric: (stop) => {
      const normalized = String(stop.locationName || stop.location || '').trim().toLowerCase();
      return !normalized || normalized === GENERIC_STOPPED_LOCATION.toLowerCase();
    },
    applyLocation: (stop, label) => {
      stop.locationName = label;
      stop.location = label;
      stop.address = label;
    },
    timeoutMs,
    maxLookups,
  });
}

const extractStat = (val, preferredKey = 'mean') => {
  if (val === null || val === undefined) return null;
  if (typeof val === 'object') {
    const candidate = val[preferredKey] ?? val.mean ?? val.max ?? val.min;
    return typeof candidate === 'number' && !Number.isNaN(candidate) ? candidate : null;
  }
  const num = Number(val);
  return Number.isNaN(num) ? null : num;
};

// Map BatteryFlow /battery series into Sparkline (24h trend) + BatterySohCurve
export function mapBatterySeries(rawBattery, vehicleMeta = {}) {
  const buckets = Array.isArray(rawBattery)
    ? rawBattery
    : rawBattery?.buckets || rawBattery?.series || rawBattery?.data || [];

  const points = [];
  const labels = [];
  const sohCurve = [];

  const latestBucket = buckets[buckets.length - 1] || {};
  const latestTsRaw = latestBucket.start || latestBucket.bucket_start || latestBucket.timestamp || latestBucket.time;
  const latestTsMs = latestTsRaw ? new Date(latestTsRaw).getTime() : NaN;
  const sparklineCutoffMs = !Number.isNaN(latestTsMs) ? latestTsMs - 24 * 60 * 60 * 1000 : null;

  buckets.forEach((b) => {
    const ts = b.start || b.bucket_start || b.timestamp || b.time;
    const tsMs = ts ? new Date(ts).getTime() : NaN;
    const soc = extractStat(b.soc_mean ?? b.soc ?? b.soc_pct);
    const soh = extractStat(b.soh_mean ?? b.soh ?? b.soh_pct);
    const cycles = extractStat(b.bms_cycle_count ?? b.cycle_count ?? b.cycles, 'max');

    const inLast24h =
      sparklineCutoffMs === null || Number.isNaN(tsMs) || tsMs > sparklineCutoffMs;

    if (soc !== null && inLast24h) {
      points.push(Math.round(soc));
      labels.push(
        ts && !Number.isNaN(tsMs)
          ? new Intl.DateTimeFormat('en-IN', { timeZone: IST_TZ, hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(tsMs))
          : '—'
      );
    }
    if (soh !== null) {
      sohCurve.push({
        timestamp: ts,
        soh: Number(soh.toFixed(1)),
        cycles: cycles !== null ? Math.round(cycles) : null,
      });
    }
  });

  const maxCapacityKwh = Number(vehicleMeta.batteryCapacityKwh) || 12.8;
  const latestSohFromCurve = sohCurve.length > 0 ? sohCurve[sohCurve.length - 1].soh : null;
  const currentSoh =
    extractStat(latestBucket.soh_mean ?? latestBucket.soh ?? latestBucket.soh_pct) ??
    latestSohFromCurve ??
    vehicleMeta.health ??
    null;
  const latestVoltage = extractStat(latestBucket.voltage_mean ?? latestBucket.pack_voltage_mean ?? latestBucket.voltage_v);
  const latestCurrent = extractStat(latestBucket.current_mean ?? latestBucket.current_a);
  const latestTemp = extractStat(latestBucket.max_cell_temp_c ?? latestBucket.cell_temp_max_c ?? latestBucket.cell_temp_max ?? latestBucket.temp_c);
  const latestSoc = extractStat(latestBucket.soc_mean ?? latestBucket.soc ?? latestBucket.soc_pct);
  const latestCycles = extractStat(latestBucket.bms_cycle_count ?? latestBucket.cycle_count ?? latestBucket.cycles, 'max');

  return {
    currentSign: rawBattery?.current_sign || latestBucket?.current_sign || null,
    latest: {
      voltageV: latestVoltage !== null ? Number(latestVoltage.toFixed(1)) : null,
      currentA: latestCurrent !== null ? Number(latestCurrent.toFixed(1)) : null,
      maxCellTempC: latestTemp !== null ? Number(latestTemp.toFixed(1)) : null,
      soh: currentSoh !== null ? Number(Number(currentSoh).toFixed(1)) : null,
      soc: latestSoc !== null ? Math.round(latestSoc) : null,
      bmsCycleCount: latestCycles !== null ? Math.round(latestCycles) : null,
    },
    sparkline24h: {
      points: sparklineCutoffMs === null ? points.slice(-24) : points,
      labels: sparklineCutoffMs === null ? labels.slice(-24) : labels,
    },
    sohSummary: {
      soh: currentSoh !== null ? Number(Number(currentSoh).toFixed(1)) : null,
      cycles: latestCycles !== null ? Math.round(latestCycles) : null,
      maxCapacityKwh,
      retainedKwh: currentSoh != null ? Number(((currentSoh / 100) * maxCapacityKwh).toFixed(1)) : null,
      points: sohCurve,
    },
    buckets,
  };
}
