import mongoose from 'mongoose';
import Alert from '../models/Alert.js';
import VehicleMetadata from '../models/Vehicle.js';
import ApiError from '../utils/ApiError.js';
import { initSseStream } from '../utils/sse.js';
import { formatAlert, subscribeAlerts, canUserAccessAlert } from '../services/alert.service.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const buildUserAlertFilter = async (user) => {
  const archivedDocs = await VehicleMetadata.find({ archived: true }).select('vehicleId deviceId').lean();
  const archivedIds = archivedDocs.map((d) => d.vehicleId).filter(Boolean);
  const archivedImeis = archivedDocs.map((d) => d.deviceId).filter(Boolean);

  const filter = {};
  if (archivedIds.length > 0 || archivedImeis.length > 0) {
    filter.$nor = [
      ...(archivedIds.length > 0 ? [{ vehicleId: { $in: archivedIds } }] : []),
      ...(archivedImeis.length > 0 ? [{ deviceId: { $in: archivedImeis } }] : []),
    ];
  }

  if (user.role !== 'super_admin' && Array.isArray(user.depotIds) && !user.depotIds.includes('*')) {
    if (user.depotIds.length === 0) {
      return { empty: true };
    }
    const allowedRaw = user.depotIds.map((d) => String(d).trim()).filter(Boolean);
    const allowedLower = allowedRaw.map((d) => d.toLowerCase());
    filter.$or = [
      { hubKey: { $in: allowedLower } },
      { hubId: { $in: allowedRaw } },
    ];
  }

  return { empty: false, filter };
};

const istDayStartUtc = (dateStr) => new Date(`${dateStr}T00:00:00.000+05:30`);
const istDayEndUtc = (dateStr) => new Date(`${dateStr}T23:59:59.999+05:30`);

// GET /api/alerts?sev=all&period=today&from=&to=&search=&actionable=&includeDismissed=&vehicleId=&limit=
export const listAlerts = async (req, res) => {
  const { empty, filter } = await buildUserAlertFilter(req.user);
  if (empty) {
    return res.json({ success: true, count: 0, unreadCount: 0, data: [] });
  }

  const {
    sev,
    period = 'all',
    from,
    to,
    search,
    actionable,
    includeDismissed = 'false',
    vehicleId,
    limit = '100',
  } = req.query;

  if (includeDismissed !== 'true') {
    filter.dismissed = { $ne: true };
  }
  if (sev && sev !== 'all') {
    filter.sev = String(sev).toLowerCase();
  }
  if (actionable === 'true') {
    filter.actionable = true;
  } else if (actionable === 'false') {
    filter.actionable = false;
  }
  if (vehicleId) {
    const key = String(vehicleId).trim();
    filter.$and = [...(filter.$and || []), { $or: [{ vehicleId: key }, { deviceId: key }, { plate: key.toUpperCase() }] }];
  }

  const now = Date.now();
  if (period === 'today') {
    const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(now));
    filter.occurredAt = { $gte: istDayStartUtc(todayIst), $lte: istDayEndUtc(todayIst) };
  } else if (period === '7days') {
    filter.occurredAt = { $gte: new Date(now - 7 * 24 * 60 * 60 * 1000) };
  } else if (period === '30days') {
    filter.occurredAt = { $gte: new Date(now - 30 * 24 * 60 * 60 * 1000) };
  } else if (period === 'custom' && (from || to)) {
    const range = {};
    if (from) range.$gte = istDayStartUtc(String(from).slice(0, 10));
    if (to) range.$lte = istDayEndUtc(String(to).slice(0, 10));
    if (range.$gte && range.$lte) {
      const diffDays = (range.$lte - range.$gte) / (24 * 60 * 60 * 1000);
      if (diffDays > 31) {
        throw new ApiError(400, 'Custom date range cannot exceed 30 days');
      }
    }
    filter.occurredAt = range;
  }

  if (search && String(search).trim()) {
    const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    filter.$and = [
      ...(filter.$and || []),
      { $or: [{ vehicle: regex }, { plate: regex }, { msg: regex }, { type: regex }] },
    ];
  }

  const maxLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const [docs, unreadCount] = await Promise.all([
    Alert.find(filter).sort({ occurredAt: -1 }).limit(maxLimit).lean(),
    Alert.countDocuments({ ...filter, read: false }),
  ]);

  return res.json({
    success: true,
    count: docs.length,
    unreadCount,
    data: docs.map(formatAlert),
  });
};

// GET /api/alerts/stream (SSE live alert notifications)
export const streamAlerts = async (req, res) => {
  const { empty, filter } = await buildUserAlertFilter(req.user);
  const initialDocs = empty
    ? []
    : await Alert.find({ ...filter, dismissed: { $ne: true } })
        .sort({ occurredAt: -1 })
        .limit(20)
        .lean();

  let unsubscribe = null;
  const { sendEvent } = initSseStream(req, res, () => unsubscribe);

  sendEvent('snapshot', {
    count: initialDocs.length,
    data: initialDocs.map(formatAlert),
  });

  unsubscribe = subscribeAlerts(({ alert, hubKey, hubId }) => {
    if (!canUserAccessAlert({ hubKey, hubId }, req.user)) return;
    sendEvent('new_alert', { data: alert });
  });
};

// PATCH /api/alerts/read-all
export const markAllAlertsRead = async (req, res) => {
  const { empty, filter } = await buildUserAlertFilter(req.user);
  if (empty) {
    return res.json({ success: true, modifiedCount: 0 });
  }
  const result = await Alert.updateMany(
    { ...filter, dismissed: { $ne: true }, read: false },
    { $set: { read: true } }
  );
  return res.json({ success: true, modifiedCount: result.modifiedCount });
};

// PATCH /api/alerts/:id/read
export const markAlertRead = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new ApiError(400, 'Invalid alert ID');
  }
  const doc = await Alert.findById(req.params.id);
  if (!doc) {
    throw new ApiError(404, 'Alert not found');
  }
  if (!canUserAccessAlert(doc, req.user)) {
    throw new ApiError(403, 'You do not have access to this alert');
  }
  doc.read = true;
  await doc.save();
  res.json({ success: true, data: formatAlert(doc) });
};

// PATCH /api/alerts/:id/dismiss (alerts:dismiss)
export const dismissAlert = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new ApiError(400, 'Invalid alert ID');
  }
  const doc = await Alert.findById(req.params.id);
  if (!doc) {
    throw new ApiError(404, 'Alert not found');
  }
  if (!canUserAccessAlert(doc, req.user)) {
    throw new ApiError(403, 'You do not have access to this alert');
  }
  doc.dismissed = true;
  doc.read = true;
  doc.dismissedBy = req.user._id;
  doc.dismissedAt = new Date();
  await doc.save();
  res.json({ success: true, data: formatAlert(doc) });
};
