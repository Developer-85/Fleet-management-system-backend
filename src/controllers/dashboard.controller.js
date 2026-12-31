import Alert from '../models/Alert.js';
import VehicleMetadata from '../models/Vehicle.js';
import Trip from '../models/Trip.js';
import { getTripSyncStatus } from '../services/tripSync.service.js';
import ApiError from '../utils/ApiError.js';
import * as bf from '../services/batteryFlow.service.js';
import { isVehicleCharging } from '../services/alert.service.js';
import { mergeVehicleRecord } from '../utils/vehicleMapper.js';
import { calculateEsgImpact, esgFactors } from '../config/esg.config.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 7 * DAY_MS;
const SUMMARY_CACHE_TTL_MS = 60 * 1000;
const IST = 'Asia/Kolkata';

const summaryCache = new Map();
const inFlightSummaries = new Map();

const userDepotScopeKey = (user) => {
  if (!user || user.role === 'super_admin' || !Array.isArray(user.depotIds) || user.depotIds.includes('*')) {
    return '*';
  }
  return user.depotIds.map((id) => String(id).toLowerCase().trim()).sort().join(',');
};

const todayInIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date());
const startOfIstDay = (date) => new Date(`${date}T00:00:00.000+05:30`);
const endOfIstDay = (date) => new Date(`${date}T23:59:59.999+05:30`);

const parseBound = (value, fallback, isEnd = false) => {
  if (!value) return fallback;
  const text = String(value).trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? (isEnd ? endOfIstDay(text) : startOfIstDay(text))
    : new Date(text);
  if (Number.isNaN(date.getTime())) throw new ApiError(400, `Invalid date value: ${text}`);
  return date;
};

const depotAllowed = (vehicle, user) => {
  if (!user || user.role === 'super_admin' || !Array.isArray(user.depotIds) || user.depotIds.includes('*')) return true;
  if (user.depotIds.length === 0) return false;
  const allowed = new Set(user.depotIds.map((id) => String(id).toLowerCase().trim()));
  const hub = String(vehicle.hubId || vehicle.customerHubName || vehicle.hubName || vehicle.location || '').toLowerCase().trim();
  return allowed.has(hub);
};

const numeric = (value) => value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;
const hourInIst = (timestamp) => new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp));

const buildAlertScope = async (user) => {
  const archived = await VehicleMetadata.find({ archived: true }).select('vehicleId deviceId').lean();
  const filter = { dismissed: { $ne: true } };
  const archivedIds = archived.map((v) => v.vehicleId).filter(Boolean);
  const archivedDevices = archived.map((v) => v.deviceId).filter(Boolean);
  if (archivedIds.length || archivedDevices.length) {
    filter.$nor = [
      ...(archivedIds.length ? [{ vehicleId: { $in: archivedIds } }] : []),
      ...(archivedDevices.length ? [{ deviceId: { $in: archivedDevices } }] : []),
    ];
  }
  if (user.role !== 'super_admin' && Array.isArray(user.depotIds) && !user.depotIds.includes('*')) {
    if (!user.depotIds.length) return null;
    filter.$or = [
      { hubKey: { $in: user.depotIds.map((id) => String(id).toLowerCase().trim()) } },
      { hubId: { $in: user.depotIds.map(String) } },
    ];
  }
  return filter;
};

const classifyLiveVehicle = ({ record, liveRecord }) => {
  const state = String(liveRecord?.state || record?.status || '').toLowerCase();
  const speed = numeric(liveRecord?.position?.speed_kmph ?? liveRecord?.speed_kmph ?? liveRecord?.speed) || 0;
  const vehicleId = record?.id || liveRecord?.vehicle_id || liveRecord?.id;
  if (['offline', 'disconnected', 'standby', 'no_data'].some((part) => state.includes(part))) return 'offline';
  const explicitCharging = liveRecord?.charging === true || liveRecord?.is_charging === true || state.includes('charg');
  const isMoving = speed > 0 || ['online', 'moving', 'driving', 'in_transit'].some((part) => state.includes(part));
  if (explicitCharging || (!isMoving && isVehicleCharging(vehicleId))) return 'charging';
  if (isMoving) return 'moving';
  return 'idle';
};

