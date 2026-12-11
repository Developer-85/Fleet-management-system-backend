import mongoose from 'mongoose';

const geofenceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ['Depot', 'Service', 'Route', 'Restricted'],
      default: 'Depot',
    },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lon: { type: Number, required: true, min: -180, max: 180 },
    radius: { type: Number, default: 2.0, min: 0.1 }, // km
    status: {
      type: String,
      enum: ['Active', 'Paused'],
      default: 'Active',
    },
    alerts: {
      type: String,
      enum: ['Entry + exit', 'Entry only', 'Exit only'],
      default: 'Entry + exit',
    },

    // Hub linking (for BatteryFlow auto-created depot geofences & admin depot scoping)
    hubKey: { type: String, trim: true, lowercase: true, unique: true, sparse: true },
    hubId: { type: String, trim: true, index: true },
    hubName: { type: String, trim: true },
    city: { type: String, trim: true },
    clientName: { type: String, trim: true },
    supervisorName: { type: String, trim: true },
    supervisorPhone: { type: String, trim: true },
    supervisorEmail: { type: String, trim: true },
    autoCreated: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const Geofence = mongoose.model('Geofence', geofenceSchema);
export default Geofence;
