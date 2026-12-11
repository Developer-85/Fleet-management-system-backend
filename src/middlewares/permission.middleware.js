import { grants } from '../config/permissions.js';
import ApiError from '../utils/ApiError.js';

export const requirePermission = (...needed) => (req, res, next) => {
  if (!req.user) return next(new ApiError(401, 'Authentication required'));
  const userGrants = grants[req.user.role] || [];
  const allowed = needed.every((perm) => userGrants.includes(perm));
  if (!allowed) {
    return next(new ApiError(403, `Missing required permission: ${needed.join(', ')}`));
  }
  return next();
};