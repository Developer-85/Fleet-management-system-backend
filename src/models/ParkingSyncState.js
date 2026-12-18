import mongoose from 'mongoose';

const parkingSyncStateSchema = new mongoose.Schema({
  vehicleId: { type: String, required: true, unique: true, index: true },
  backfillCursor: { type: Date, required: true },
  backfillComplete: { type: Boolean, default: false, index: true },
  lastSyncAt: Date,
  lastError: String,
}, { timestamps: true });

export default mongoose.model('ParkingSyncState', parkingSyncStateSchema);
