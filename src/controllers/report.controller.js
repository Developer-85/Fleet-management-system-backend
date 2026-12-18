import VehicleMetadata from '../models/Vehicle.js';
import Trip from '../models/Trip.js';
import ApiError from '../utils/ApiError.js';
import * as bf from '../services/batteryFlow.service.js';
import { getTripSyncStatus } from '../services/tripSync.service.js';
import { formatVehicleName, formatVehiclePlate } from '../utils/vehicleMapper.js';

const IST = 'Asia/Kolkata';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 7 * DAY_MS;

const todayInIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date());
const startOfIstDay = (date) => new Date(`${date}T00:00:00.000+05:30`);
const endOfIstDay = (date) => new Date(`${date}T23:59:59.999+05:30`);
const addIstDays = (date, days) => new Date(`${date}T12:00:00.000Z`).getTime() + days * DAY_MS;
const formatIstDate = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(date);

const parseBound = (value, fallback, isEnd = false) => {
  if (!value) return fallback;
  const text = String(value).trim();
  let date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    date = isEnd ? endOfIstDay(text) : startOfIstDay(text);
    if (Number.isNaN(date.getTime()) || formatIstDate(date) !== text) {
      throw new ApiError(400, `Invalid date value: ${text}`);
    }
  } else {
    date = new Date(text);
  }
  if (Number.isNaN(date.getTime())) throw new ApiError(400, `Invalid date value: ${text}`);
  return date;
};

const depotAllowed = (vehicle, user) => {
  if (user.role === 'super_admin' || !Array.isArray(user.depotIds) || user.depotIds.includes('*')) return true;
  if (user.depotIds.length === 0) return false;
  const allowed = new Set(user.depotIds.map((id) => String(id).toLowerCase().trim()));
  const hub = String(vehicle.hub_id || vehicle.hub || vehicle.hubId || vehicle.customerHubName || vehicle.hubName || vehicle.location || '').toLowerCase().trim();
  return allowed.has(hub);
};

const normalizeTrip = (trip, vehicle, index) => {
  const distanceKm = Number.isFinite(Number(trip.distanceKm)) ? Number(trip.distanceKm) : 0;
  const energyKwh = trip.batteryUsedKwh == null ? null : Number.parseFloat(trip.batteryUsedKwh);
  const durationMin = Number.isFinite(Number(trip.durationMin)) ? Number(trip.durationMin) : 0;
  return {
    id: trip.id,
    tripNumber: trip.tripNumber || `Trip #${index + 1}`,
    vehicleId: vehicle.id,
    vehicleName: vehicle.name || 'Vehicle',
    plate: vehicle.plate || '—',
    model: vehicle.model || '—',
    driver: vehicle.driver || 'Unassigned',
    date: trip.date,
    time: trip.time,
    startedAt: trip.startedAt,
    endedAt: trip.endedAt,
    from: trip.from,
    to: trip.to,
    distance: `${distanceKm.toFixed(1)} km`,
    distanceKm,
    duration: trip.duration,
    durationMin,
    avgSpeed: trip.avgSpeed,
    startBattery: trip.startBattery,
    endBattery: trip.endBattery,
    batteryUsed: trip.batteryUsed,
    batteryUsedKwh: energyKwh === null || Number.isNaN(energyKwh) ? null : `${energyKwh.toFixed(2)} kWh`,
    energyKwh: energyKwh === null || Number.isNaN(energyKwh) ? null : energyKwh,
    efficiency: distanceKm > 0 && energyKwh !== null && !Number.isNaN(energyKwh)
      ? `${(energyKwh / distanceKm).toFixed(2)} kWh/km`
      : null,
    idleTime: null,
    idleDurationMin: null,
    status: 'Completed',
  };
};

