import mongoose from 'mongoose';
import Settings from '../models/Settings.js';

let cachedSettings = null;

export const formatSettings = (doc) => {
  const s = typeof doc?.toObject === 'function' ? doc.toObject() : doc || {};
  return {
    orgName: s.orgName ?? 'Electrie Fleet',
    region: s.region ?? 'India - West & South',
    defaultCityHub: s.defaultCityHub ?? 'Jungle Safari',
    unitSystem: s.unitSystem ?? 'Metric',
    speedUnit: s.speedUnit ?? 'km/h',
    distanceUnit: s.distanceUnit ?? 'kilometers',
    tempUnit: s.tempUnit ?? 'Celsius',
    mapStyle: s.mapStyle ?? 'Dark Mode',
    timezone: s.timezone ?? 'IST (GMT+5:30)',
    overspeed: s.overspeed ?? (Number(process.env.ALERT_OVERSPEED_KMPH) || 30),
    lowBattery: s.lowBattery ?? (Number(process.env.ALERT_LOW_BATTERY_PCT) || 20),
    highBatteryTemp: s.highBatteryTemp ?? (Number(process.env.ALERT_HIGH_TEMP_C) || 45),
    geofenceEntry: s.geofenceEntry ?? true,
    geofenceExit: s.geofenceExit ?? true,
    channels: {
      push: s.channels?.push ?? true,
      email: s.channels?.email ?? true,
      sms: s.channels?.sms ?? false,
    },
    updatedAt: s.updatedAt || null,
  };
};

export const formatAlertSettings = (settings) => {
  const s = formatSettings(settings);
  return {
    overspeed: s.overspeed,
    lowBattery: s.lowBattery,
    highBatteryTemp: s.highBatteryTemp,
    geofenceEntry: s.geofenceEntry,
    geofenceExit: s.geofenceExit,
    channels: s.channels,
    updatedAt: s.updatedAt,
  };
};

export async function getSettings() {
  if (cachedSettings) return cachedSettings;
  if (mongoose.connection.readyState !== 1) return formatSettings({});

  let doc = await Settings.findOne({ key: 'global' }).lean();
  if (!doc) {
    doc = await Settings.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { key: 'global' } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
  }
  cachedSettings = formatSettings(doc);
  return cachedSettings;
}

export async function updateSettings(updates = {}, userId = null) {
  const doc = await Settings.findOneAndUpdate(
    { key: 'global' },
    {
      $set: {
        ...updates,
        ...(userId ? { updatedBy: userId } : {}),
      },
      $setOnInsert: { key: 'global' },
    },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  ).lean();

  cachedSettings = formatSettings(doc);
  return cachedSettings;
}

export function clearSettingsCache() {
  cachedSettings = null;
}
