import mongoose from 'mongoose';

const alertSchema = new mongoose.Schema(
  {
    sev: {
      type: String,
      enum: ['critical', 'warning', 'info'],
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: [
        'LOW_BATTERY',
        'OVERSPEED',
        'DEVICE_OFFLINE',
        'DEVICE_ONLINE',
        'CHARGING',
        'FULLY_CHARGED',
        'GEOFENCE_ENTRY',
        'GEOFENCE_EXIT',
        'HIGH_BATTERY_TEMP',
        'SYSTEM',
      ],
      required: true,
      index: true,
    },
    vehicleId: { type: String, trim: true, index: true },
    deviceId: { type: String, trim: true, index: true },
    plate: { type: String, trim: true },
    vehicle: { type: String, trim: true, required: true },
    hubKey: { type: String, trim: true, lowercase: true, index: true },
    hubId: { type: String, trim: true, index: true },
    hubName: { type: String, trim: true },
    msg: { type: String, required: true, trim: true },
    actionable: { type: Boolean, default: false, index: true },
    read: { type: Boolean, default: false },
    dismissed: { type: Boolean, default: false, index: true },
    dismissedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    dismissedAt: { type: Date },
    metadata: { type: mongoose.Schema.Types.Mixed },
    occurredAt: {
      type: Date,
      default: Date.now,
      index: true,
      expires: 90 * 24 * 60 * 60, // auto-cleanup after 90 days
    },
  },
  { timestamps: true }
);

const Alert = mongoose.model('Alert', alertSchema);
export default Alert;
