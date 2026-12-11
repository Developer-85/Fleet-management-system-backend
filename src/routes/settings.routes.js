import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import * as controller from '../controllers/settings.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', requirePermission('settings:read'), asyncHandler(controller.getAllSettings));
router.patch('/', requirePermission('settings:update'), asyncHandler(controller.patchAllSettings));

router.get('/alerts', requirePermission('settings:read'), asyncHandler(controller.getAlertSettings));
router.patch('/alerts', requirePermission('settings:update'), asyncHandler(controller.patchAlertSettings));

export default router;
