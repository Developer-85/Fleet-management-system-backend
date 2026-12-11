import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import * as controller from '../controllers/geofence.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', requirePermission('geofences:read'), asyncHandler(controller.listGeofences));
router.get('/:id', requirePermission('geofences:read'), asyncHandler(controller.getGeofence));
router.post('/', requirePermission('geofences:create'), asyncHandler(controller.createGeofence));
router.patch('/:id', requirePermission('geofences:update'), asyncHandler(controller.updateGeofence));
router.delete('/:id', requirePermission('geofences:delete'), asyncHandler(controller.deleteGeofence));

export default router;
