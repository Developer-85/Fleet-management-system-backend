import mongoose from 'mongoose';

const parkingSessionSchema = new mongoose.Schema({
  vehicleId: { type: String, required: true, trim: true },
  sessionId: { type: String, required: true, trim: true },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date, default: null },
  durationSec: { type: Number, default: 0 },
  location: { type: String, default: 'Parked Location' },
  depotName: { type: String, default: 'Fleet Hub' },
  needsGeocode: { type: Boolean, default: false, index: true },
  geocodeAttemptedAt: Date,
  lat: { type: Number, default: null },
  lon: { type: Number, default: null },
  startSoc: { type: Number, default: null },
  endSoc: { type: Number, default: null },
  charging: { type: Boolean, default: false },
  isCurrent: { type: Boolean, default: false },
  ingestedAt: { type: Date, default: Date.now, expires: 365 * 24 * 60 * 60 },
}, { timestamps: true });

parkingSessionSchema.index({ vehicleId: 1, sessionId: 1 }, { unique: true });
parkingSessionSchema.index({ vehicleId: 1, startedAt: -1 });
parkingSessionSchema.index({ startedAt: -1 });

export default mongoose.model('ParkingSession', parkingSessionSchema);
