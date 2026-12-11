import { calculateEsgReport } from '../services/esg.service.js';

export const getEsgReport = async (req, res) => {
  const data = await calculateEsgReport({
    period: String(req.query.period || '3m'),
    depot: String(req.query.depot || 'all'),
    user: req.user,
  });
  res.json({ success: true, data });
};
