import mongoose from 'mongoose';

const partyIntervalSchema = new mongoose.Schema(
  {
    role: { type: String, trim: true, required: true },
    organisation: { type: String, trim: true, required: true },
    contact: { type: String, trim: true, default: '—' },
    from: { type: String, trim: true, default: '—' },
    to: { type: String, trim: true, default: '—' },
  },
  { _id: false }
);

const vehicleMetadataSchema = new mongoose.Schema(
  {
    // Link keys to match BatteryFlow /vehicles
    vehicleId: { type: String, trim: true, index: true, unique: true, sparse: true },
    plate: { type: String, trim: true, uppercase: true, index: true },
    deviceId: { type: String, trim: true, index: true }, // IMEI / IoT ID

    // Identity & Registration (Vehicles Page + PassportTab)
    name: { type: String, trim: true },
    type: { type: String, enum: ['2 Wheeler', '3 Wheeler', '4 Wheeler'], default: '4 Wheeler' },
    assetType: { type: String, trim: true, default: 'Golf Cart' },
    cartType: { type: String, trim: true },
    oem: { type: String, trim: true },
    model: { type: String, trim: true },
    variant: { type: String, trim: true },
    color: { type: String, trim: true },
    chassisNumber: { type: String, trim: true },
    deliveryDate: { type: String, trim: true },
    regType: { type: String, trim: true },
    registrationDate: { type: String, trim: true },
    tempRegNumber: { type: String, trim: true },
    tempRegDate: { type: String, trim: true },
    tempRegExpiry: { type: String, trim: true },

    // Telematics extras (HardwareTab)
    simNumber: { type: String, trim: true, default: '' },
    firmware: { type: String, trim: true, default: '2.4.1' },
    dataSourcePlatform: { type: String, trim: true },
    signal: { type: Number, min: 0, max: 5 },
    locked: { type: Boolean, default: false },

    // Battery & Charger specs (BatterySpecsTab + EditVehicleForm)
    batterySerial: { type: String, trim: true },
    batteryCapacityKwh: { type: Number },
    batteryCapacityAh: { type: Number },
    batteryChemistry: { type: String, trim: true, default: 'LFP' },
    batteryType: { type: String, trim: true, default: 'Fixed' },
    batteryNominalVoltage: { type: String, trim: true },
    totalRangeKm: { type: Number },
    rangeKm: { type: Number },
    chargerVariant: { type: String, trim: true, default: 'On Board' },
    chargerSerialNo: { type: String, trim: true },
    chargerCapacity: { type: String, trim: true, default: '3.3 kW' },

    // Operations, Hub & Driver (DriverContactsTab + Depot Scoping)
    location: { type: String, trim: true },
    city: { type: String, trim: true },
    hubId: { type: String, trim: true, index: true },
    hubName: { type: String, trim: true },
    customerHubName: { type: String, trim: true },
    customerHubLatLong: { type: String, trim: true },
    lat: { type: Number },
    lon: { type: Number },
    clientName: { type: String, trim: true },
    driver: { type: String, trim: true },
    driverPhone: { type: String, trim: true },
    hubSupervisorName: { type: String, trim: true },
    hubSupervisorPhone: { type: String, trim: true },
    hubSupervisorEmail: { type: String, trim: true },
    commissionDate: { type: String, trim: true },

    // Compliance, Insurance & Warranty (ComplianceDocsTab)
    insurerName: { type: String, trim: true },
    insuranceExpiry: { type: String, trim: true },
    insuranceStatus: { type: String, trim: true },
    insuranceAttachment: { type: String, trim: true },
    fitnessExpiry: { type: String, trim: true },
    warrantyStartDate: { type: String, trim: true },
    warrantyDuration: { type: String, trim: true, default: '3 Years' },
    warrantyExpiry: { type: String, trim: true },
    warrantyCycles: { type: Number },
    warrantyKm: { type: Number },
    amcCoverage: { type: String, trim: true },
    amcStartDate: { type: String, trim: true },
    amcEndDate: { type: String, trim: true },

    // Finance & Parties (PassportTab)
    financingType: { type: String, trim: true },
    ownerName: { type: String, trim: true },
    hypothecation: { type: String, trim: true, default: 'No' },
    hypothecatedTo: { type: String, trim: true },
    invoiceNumber: { type: String, trim: true },
    invoiceDate: { type: String, trim: true },
    invoiceValue: { type: Number },
    parties: { type: [partyIntervalSchema], default: undefined },

    // Admin override / soft-delete (since BatteryFlow v1 is read-only)
    statusOverride: { type: String, enum: ['online', 'idle', 'alert', 'offline', null], default: null },
    archived: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

const VehicleMetadata = mongoose.model('VehicleMetadata', vehicleMetadataSchema);
export default VehicleMetadata;