const toStatusVehicleSummary = ({ record, liveRecord }) => ({
  id: record.id,
  name: record.name,
  plate: record.plate,
  soc: numeric(liveRecord?.soc_pct) ?? record.battery ?? null,
  location: record.location || null,
  hubName: record.customerHubName || null,
  lastSeen: record.lastSeen || null,
  observedAt: record.observedAt || null,
});

const statusSplitFor = (vehicles) => {
  const split = { moving: 0, charging: 0, idle: 0, offline: 0 };
  const vehiclesByStatus = { moving: [], charging: [], idle: [], offline: [] };
  for (const vehicle of vehicles) {
    const bucket = classifyLiveVehicle(vehicle);
    split[bucket]++;
    vehiclesByStatus[bucket].push(toStatusVehicleSummary(vehicle));
  }
  return { ...split, total: vehicles.length, vehiclesByStatus };
};

export const getDashboardLiveStatus = async (req, res) => {
  const [{ vehicles: roster, fetchedAt }, liveResult, metadata] = await Promise.all([
    bf.getFleetVehicles(false),
    bf.getFleetLive(),
    VehicleMetadata.find({}).lean(),
  ]);
  const live = Array.isArray(liveResult?.vehicles) ? liveResult.vehicles : [];
  const liveById = new Map(live.map((vehicle) => [String(vehicle.vehicle_id || vehicle.id), vehicle]));
  const metaById = new Map(metadata.filter((meta) => meta.vehicleId).map((meta) => [String(meta.vehicleId), meta]));
  const metaByDevice = new Map(metadata.filter((meta) => meta.deviceId).map((meta) => [String(meta.deviceId).toUpperCase(), meta]));
  const scopedVehicles = roster.map((vehicle) => {
    const id = String(vehicle.vehicle_id || vehicle.id);
    const meta = metaById.get(id) || metaByDevice.get(String(vehicle.imei || '').toUpperCase()) || {};
    const liveRecord = liveById.get(id) || {};
    const record = mergeVehicleRecord({ bfVehicle: vehicle, bfLive: liveRecord, meta });
    return { record, liveRecord, archived: meta.archived };
  }).filter(({ record, archived }) => !archived && depotAllowed(record, req.user));

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    dataFreshness: {
      fleetFetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null,
      liveServerTime: liveResult?.server_time || null,
      liveCached: Boolean(liveResult?.cached),
    },
    data: { liveVehicleStatusSplit: statusSplitFor(scopedVehicles) },
  });
};

