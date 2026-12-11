import path from 'node:path';
import multer from 'multer';
import ApiError from '../utils/ApiError.js';

const ALLOWED_EXTS = new Set(['.xlsx', '.xls', '.csv']);
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) {
      return cb(new ApiError(400, 'Only .xlsx, .xls, and .csv files are supported'));
    }
    return cb(null, true);
  },
});

const singleAnyFile = upload.any();

export const parseOptionalBulkSpreadsheet = (req, res, next) => {
  if (!req.is('multipart/form-data')) return next();

  singleAnyFile(req, res, (err) => {
    if (err) {
      if (err instanceof ApiError) return next(err);
      if (err instanceof multer.MulterError) {
        return next(new ApiError(400, err.code === 'LIMIT_FILE_SIZE' ? 'File size must not exceed 5 MB' : err.message));
      }
      return next(new ApiError(400, err.message || 'Invalid file upload'));
    }
    if (Array.isArray(req.files) && req.files.length > 0) {
      req.file = req.files[0];
    }
    return next();
  });
};
