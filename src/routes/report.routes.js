import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import { getTripReport } from '../controllers/report.controller.js';

const router = express.Router();

/**
 * @swagger
 * /api/reports/trips:
 *   get:
 *     summary: Get trip rows for fleet reports
 *     description: Returns normalized trip rows for authorized, active vehicles. Date-only bounds use Asia/Kolkata and the range may not exceed seven days.
 *     tags: [Reports]
 *     security:
 *       - bearerAuth: []
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: from
 *         schema: { type: string, example: '2026-12-02' }
 *         description: Inclusive start date or ISO 8601 timestamp. Defaults to six days before today in Asia/Kolkata.
 *       - in: query
 *         name: to
 *         schema: { type: string, example: '2026-12-08' }
 *         description: Inclusive end date or ISO 8601 timestamp. Defaults to now.
 *       - in: query
 *         name: vehicleId
 *         schema: { type: string }
 *         description: Optional BatteryFlow vehicle ID.
 *     responses:
 *       200: { description: Trip report rows and data availability summary }
 *       400: { description: Invalid date range }
 *       401: { description: Authentication required }
 *       403: { description: Vehicle and telemetry read permissions required }
 *       404: { description: Vehicle not found in the caller's authorized fleet }
 *       502: { description: Trip data could not be fetched from BatteryFlow }
 */
router.get('/trips', authenticate, requirePermission('vehicles:read', 'telemetry:read'), asyncHandler(getTripReport));

export default router;
