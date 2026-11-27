/**
 * HTTP access log + request correlation id.
 * Until this middleware existed the API logged nothing for successful or 4xx requests,
 * which is why the platform log stream looked "stuck" after start-up.
 */
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { logger } from '../utils/logger';

export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const start = process.hrtime.bigint();
  const requestId = (req.headers['x-request-id'] as string) || randomUUID();
  (req as any).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const path = req.originalUrl.split('?')[0];
    const meta = {
      requestId,
      method: req.method,
      path,
      status: res.statusCode,
      ms: Math.round(ms),
      ip: req.ip,
    };
    // Platform health probes would drown everything else
    if (path === '/health') return logger.debug('http.request', meta);
    if (res.statusCode >= 500) return logger.error('http.request', meta);
    if (res.statusCode >= 400) return logger.warn('http.request', meta);
    return logger.info('http.request', meta);
  });

  next();
}
