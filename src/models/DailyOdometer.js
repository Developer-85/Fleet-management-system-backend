import mongoose from 'mongoose';

const dailyOdometerSchema = new mongoose.Schema({
  vehicleId: { type: String, required: true, trim: true },
  date: { type: String, required: true, trim: true },
  midnightOdometerKm: { type: Number, default: null },
  latestOdometerKm: { type: Number, default: null },
  odometerObservedAt: { type: Date, default: null },
  isFresh: { type: Boolean, default: true },
  capturedAt: { type: Date, default: Date.now },
}, { timestamps: true });

dailyOdometerSchema.index({ vehicleId: 1, date: 1 }, { unique: true });
dailyOdometerSchema.index({ date: -1 });

export default mongoose.model('DailyOdometer', dailyOdometerSchema);