export const getTripReport = async (req, res) => {
  const today = todayInIst();
  const fromDefault = startOfIstDay(formatIstDate(new Date(addIstDays(today, -6))));
  const to = parseBound(req.query.to, new Date(), true);
  const from = parseBound(req.query.from, fromDefault);

  if (from > to) throw new ApiError(400, 'from must be earlier than or equal to to');
  if (to - from > MAX_RANGE_MS) throw new ApiError(400, 'Date range cannot exceed seven days');

  const [{ vehicles: roster }, metadata] = await Promise.all([
    bf.getFleetVehicles(),
    VehicleMetadata.find({}).lean(),
  ]);

  const metadataByVehicle = new Map();
  const metadataByDevice = new Map();
  const metadataByPlate = new Map();
  for (const meta of metadata) {
    if (meta.vehicleId) metadataByVehicle.set(String(meta.vehicleId), meta);
    if (meta.deviceId) metadataByDevice.set(String(meta.deviceId).toUpperCase(), meta);
    if (meta.plate) metadataByPlate.set(String(meta.plate).toUpperCase(), meta);
  }

  const vehicles = roster.map((raw) => {
    const id = raw.vehicle_id || raw.id;
    const meta = metadataByVehicle.get(String(id))
      || metadataByDevice.get(String(raw.imei || '').toUpperCase())
      || metadataByPlate.get(String(raw.registration || '').toUpperCase())
      || {};
    const archived = meta.archived === true;
    const hub = raw.hub_id || raw.hub || meta.hubId || meta.customerHubName || meta.hubName || meta.location || '';
    const rawPlate = raw.registration || meta.plate || '—';
    const model = raw.model || meta.model || null;
    return {
      id: String(id || ''),
      meta,
      archived,
      hubId: hub,
      name: formatVehicleName({ name: meta.name, label: raw.label, plate: rawPlate }),
      plate: formatVehiclePlate({ model, plate: rawPlate }),
      model: model || '—',
      driver: meta.driver || 'Unassigned',
      customerHubName: raw.hub || meta.customerHubName || meta.hubName || meta.location || null,
    };
  }).filter((vehicle) => !vehicle.archived && vehicle.id && depotAllowed(vehicle, req.user));

  const requestedVehicleId = req.query.vehicleId ? String(req.query.vehicleId).trim() : null;
  const selectedVehicles = requestedVehicleId
    ? vehicles.filter((vehicle) => vehicle.id === requestedVehicleId)
    : vehicles;
  if (requestedVehicleId && selectedVehicles.length === 0) {
    throw new ApiError(404, 'Vehicle not found in the caller\'s authorized fleet');
  }

  const vehicleById = new Map(selectedVehicles.map((vehicle) => [vehicle.id, vehicle]));
  const [storedTrips, syncStatus] = await Promise.all([
    Trip.find({ vehicleId: { $in: selectedVehicles.map((vehicle) => vehicle.id) }, startedAt: { $gte: from, $lte: to } })
      .sort({ startedAt: -1 }).lean(),
    getTripSyncStatus(selectedVehicles.map((vehicle) => vehicle.id)),
  ]);
  const trips = storedTrips.map((trip, index) => normalizeTrip({ ...trip, id: trip.tripId }, vehicleById.get(trip.vehicleId), index));
  const failedVehicles = syncStatus.filter((status) => status.lastError).map((status) => ({ vehicleId: status.vehicleId }));
  const incompleteBackfillVehicles = syncStatus.filter((status) => !status.backfillComplete).map((status) => status.vehicleId);
  trips.sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0));
  const distanceValues = trips.filter((trip) => Number.isFinite(trip.distanceKm));
  const energyValues = trips.filter((trip) => Number.isFinite(trip.energyKwh));
  const totalDistanceKm = distanceValues.reduce((sum, trip) => sum + trip.distanceKm, 0);
  const totalEnergyKwh = energyValues.reduce((sum, trip) => sum + trip.energyKwh, 0);
  const completeEfficiencyTrips = trips.filter((trip) => Number.isFinite(trip.distanceKm) && trip.distanceKm > 0 && Number.isFinite(trip.energyKwh));
  const efficiencyDistanceKm = completeEfficiencyTrips.reduce((sum, trip) => sum + trip.distanceKm, 0);
  const efficiencyEnergyKwh = completeEfficiencyTrips.reduce((sum, trip) => sum + trip.energyKwh, 0);

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    period: { from: from.toISOString(), to: to.toISOString(), timezone: IST },
    count: trips.length,
    dataQuality: {
      vehiclesRequested: selectedVehicles.length,
      vehiclesWithDataUnavailable: failedVehicles.length,
      vehiclesWithBackfillIncomplete: incompleteBackfillVehicles.length,
      tripsWithDistance: distanceValues.length,
      tripsWithEnergy: energyValues.length,
      idleTimeAvailable: false,
    },
    summary: {
      totalDistanceKm: Number(totalDistanceKm.toFixed(2)),
      totalEnergyKwh: Number(totalEnergyKwh.toFixed(2)),
      averageEfficiencyKwhPerKm: efficiencyDistanceKm > 0
        ? Number((efficiencyEnergyKwh / efficiencyDistanceKm).toFixed(3))
        : null,
    },
    failedVehicles,
    backfill: { complete: incompleteBackfillVehicles.length === 0, incompleteVehicleIds: incompleteBackfillVehicles },
    data: trips,
  });
};
