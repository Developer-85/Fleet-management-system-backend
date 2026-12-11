import express from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import { authenticate } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import { getEsgReport } from '../controllers/esg.controller.js';

const router = express.Router();

/**
 * @swagger
 * /api/esg/report:
 *   get:
 *     summary: Calculate ESG fleet impact from BatteryFlow daily summaries
 *     tags: [ESG]
 *     security:
 *       - bearerAuth: []
 *       - cookieAuth: []
 *     parameters:
 *       - in: query
 *         name: period
 *         schema: { type: string, enum: [7d, 30d, 3m], default: 3m }
 *       - in: query
 *         name: depot
 *         schema: { type: string, default: all }
 *     responses:
 *       200: { description: Aggregated ESG metrics and trend }
 *       400: { description: Invalid period or depot }
 *       401: { description: Authentication required }
 *       403: { description: ESG read permission required }
 */
router.get('/report', authenticate, requirePermission('esg:read'), asyncHandler(getEsgReport));

export default router;
