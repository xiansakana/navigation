import { rateLimit } from 'express-rate-limit';

export function createApiRateLimiter({ windowMs = 60_000, limit = 600 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: req => req.path === '/health' || req.path === '/readyz',
    handler: (_req, res) => res.status(429).json({ error: '请求过于频繁，请稍后再试' })
  });
}
