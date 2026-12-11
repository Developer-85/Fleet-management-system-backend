import path from 'node:path';
import { fileURLToPath } from 'node:url';
import winston from 'winston';
import { env, logLevel } from '../config/env.js';

const { combine, timestamp, errors, json } = winston.format;
const fileFormat = combine(timestamp(), errors({ stack: true }), json());

const logDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'logs');

const logger = winston.createLogger({
  level: logLevel,
  transports: [
    new winston.transports.File({
      filename: path.join(logDir, 'error.log'),
      level: 'error',
      format: fileFormat,
    }),
    new winston.transports.File({
      filename: path.join(logDir, 'combined.log'),
      format: fileFormat,
    }),
    ...(env === 'development'
      ? [new winston.transports.Console({
          format: combine(
            winston.format((info) => (
              info.level === 'info' &&
              (
                /^MongoDB connected$/.test(info.message) ||
                /^Server running on /.test(info.message) ||
                /^Swagger docs at /.test(info.message)
              )
                ? info
                : false
            ))(),
            winston.format.simple(),
          ),
        })]
      : []),
  ],
  exitOnError: false,
});

export default logger;
