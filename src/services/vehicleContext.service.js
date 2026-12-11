import VehicleMetadata from '../models/Vehicle.js';
import ApiError from '../utils/ApiError.js';
import * as bf from './batteryFlow.service.js';
import { filterByUserDepots } from './vehicle.service.js';
import { mergeVehicleRecord } from '../utils/vehicleMapper.js';

export const resolveVehicleContext = async (vehicleParam, user, { allowArchived = false } = {}) => {
  const key = decodeURIComponent(vehicleParam).trim();
  const { vehicles: bfVehicles } = await bf.getFleetVehicles(false);
  const bfVehicle = bfVehicles.find((vehicle) =>
    vehicle.vehicle_id === key ||
    vehicle.id === key ||
    vehicle.imei === key ||
    (vehicle.registration && vehicle.registration.toUpperCase() === key.toUpperCase())
  );

  if (!bfVehicle) throw new ApiError(404, 'Vehicle not found in BatteryFlow');

  const canonicalId = bfVehicle.vehicle_id || bfVehicle.id;
  const canonicalImei = bfVehicle.imei || null;
  const canonicalPlate = bfVehicle.registration ? String(bfVehicle.registration).toUpperCase().trim() : null;
  const orClauses = [{ vehicleId: canonicalId }];
  if (canonicalImei) orClauses.push({ deviceId: canonicalImei });
  if (canonicalPlate) orClauses.push({ plate: canonicalPlate });
  const meta = (await VehicleMetadata.findOne({ $or: orClauses }).lean()) || {};

  if (!allowArchived && meta.archived) throw new ApiError(404, 'Vehicle is archived');
  if (user && filterByUserDepots([mergeVehicleRecord({ bfVehicle, meta })], user).length === 0) {
    throw new ApiError(403, 'You do not have access to this vehicle depot');
  }

  return { key, canonicalId, canonicalImei, canonicalPlate, bfVehicle, meta };
};
