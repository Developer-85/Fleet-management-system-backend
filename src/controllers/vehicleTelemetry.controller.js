import VehicleMetadata from '../models/Vehicle.js';
import DailyOdometer from '../models/DailyOdometer.js';
import { istDateKey } from '../services/odometerSync.service.js';
import ApiError from '../utils/ApiError.js';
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

const shiftDateKey = (dateKey, deltaDays) => {
  const d = new Date(`${dateKey}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
};

const getMonthBounds = (monthKey) => {
  const [year, month] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const start = `${monthKey}-01`;
  const end = `${monthKey}-${String(daysInMonth).padStart(2, '0')}`;
  return { year, month, daysInMonth, start, end };
};

const previousMonthKey = (monthKey) => {
  const [year, month] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 2, 1));
  return d.toISOString().slice(0, 7);
};

const buildDailySeries = (dates, snapshotByDate, todayKey, liveOdometerKm) => {
  const days = dates.map((date) => {
    const snap = snapshotByDate.get(date);
    const isToday = date === todayKey;
    const isFreshStart = Boolean(snap && snap.midnightOdometerKm !== null && snap.isFresh !== false);
    return {
      date,
      dayOfMonth: Number(date.slice(8, 10)),
      label: date.slice(5),
      startOdometerKm: isFreshStart ? snap.midnightOdometerKm : null,
      endOdometerKm: null,
      distanceKm: 0,
      isToday,
      hasSnapshot: isFreshStart,
      isEstimated: false,
      offlineGapDays: 0,
      offlineGapTotalKm: 0,
    };
  });

  // Walk days up to today and distribute any multi-day offline odometer jumps evenly
  let anchorIdx = null;
  let anchorOdo = null;

  for (let i = 0; i < days.length; i += 1) {
    const day = days[i];
    if (day.date > todayKey) break;

    if (anchorIdx === null && day.startOdometerKm !== null) {
      anchorIdx = i;
      anchorOdo = day.startOdometerKm;
    }

    if (anchorIdx === null) continue;

    const snap = snapshotByDate.get(day.date);
    const nextSnap = snapshotByDate.get(shiftDateKey(day.date, 1));

    let freshEndOdo = null;
    if (day.isToday) {
      if (liveOdometerKm !== null) freshEndOdo = liveOdometerKm;
      else if (snap?.isFresh !== false && snap?.latestOdometerKm != null) freshEndOdo = snap.latestOdometerKm;
    } else if (nextSnap && nextSnap.midnightOdometerKm !== null && nextSnap.isFresh !== false) {
      freshEndOdo = nextSnap.midnightOdometerKm;
    } else if (snap && snap.latestOdometerKm !== null && snap.isFresh !== false && !nextSnap) {
      freshEndOdo = snap.latestOdometerKm;
    }

    if (freshEndOdo !== null) {
      const gapTotalKm = Number(Math.max(0, freshEndOdo - anchorOdo).toFixed(1));
      const spanDays = i - anchorIdx + 1;
      if (spanDays === 1) {
        days[i].startOdometerKm = anchorOdo;
        days[i].endOdometerKm = freshEndOdo;
        days[i].distanceKm = gapTotalKm;
      } else {
        const basePerDay = Number((gapTotalKm / spanDays).toFixed(1));
        let distributed = 0;
        for (let j = anchorIdx; j <= i; j += 1) {
          const isLastInSpan = j === i;
          const km = isLastInSpan
            ? Number(Math.max(0, gapTotalKm - distributed).toFixed(1))
            : basePerDay;
          distributed = Number((distributed + km).toFixed(1));
          days[j].distanceKm = km;
          days[j].isEstimated = true;
          days[j].offlineGapDays = spanDays;
          days[j].offlineGapTotalKm = gapTotalKm;
        }
        days[anchorIdx].startOdometerKm = anchorOdo;
        days[i].endOdometerKm = freshEndOdo;
      }
      anchorIdx = i + 1;
      anchorOdo = freshEndOdo;
    }
  }

  return days;
};

// GET /api/vehicles/:vehicle/daily-distance?month=YYYY-MM&period=30d
export const getVehicleDailyDistance = async (req, res) => {
  const { canonicalId } = await resolveVehicleContext(req.params.vehicle, req.user);
  const todayKey = istDateKey();
  const currentMonth = todayKey.slice(0, 7);
  const periodParam = String(req.query.period || '').toLowerCase();
  const isRolling30d = periodParam === '30d';
  const monthParam = req.query.month ? String(req.query.month).trim() : currentMonth;

  if (!isRolling30d && !/^\d{4}-\d{2}$/.test(monthParam)) {
    throw new ApiError(400, 'Invalid month format. Use YYYY-MM.');
  }

  let selectedDates = [];
  if (isRolling30d) {
    for (let i = 29; i >= 0; i -= 1) {
      selectedDates.push(shiftDateKey(todayKey, -i));
    }
  } else {
    const { daysInMonth } = getMonthBounds(monthParam);
    for (let day = 1; day <= daysInMonth; day += 1) {
      selectedDates.push(`${monthParam}-${String(day).padStart(2, '0')}`);
    }
  }

  const isCurrentMonth = !isRolling30d && monthParam === currentMonth;
  const prevMonth = previousMonthKey(currentMonth);
  const prevBounds = getMonthBounds(prevMonth);

  const queryStart = isCurrentMonth && prevBounds.start < selectedDates[0]
    ? prevBounds.start
    : selectedDates[0];
  const queryEnd = shiftDateKey(selectedDates[selectedDates.length - 1], 1);

  const [snapshots, allVehicleMonths, liveRecord] = await Promise.all([
    DailyOdometer.find({
      vehicleId: canonicalId,
      date: { $gte: queryStart, $lte: queryEnd },
    }).lean(),
    DailyOdometer.find({ vehicleId: canonicalId }).select('date').lean(),
    bf.getVehicleLive(canonicalId).catch(() => null),
  ]);

  const liveOdometerKm = liveRecord?.odometer_km !== null && liveRecord?.odometer_km !== undefined && Number.isFinite(Number(liveRecord.odometer_km))
    ? Number(liveRecord.odometer_km)
    : null;

  const snapshotByDate = new Map(snapshots.map((item) => [item.date, item]));
  const days = buildDailySeries(selectedDates, snapshotByDate, todayKey, liveOdometerKm);
  const totalDistanceKm = Number(days.reduce((sum, d) => sum + d.distanceKm, 0).toFixed(1));
  const activeDays = days.filter((d) => d.date <= todayKey && d.hasSnapshot).length;
  const averageDailyKm = activeDays > 0 ? Number((totalDistanceKm / activeDays).toFixed(1)) : 0;

  // Build available months: last 6 months + any older months in DB
  const monthSet = new Set();
  for (let i = 0; i < 6; i += 1) {
    const [y, m] = currentMonth.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    monthSet.add(d.toISOString().slice(0, 7));
  }
  for (const row of allVehicleMonths) {
    if (row?.date && row.date.length >= 7) monthSet.add(row.date.slice(0, 7));
  }
  const availableMonths = Array.from(monthSet).sort((a, b) => b.localeCompare(a));

  let comparison = null;
  if (isCurrentMonth) {
    const prevDates = [];
    for (let day = 1; day <= prevBounds.daysInMonth; day += 1) {
      prevDates.push(`${prevMonth}-${String(day).padStart(2, '0')}`);
    }
    const prevDays = buildDailySeries(prevDates, snapshotByDate, todayKey, liveOdometerKm);
    const previousMonthTotalKm = Number(prevDays.reduce((sum, d) => sum + d.distanceKm, 0).toFixed(1));
    const currentDayOfMonth = Number(todayKey.slice(8, 10));
    const previousPaceKm = Number(
      prevDays
        .filter((d) => d.dayOfMonth <= currentDayOfMonth)
        .reduce((sum, d) => sum + d.distanceKm, 0)
        .toFixed(1)
    );
    const baselineKm = previousPaceKm;
    const deltaKm = Number((totalDistanceKm - baselineKm).toFixed(1));
    const deltaPct = baselineKm > 0 ? Number(((deltaKm / baselineKm) * 100).toFixed(1)) : null;
    const trend = deltaKm > 0 ? 'increase' : deltaKm < 0 ? 'decrease' : 'flat';
    comparison = {
      previousMonth: prevMonth,
      previousMonthTotalKm,
      previousPaceKm,
      comparedUpToDay: currentDayOfMonth,
      deltaKm,
      deltaPct,
      trend,
    };
  }

  res.json({
    success: true,
    data: {
      vehicleId: canonicalId,
      period: isRolling30d ? '30d' : 'month',
      month: isRolling30d ? null : monthParam,
      isCurrentMonth,
      availableMonths,
      targetKm: 3000,
      totalDistanceKm,
      averageDailyKm,
      currentOdometerKm: liveOdometerKm,
      days,
      comparison,
    },
  });
};