export const getDashboardHourlyTrips = async (req, res) => {
  const period = String(req.query.period || '7d').toLowerCase();
  if (!['7d', '30d'].includes(period)) {
    throw new ApiError(400, 'Invalid period. Use 7d or 30d.');
  }
  const hubParam = req.query.hub ? String(req.query.hub).trim() : 'all';
  const hubFilter = hubParam && hubParam.toLowerCase() !== 'all' ? hubParam : 'all';

  const days = period === '30d' ? 30 : 7;
  const today = todayInIst();
  const todayUtc = new Date(`${today}T00:00:00.000Z`);
  const firstDay = new Date(todayUtc);
  firstDay.setUTCDate(firstDay.getUTCDate() - (days - 1));
  const fromDate = firstDay.toISOString().slice(0, 10);
  const from = startOfIstDay(fromDate);
  const to = new Date();

  const [{ vehicles: roster }, metadata] = await Promise.all([
    bf.getFleetVehicles(false),
    VehicleMetadata.find({}).lean(),
  ]);
  const metaById = new Map(metadata.filter((meta) => meta.vehicleId).map((meta) => [String(meta.vehicleId), meta]));
  const metaByDevice = new Map(metadata.filter((meta) => meta.deviceId).map((meta) => [String(meta.deviceId).toUpperCase(), meta]));
  const authorizedVehicles = roster.map((vehicle) => {
    const id = String(vehicle.vehicle_id || vehicle.id);
    const meta = metaById.get(id) || metaByDevice.get(String(vehicle.imei || '').toUpperCase()) || {};
    return { id, record: mergeVehicleRecord({ bfVehicle: vehicle, meta }), archived: meta.archived };
  }).filter(({ record, archived }) => !archived && depotAllowed(record, req.user));

  const hubMap = new Map();
  for (const { record } of authorizedVehicles) {
    const label = String(record.customerHubName || record.hubName || record.location || record.hubId || '').trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (!hubMap.has(key)) hubMap.set(key, label);
  }
  const hubs = Array.from(hubMap.values()).sort((a, b) => a.localeCompare(b));

  const vehicles = hubFilter === 'all'
    ? authorizedVehicles
    : authorizedVehicles.filter(({ record }) => {
        const wanted = hubFilter.toLowerCase();
        return [record.hubId, record.hubName, record.customerHubName, record.location].some((value) => {
          const candidate = String(value || '').toLowerCase().trim();
          return candidate && (candidate === wanted || candidate.includes(wanted) || wanted.includes(candidate));
        });
      });

  const vehicleIds = vehicles.map(({ id }) => String(id));
  const [storedTrips, syncStatus] = vehicleIds.length
    ? await Promise.all([
        Trip.find({ vehicleId: { $in: vehicleIds }, startedAt: { $gte: from, $lte: to } }).select('startedAt distanceKm').lean(),
        getTripSyncStatus(vehicleIds),
      ])
    : [[], []];
  const incompleteBackfills = syncStatus.filter((status) => !status.backfillComplete).length;
  const makeHourlyCounts = () => Array.from({ length: 24 }, (_, hour) => ({ hour: String(hour).padStart(2, '0'), count: 0 }));
  const buckets = [];
  if (period === '7d') {
    for (let day = 0; day < days; day++) {
      const date = new Date(firstDay);
      date.setUTCDate(firstDay.getUTCDate() + day);
      const dateKey = date.toISOString().slice(0, 10);
      buckets.push({ label: dateKey, from: dateKey, to: dateKey, count: 0, distanceKm: 0, hourly: makeHourlyCounts() });
    }
  } else {
    for (let day = 0; day < days; day += 7) {
      const start = new Date(firstDay);
      start.setUTCDate(firstDay.getUTCDate() + day);
      const end = new Date(start);
      end.setUTCDate(start.getUTCDate() + 6);
      if (end > todayUtc) end.setTime(todayUtc.getTime());
      const endKey = end.toISOString().slice(0, 10);
      buckets.push({ label: `Week ${buckets.length + 1}`, from: start.toISOString().slice(0, 10), to: endKey, count: 0, distanceKm: 0, hourly: makeHourlyCounts() });
    }
  }
  const totalHourly = makeHourlyCounts();
  let totalDistanceKm = 0;
  for (const trip of storedTrips) {
    const tripDate = new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(trip.startedAt);
    const dayOffset = Math.floor((Date.parse(`${tripDate}T00:00:00.000Z`) - firstDay.getTime()) / DAY_MS);
    if (dayOffset < 0 || dayOffset >= days) continue;
    const bucketIndex = period === '7d' ? dayOffset : Math.floor(dayOffset / 7);
    const hour = Number(hourInIst(trip.startedAt));
    const distance = numeric(trip.distanceKm) || 0;
    buckets[bucketIndex].count++;
    buckets[bucketIndex].distanceKm += distance;
    buckets[bucketIndex].hourly[hour].count++;
    totalHourly[hour].count++;
    totalDistanceKm += distance;
  }

  for (const bucket of buckets) {
    bucket.distanceKm = Number(bucket.distanceKm.toFixed(1));
  }

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    data: {
      period,
      hub: hubFilter,
      hubs,
      from: from.toISOString(),
      to: to.toISOString(),
      count: buckets.reduce((sum, bucket) => sum + bucket.count, 0),
      totalDistanceKm: Number(totalDistanceKm.toFixed(1)),
      buckets,
      hourly: totalHourly,
      vehiclesWithTripDataUnavailable: 0,
      vehiclesWithBackfillIncomplete: incompleteBackfills,
    },
  });
};

