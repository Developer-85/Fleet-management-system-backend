import app from './app.js';
import { port } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import logger from './utils/logger.js';
import { startLiveTelemetryPoller, stopLiveTelemetryPoller } from './services/batteryFlow.service.js';
import { startAlertEvaluator, stopAlertEvaluator } from './services/alert.service.js';
import { startTripSyncService, stopTripSyncService } from './services/tripSync.service.js';
import { startParkingSyncService, stopParkingSyncService } from './services/parkingSync.service.js';
import { startOdometerSyncService, stopOdometerSyncService } from './services/odometerSync.service.js';

let server;
let shuttingDown = false;

const connectDatabase = async () => {
  while (!shuttingDown) {
    try {
      await connectDB();
      startTripSyncService();
      startParkingSyncService();
      startOdometerSyncService();
      return;
    } catch (err) {
      logger.error(`MongoDB connection attempt failed (${err.name}${err.code ? ` ${err.code}` : ''}); retrying in 5 seconds`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
};

const start = async () => {
  server = app.listen(port, () => {
    logger.info(`Server running on http://localhost:${port}`);
    logger.info(`Swagger docs at http://localhost:${port}/api-docs`);
    startAlertEvaluator();
    startLiveTelemetryPoller();
  });
  connectDatabase();
};

const shutdown = async (signal) => {
  shuttingDown = true;
  stopAlertEvaluator();
  stopLiveTelemetryPoller();
  stopTripSyncService();
  stopParkingSyncService();
  stopOdometerSyncService();
  logger.info(`${signal} received. Shutting down gracefully...`);
  if (server) {
    server.close(async () => {
      await disconnectDB();
      logger.info('Server closed');
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.error(`Unhandled Rejection: ${reason instanceof Error ? reason.stack : reason}`);
  shutdown('unhandledRejection');
});

process.on('uncaughtException', (err) => {
  logger.error(`Uncaught Exception: ${err.stack}`);
  process.exit(1);
});

start();
