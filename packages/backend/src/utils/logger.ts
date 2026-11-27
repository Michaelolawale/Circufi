/**
 * Minimal structured logger (no dependency).
 *
 *  - one line per event, ISO timestamp, level, event name and a metadata object
 *  - JSON lines in staging/production (easy to search in Render / any log drain),
 *    readable lines in development
 *  - secrets and one-time codes are redacted, phone numbers are masked
 *  - everything goes to stdout/stderr so the platform log stream shows it immediately
 */
import { config } from '../config';

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

// Note: a bare `code` key is NOT redacted because it carries error codes (ECONNREFUSED, SMS_DELIVERY_FAILED...).
// One-time codes are never logged under any key; these patterns are a safety net.
const SENSITIVE_KEY = /^(otp|otpcode|verificationcode|token|password|authorization|privatekey|apikey|api_key|secret|codehash|salt)$/i;

/** +2347012345670 -> +2347*****670 : enough to correlate, not enough to identify. */
export function maskPhone(phone?: string): string {
  if (!phone) return '';
  if (phone.length <= 7) return '***';
  return `${phone.slice(0, 5)}${'*'.repeat(phone.length - 8)}${phone.slice(-3)}`;
}

function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[depth]';
  if (value instanceof Error) return errorToObject(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(k)) out[k] = '[redacted]';
      else if (/phone/i.test(k) && typeof v === 'string') out[k] = maskPhone(v);
      else out[k] = redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Compact error description: never dumps a whole Axios request/response object. */
export function errorToObject(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { message: String(err) };
  const anyErr = err as any;
  const out: Record<string, unknown> = { name: err.name, message: err.message };
  if (anyErr.code) out.code = anyErr.code;
  if (anyErr.response?.status) out.httpStatus = anyErr.response.status;
  if (anyErr.config?.url) out.url = `${anyErr.config.baseURL || ''}${anyErr.config.url}`;
  if (err.stack && ORDER[config.logLevel() as Level] <= ORDER.debug) out.stack = err.stack;
  return out;
}

function write(level: Level, event: string, meta?: Record<string, unknown>) {
  if (config.logLevel() === 'silent') return;
  const min = ORDER[(config.logLevel() as Level) in ORDER ? (config.logLevel() as Level) : 'info'];
  if (ORDER[level] < min) return;

  const safe = meta ? (redact(meta) as Record<string, unknown>) : undefined;
  const ts = new Date().toISOString();
  let line: string;

  if (config.logFormat() === 'json') {
    line = JSON.stringify({ ts, level, event, ...(safe || {}) });
  } else {
    const extra = safe && Object.keys(safe).length ? ' ' + JSON.stringify(safe) : '';
    line = `${ts} ${level.toUpperCase().padEnd(5)} ${event}${extra}`;
  }

  if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}

export const logger = {
  debug: (event: string, meta?: Record<string, unknown>) => write('debug', event, meta),
  info: (event: string, meta?: Record<string, unknown>) => write('info', event, meta),
  warn: (event: string, meta?: Record<string, unknown>) => write('warn', event, meta),
  error: (event: string, meta?: Record<string, unknown>) => write('error', event, meta),
};
