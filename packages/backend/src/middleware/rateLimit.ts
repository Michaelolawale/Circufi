/**
 * Tiny fixed-window, in-memory rate limiter keyed by client IP.
 * Complements the per-phone OTP limits stored in the database.
 */
import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

export function rateLimit(opts: { windowMs: number; max: number; name: string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  // Avoid unbounded growth
  const sweep = setInterval(() => {
    const now = Date.now();
    hits.forEach((v, k) => v.resetAt <= now && hits.delete(k));
  }, opts.windowMs);
  sweep.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    if (process.env.RATE_LIMIT_DISABLED === 'true' || process.env.NODE_ENV === 'test') return next();
    const key = req.ip || 'unknown';
    const now = Date.now();
    const entry = hits.get(key);

    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + opts.windowMs });
      return next();
    }

    entry.count++;
    if (entry.count > opts.max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      logger.warn('rate_limit.blocked', { limiter: opts.name, ip: key, retryAfter });
      return res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: `Too many requests. Please try again in ${retryAfter} seconds.`,
          statusCode: 429,
        },
      });
    }
    return next();
  };
}
