import express from 'express';
import healthRoutes from './health.routes.js';
import adminRoutes from './admin.routes.js';
import permissionRoutes from './permission.routes.js';
import vehicleRoutes from './vehicle.routes.js';
import geofenceRoutes from './geofence.routes.js';
import alertRoutes from './alert.routes.js';
import settingsRoutes from './settings.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import esgRoutes from './esg.routes.js';
import reportRoutes from './report.routes.js';

const router = express.Router();

router.use('/health', healthRoutes);
router.use(adminRoutes);
router.use('/permissions', permissionRoutes);
router.use('/vehicles', vehicleRoutes);
router.use('/geofences', geofenceRoutes);
router.use('/alerts', alertRoutes);
router.use('/settings', settingsRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/esg', esgRoutes);
router.use('/reports', reportRoutes);

export default router;