export const getDashboardSummary = async (req, res) => {
  const today = todayInIst();
  const now = new Date();
  const from = parseBound(req.query.from, startOfIstDay(today));
  const to = parseBound(req.query.to, now, true);
  if (from > to) throw new ApiError(400, '`from` must be earlier than or equal to `to`');
  if (to - from > MAX_RANGE_MS) throw new ApiError(400, 'Dashboard trip range cannot exceed 7 days');

  const cacheKey = `${userDepotScopeKey(req.user)}|${req.query.from || today}|${req.query.to || today}`;
  const cached = summaryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.payload);
  }

  if (inFlightSummaries.has(cacheKey)) {
    return res.json(await inFlightSummaries.get(cacheKey));
  }

  const buildSummaryPayload = async () => {
    const [{ vehicles: roster, fetchedAt }, liveResult, metadata] = await Promise.all([
      bf.getFleetVehicles(false),
      bf.getFleetLive(),
      VehicleMetadata.find({}).lean(),
    ]);
    const live = Array.isArray(liveResult?.vehicles) ? liveResult.vehicles : [];
    const liveById = new Map(live.map((v) => [String(v.vehicle_id || v.id), v]));
    const metaById = new Map(metadata.filter((m) => m.vehicleId).map((m) => [String(m.vehicleId), m]));
    const metaByDevice = new Map(metadata.filter((m) => m.deviceId).map((m) => [String(m.deviceId).toUpperCase(), m]));

    const vehicles = roster.map((vehicle) => {
      const id = String(vehicle.vehicle_id || vehicle.id);
      const device = String(vehicle.imei || '').toUpperCase();
      const meta = metaById.get(id) || metaByDevice.get(device) || {};
      const liveRecord = liveById.get(id) || {};
      return { id, vehicle, meta, liveRecord, record: mergeVehicleRecord({ bfVehicle: vehicle, bfLive: liveRecord, meta }) };
    }).filter(({ meta, record }) => !meta.archived && depotAllowed(record, req.user));

    const fleet = { total: vehicles.length, online: 0, idle: 0, alert: 0, offline: 0 };
    const batteryBuckets = { '0-15': 0, '16-30': 0, '31-50': 0, '51-75': 0, '76-100': 0, unknown: 0 };
    let socTotal = 0;
    let socCount = 0;
    let tempTotal = 0;
    let tempCount = 0;
    const liveVehicleStatusSplit = { moving: 0, charging: 0, idle: 0, offline: 0 };
    const vehiclesByStatus = { moving: [], charging: [], idle: [], offline: [] };
    for (const { record, liveRecord } of vehicles) {
      if (Object.hasOwn(fleet, record.status)) fleet[record.status]++;
      const bucket = classifyLiveVehicle({ record, liveRecord });
      liveVehicleStatusSplit[bucket]++;
      vehiclesByStatus[bucket].push(toStatusVehicleSummary({ record, liveRecord }));
      const soc = numeric(liveRecord.soc_pct);
      if (soc === null) batteryBuckets.unknown++;
      else {
        socTotal += soc;
        socCount++;
        if (soc <= 15) batteryBuckets['0-15']++;
        else if (soc <= 30) batteryBuckets['16-30']++;
        else if (soc <= 50) batteryBuckets['31-50']++;
        else if (soc <= 75) batteryBuckets['51-75']++;
        else batteryBuckets['76-100']++;
      }
      const temp = numeric(liveRecord.battery_temp_c ?? liveRecord.temp_c ?? liveRecord.max_cell_temp_c);
      if (temp !== null) { tempTotal += temp; tempCount++; }
    }

    const summaryVehicleIds = vehicles.map(({ id }) => String(id));
    const [storedTrips, syncStatus] = await Promise.all([
      Trip.find({ vehicleId: { $in: summaryVehicleIds }, startedAt: { $gte: from, $lte: to } })
        .select('startedAt distanceKm energyKwh').lean(),
      getTripSyncStatus(summaryVehicleIds),
    ]);
    const incompleteBackfills = syncStatus.filter((status) => !status.backfillComplete).length;
    const hourly = new Map();
    let tripCount = 0;
    let distanceKm = 0;
    let distanceCount = 0;
    let energyKwh = 0;
    let energyCount = 0;
    let efficiencyDistanceKm = 0;
    let efficiencyEnergyKwh = 0;
    for (const trip of storedTrips) {
      tripCount++;
      const hour = hourInIst(trip.startedAt);
      hourly.set(hour, (hourly.get(hour) || 0) + 1);
      const distance = numeric(trip.distanceKm);
      if (distance !== null) { distanceKm += distance; distanceCount++; }
      const energy = numeric(trip.energyKwh);
      if (energy !== null) { energyKwh += energy; energyCount++; }
      if (distance !== null && energy !== null) {
        efficiencyDistanceKm += distance;
        efficiencyEnergyKwh += energy;
      }
    }
    const failedVehicleCount = syncStatus.filter((status) => status.lastError).length;

    const alertFilter = await buildAlertScope(req.user);
    const alerts = alertFilter ? await Promise.all([
      Alert.countDocuments(alertFilter),
      Alert.countDocuments({ ...alertFilter, sev: 'critical' }),
      Alert.countDocuments({ ...alertFilter, read: false }),
    ]) : [0, 0, 0];

    const dailyDistanceKm = distanceCount ? Number(distanceKm.toFixed(2)) : null;
    const dailyEnergyKwh = energyCount ? Number(energyKwh.toFixed(2)) : null;
    const dailyImpact = calculateEsgImpact(dailyDistanceKm, dailyEnergyKwh);

    const payload = {
      success: true,
      generatedAt: new Date().toISOString(),
      dataFreshness: {
        fleetFetchedAt: fetchedAt ? new Date(fetchedAt).toISOString() : null,
        liveServerTime: liveResult?.server_time || null,
        liveCached: Boolean(liveResult?.cached),
      },
      data: {
        fleet,
        liveVehicleStatusSplit: {
          ...liveVehicleStatusSplit,
          total: Object.values(liveVehicleStatusSplit).reduce((sum, count) => sum + count, 0),
          vehiclesByStatus,
        },
        battery: {
          averageSocPct: socCount ? Number((socTotal / socCount).toFixed(1)) : null,
          averageTemperatureC: tempCount ? Number((tempTotal / tempCount).toFixed(1)) : null,
          buckets: batteryBuckets,
        },
        alerts: { open: alerts[0], criticalOpen: alerts[1], unread: alerts[2] },
        dailyOperationsEsg: {
          from: from.toISOString(),
          to: to.toISOString(),
          fleet: { total: fleet.total, online: fleet.online, idle: fleet.idle },
          metrics: {
            distanceKm: dailyDistanceKm,
            energyKwh: dailyEnergyKwh,
            co2AvoidedKg: dailyImpact.co2AvoidedKg === null ? null : Number(dailyImpact.co2AvoidedKg.toFixed(2)),
            dieselSavedLiters: dailyImpact.dieselSavedLiters === null ? null : Number(dailyImpact.dieselSavedLiters.toFixed(2)),
            treesEquivalent: dailyImpact.treesEquivalent === null ? null : Number(dailyImpact.treesEquivalent.toFixed(1)),
            costSavingsInr: dailyImpact.costSavingsInr === null ? null : Number(dailyImpact.costSavingsInr.toFixed(2)),
          },
          dataQuality: {
            trips: tripCount,
            tripsWithDistance: distanceCount,
            tripsWithEnergy: energyCount,
            vehiclesWithTripDataUnavailable: failedVehicleCount,
            vehiclesWithBackfillIncomplete: incompleteBackfills,
          },
          methodology: { isEstimate: true, currency: 'INR', factors: esgFactors },
        },
        trips: {
          from: from.toISOString(), to: to.toISOString(), count: tripCount,
          hourly: [...hourly.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hour, count]) => ({ hour, count })),
          distanceKm: distanceCount ? Number(distanceKm.toFixed(2)) : null,
          energyKwh: energyCount ? Number(energyKwh.toFixed(2)) : null,
          averageEnergyKwhPerKm: efficiencyDistanceKm > 0 ? Number((efficiencyEnergyKwh / efficiencyDistanceKm).toFixed(3)) : null,
          vehiclesWithTripDataUnavailable: failedVehicleCount,
          vehiclesWithBackfillIncomplete: incompleteBackfills,
        },
      },
    };
    summaryCache.set(cacheKey, { payload, expiresAt: Date.now() + SUMMARY_CACHE_TTL_MS });
    return payload;
  };

  const promise = buildSummaryPayload().finally(() => {
    inFlightSummaries.delete(cacheKey);
  });
  inFlightSummaries.set(cacheKey, promise);
  return res.json(await promise);
};
