import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { verifyToken } from '../utils/auth.js';

const authenticate = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const cookieToken = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith('authToken='))?.slice('authToken='.length) || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : cookieToken;
    const payload = verifyToken(token);
    if (!payload) throw new ApiError(401, 'Authentication required');
    const user = await User.findById(payload.sub);
    if (!user || !user.active) throw new ApiError(401, 'Account is unavailable');
    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) throw new ApiError(401, 'Token has been revoked');
    req.user = user;
    next();
  } catch (error) { next(error); }
};

// Session introspection is also used to determine whether a visitor is signed in.
// Treat an absent or invalid session as an anonymous user on that endpoint only.
const authenticateOptional = async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const cookieToken = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith('authToken='))?.slice('authToken='.length) || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : cookieToken;
    const payload = token ? verifyToken(token) : null;
    if (!payload) return next();
    const user = await User.findById(payload.sub);
    if (!user || !user.active || (payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) return next();
    req.user = user;
    next();
  } catch (error) { next(error); }
};

const allowRoles = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) return next(new ApiError(403, 'Insufficient permissions'));
  next();
};

export { authenticate, authenticateOptional, allowRoles };
