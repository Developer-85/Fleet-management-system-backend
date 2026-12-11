import mongoose from 'mongoose';

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true, trim: true },

    // General & Localization
    orgName: { type: String, trim: true, default: 'Electrie Fleet' },
    region: { type: String, trim: true, default: 'India - West & South' },
    defaultCityHub: { type: String, trim: true, default: 'Jungle Safari' },
    unitSystem: { type: String, enum: ['Metric', 'Imperial'], default: 'Metric' },
    speedUnit: { type: String, enum: ['km/h', 'mph'], default: 'km/h' },
    distanceUnit: { type: String, enum: ['kilometers', 'miles'], default: 'kilometers' },
    tempUnit: { type: String, enum: ['Celsius', 'Fahrenheit'], default: 'Celsius' },
    mapStyle: { type: String, trim: true, default: 'Dark Mode' },
    timezone: { type: String, trim: true, default: 'IST (GMT+5:30)' },

    // Alert Policies & Thresholds
    overspeed: {
      type: Number,
      default: Number(process.env.ALERT_OVERSPEED_KMPH) || 30,
      min: 20,
      max: 160,
    },
    lowBattery: {
      type: Number,
      default: Number(process.env.ALERT_LOW_BATTERY_PCT) || 20,
      min: 5,
      max: 40,
    },
    highBatteryTemp: {
      type: Number,
      default: Number(process.env.ALERT_HIGH_TEMP_C) || 45,
      min: 35,
      max: 70,
    },
    geofenceEntry: { type: Boolean, default: true },
    geofenceExit: { type: Boolean, default: true },
    channels: {
      push: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
      sms: { type: Boolean, default: false },
    },

    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

const Settings = mongoose.model('Settings', settingsSchema);
export default Settings;
