import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import * as controller from '../controllers/alert.controller.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', requirePermission('alerts:read'), asyncHandler(controller.listAlerts));
router.get('/stream', requirePermission('alerts:read'), asyncHandler(controller.streamAlerts));
router.patch('/read-all', requirePermission('alerts:read'), asyncHandler(controller.markAllAlertsRead));
router.patch('/:id/read', requirePermission('alerts:read'), asyncHandler(controller.markAlertRead));
router.patch('/:id/dismiss', requirePermission('alerts:dismiss'), asyncHandler(controller.dismissAlert));

export default router;
