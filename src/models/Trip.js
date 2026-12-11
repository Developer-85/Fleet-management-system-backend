import mongoose from 'mongoose';

const tripSchema = new mongoose.Schema({
  vehicleId: { type: String, required: true, trim: true },
  tripId: { type: String, required: true, trim: true },
  tripNumber: { type: String, trim: true },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date },
  date: { type: String },
  time: { type: String },
  distance: { type: String },
  from: { type: String, default: 'Location unavailable' },
  to: { type: String, default: 'Location unavailable' },
  originName: { type: String, default: 'Location unavailable' },
  destinationName: { type: String, default: 'Location unavailable' },
  fromNeedsGeocode: { type: Boolean, default: false, index: true },
  toNeedsGeocode: { type: Boolean, default: false, index: true },
  geocodeAttemptedAt: Date,
  startLat: Number,
  startLon: Number,
  endLat: Number,
  endLon: Number,
  distanceKm: Number,
  durationMin: Number,
  duration: String,
  avgSpeed: String,
  startBattery: Number,
  endBattery: Number,
  batteryUsed: String,
  batteryUsedKwh: String,
  energyKwh: Number,
  efficiency: String,
  driver: { type: String, default: 'Unassigned' },
  status: { type: String, default: 'Completed' },
  ingestedAt: { type: Date, default: Date.now, expires: 365 * 24 * 60 * 60 },
}, { timestamps: true });

tripSchema.index({ vehicleId: 1, tripId: 1 }, { unique: true });
tripSchema.index({ startedAt: -1 });

export default mongoose.model('Trip', tripSchema);
