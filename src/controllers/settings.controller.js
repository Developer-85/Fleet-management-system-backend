import ApiError from '../utils/ApiError.js';
import {
  getSettings,
  updateSettings,
  formatAlertSettings,
} from '../services/settings.service.js';

const GENERAL_FIELDS = [
  'orgName',
  'region',
  'defaultCityHub',
  'unitSystem',
  'speedUnit',
  'distanceUnit',
  'tempUnit',
  'mapStyle',
  'timezone',
];

const parseAlertSettingsPayload = (body = {}) => {
  const updates = {};

  if (body.overspeed !== undefined) {
    const val = Number(body.overspeed);
    if (!Number.isFinite(val) || val < 20 || val > 160) {
      throw new ApiError(400, 'overspeed must be a number between 20 and 160');
    }
    updates.overspeed = val;
  }

  if (body.lowBattery !== undefined) {
    const val = Number(body.lowBattery);
    if (!Number.isFinite(val) || val < 5 || val > 40) {
      throw new ApiError(400, 'lowBattery must be a number between 5 and 40');
    }
    updates.lowBattery = val;
  }

  if (body.highBatteryTemp !== undefined) {
    const val = Number(body.highBatteryTemp);
    if (!Number.isFinite(val) || val < 35 || val > 70) {
      throw new ApiError(400, 'highBatteryTemp must be a number between 35 and 70');
    }
    updates.highBatteryTemp = val;
  }

  for (const flag of ['geofenceEntry', 'geofenceExit']) {
    if (body[flag] !== undefined) {
      if (typeof body[flag] !== 'boolean') {
        throw new ApiError(400, `${flag} must be a boolean`);
      }
      updates[flag] = body[flag];
    }
  }

  if (body.channels !== undefined) {
    if (!body.channels || typeof body.channels !== 'object' || Array.isArray(body.channels)) {
      throw new ApiError(400, 'channels must be an object with push, email, sms booleans');
    }
    for (const ch of ['push', 'email', 'sms']) {
      if (body.channels[ch] !== undefined) {
        if (typeof body.channels[ch] !== 'boolean') {
          throw new ApiError(400, `channels.${ch} must be a boolean`);
        }
        updates[`channels.${ch}`] = body.channels[ch];
      }
    }
  }

  return updates;
};

// GET /api/settings
export const getAllSettings = async (_req, res) => {
  const data = await getSettings();
  res.json({ success: true, data });
};

// PATCH /api/settings (super_admin only)
export const patchAllSettings = async (req, res) => {
  const updates = parseAlertSettingsPayload(req.body);

  for (const field of GENERAL_FIELDS) {
    if (req.body[field] !== undefined) {
      updates[field] = req.body[field];
    }
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, 'No valid settings fields provided');
  }

  const data = await updateSettings(updates, req.user?._id);
  res.json({ success: true, data });
};

// GET /api/settings/alerts
export const getAlertSettings = async (_req, res) => {
  const settings = await getSettings();
  res.json({ success: true, data: formatAlertSettings(settings) });
};

// PATCH /api/settings/alerts (super_admin only)
export const patchAlertSettings = async (req, res) => {
  const updates = parseAlertSettingsPayload(req.body);
  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, 'No valid alert settings fields provided');
  }

  const settings = await updateSettings(updates, req.user?._id);
  res.json({
    success: true,
    message: 'Alert policies updated successfully',
    data: formatAlertSettings(settings),
  });
};
