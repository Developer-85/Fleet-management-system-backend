import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import { getDashboardHourlyTrips, getDashboardLiveStatus, getDashboardSummary } from '../controllers/dashboard.controller.js';

const router = express.Router();

/**
 * @swagger
 * /api/dashboard/summary:
 *   get:
 *     summary: Get fleet dashboard summary
 *     description: Aggregates authorized fleet telemetry, battery state, alerts, BatteryFlow trips, and Daily Operations & ESG Impact for a date range of up to seven days. Date-only values use Asia/Kolkata.
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: from
 *         schema: { type: string, example: '2026-12-05' }
 *         description: Inclusive start date/time. Defaults to start of today in Asia/Kolkata.
 *       - in: query
 *         name: to
 *         schema: { type: string, example: '2026-12-05' }
 *         description: Inclusive end date/time. Defaults to current time.
 *     responses:
 *       200:
 *         description: Dashboard metrics, trip aggregation, and daily operations ESG estimates
 *       400:
 *         description: Invalid date range or range longer than seven days
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Dashboard read permission required
 */
router.get('/summary', authenticate, requirePermission('dashboard:read'), asyncHandler(getDashboardSummary));
/**
 * @swagger
 * /api/dashboard/live-status:
 *   get:
 *     summary: Get live vehicle status split
 *     description: Returns moving, charging, idle, and offline counts for the caller's authorized fleet from BatteryFlow live telemetry.
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *       - cookieAuth: []
 *     responses:
 *       200: { description: Live vehicle status counts }
 *       401: { description: Authentication required }
 *       403: { description: Dashboard read permission required }
 */
router.get('/live-status', authenticate, requirePermission('dashboard:read'), asyncHandler(getDashboardLiveStatus));

/**
 * @swagger
 * /api/dashboard/hourly-trips:
 *   get:
 *     summary: Get hourly fleet trip counts
 *     description: Returns trip counts by hour in Asia/Kolkata for the last seven days (daily buckets) or 30 days (weekly buckets).
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: period
 *         schema: { type: string, enum: [7d, 30d], default: 7d }
 *         description: Seven days are returned by day; 30 days are split into consecutive weeks.
 *       - in: query
 *         name: hub
 *         schema: { type: string, default: all }
 *         description: Optional hub/depot filter (case-insensitive match against vehicle hubId, hubName, customerHubName, or location).
 *     responses:
 *       200: { description: Hourly trip counts, total distance km, period buckets, and available hubs }
 *       400: { description: Invalid period }
 *       401: { description: Authentication required }
 *       403: { description: Dashboard read permission required }
 */
router.get('/hourly-trips', authenticate, requirePermission('dashboard:read'), asyncHandler(getDashboardHourlyTrips));

export default router;
