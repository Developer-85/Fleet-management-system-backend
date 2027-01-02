import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import * as controller from '../controllers/vehicle.controller.js';
import * as updateController from '../controllers/vehicleUpdate.controller.js';
import * as telemetryController from '../controllers/vehicleTelemetry.controller.js';
import * as drawerTabController from '../controllers/vehicleDrawerTab.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import { parseOptionalBulkSpreadsheet } from '../middlewares/upload.middleware.js';

const router = express.Router();

router.use(authenticate);

// Vehicles Page & Bulk Metadata Update
router.get('/', requirePermission('vehicles:read'), asyncHandler(controller.listVehicles));
router.get('/archived', requirePermission('vehicles:archive'), asyncHandler(controller.listArchivedVehicles));
router.get('/empty-fields', requirePermission('vehicles:read'), asyncHandler(controller.listEmptyFields));
router.get('/live', requirePermission('telemetry:read'), asyncHandler(telemetryController.getFleetLive));
router.get('/live/stream', requirePermission('telemetry:read'), asyncHandler(telemetryController.streamFleetLive));
router.post(
  '/bulk/preview',
  requirePermission('vehicles:update'),
  parseOptionalBulkSpreadsheet,
  express.json({ limit: '2mb' }),
  asyncHandler(updateController.previewBulkUpdateVehicles)
);
router.patch(
  '/bulk',
  requirePermission('vehicles:update'),
  parseOptionalBulkSpreadsheet,
  express.json({ limit: '2mb' }),
  asyncHandler(updateController.bulkUpdateVehicles)
);

// Vehicle Drawer & Single Vehicle Operations (by vehicleId or imei)
router.get('/:vehicle/empty-fields', requirePermission('vehicles:read'), asyncHandler(controller.getVehicleEmptyFields));
router.get('/:vehicle/live', requirePermission('telemetry:read'), asyncHandler(telemetryController.getSingleVehicleLive));
router.get('/:vehicle/live/stream', requirePermission('telemetry:read'), asyncHandler(telemetryController.streamSingleVehicleLive));
router.get('/:vehicle/battery', requirePermission('telemetry:read'), asyncHandler(telemetryController.getVehicleBattery));
router.get('/:vehicle/timeline', requirePermission('telemetry:read'), asyncHandler(telemetryController.getVehicleTimeline));
router.get('/:vehicle/locations', requirePermission('telemetry:read'), asyncHandler(telemetryController.getVehicleLocations));
router.get('/:vehicle/daily', requirePermission('telemetry:read'), asyncHandler(telemetryController.getVehicleDaily));
router.get('/:vehicle/daily-distance', requirePermission('vehicles:read', 'telemetry:read'), asyncHandler(telemetryController.getVehicleDailyDistance));

// Vehicle drawer tab data (each tab loads independently).
router.get('/:vehicle/live-tab', requirePermission('vehicles:read', 'telemetry:read'), asyncHandler(drawerTabController.getVehicleLiveTab));
router.get('/:vehicle/trips', requirePermission('vehicles:read', 'telemetry:read'), asyncHandler(drawerTabController.getVehicleTripsTab));
router.get('/:vehicle/hardware', requirePermission('vehicles:read'), asyncHandler(drawerTabController.getVehicleHardwareTab));
router.get('/:vehicle/battery-specs', requirePermission('vehicles:read'), asyncHandler(drawerTabController.getVehicleBatterySpecsTab));
router.get('/:vehicle/charging', requirePermission('vehicles:read', 'telemetry:read'), asyncHandler(drawerTabController.getVehicleChargingTab));
router.get('/:vehicle/parking', requirePermission('vehicles:read', 'telemetry:read'), asyncHandler(drawerTabController.getVehicleParkingTab));
router.get('/:vehicle/stoppage', requirePermission('vehicles:read', 'telemetry:read'), asyncHandler(drawerTabController.getVehicleStoppageTab));
router.get('/:vehicle/compliance', requirePermission('vehicles:read'), asyncHandler(drawerTabController.getVehicleComplianceTab));
router.get('/:vehicle/passport', requirePermission('vehicles:read'), asyncHandler(drawerTabController.getVehiclePassportTab));
router.get('/:vehicle/driver', requirePermission('vehicles:read'), asyncHandler(drawerTabController.getVehicleDriverTab));
router.get('/:vehicle/manage', requirePermission('vehicles:read'), asyncHandler(drawerTabController.getVehicleManageTab));

router.patch('/:vehicle/archive', requirePermission('vehicles:archive'), asyncHandler(controller.archiveVehicle));
router.patch('/:vehicle/restore', requirePermission('vehicles:archive'), asyncHandler(controller.restoreVehicle));
router.post(
  '/:vehicle/preview',
  requirePermission('vehicles:update'),
  parseOptionalBulkSpreadsheet,
  express.json({ limit: '2mb' }),
  asyncHandler(updateController.previewSingleVehicleUpdate)
);
router.patch(
  '/:vehicle',
  requirePermission('vehicles:update'),
  parseOptionalBulkSpreadsheet,
  express.json({ limit: '2mb' }),
  asyncHandler(updateController.updateVehicle)
);

export default router;
