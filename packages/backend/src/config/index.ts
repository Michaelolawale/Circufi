/**
 * Central runtime configuration.
 *
 * Every value is read lazily (on each call) so that tests and process managers
 * can change `process.env` after the module has been imported.
 */

export type AppEnv = 'development' | 'staging' | 'production' | 'test';

const bool = (v: string | undefined, fallback: boolean): boolean => {
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
};

const int = (v: string | undefined, fallback: number): number => {
  const n = parseInt(v ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const list = (v: string | undefined): string[] =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * APP_ENV is the deployment stage (development | staging | production).
 * It is independent from NODE_ENV, because hosting platforms such as Render set
 * NODE_ENV=production for staging services too. When APP_ENV is not set it is
 * derived from NODE_ENV, and anything unknown is treated as production (fail safe).
 */
export function getAppEnv(): AppEnv {
  const explicit = (process.env.APP_ENV || '').trim().toLowerCase();
  if (explicit === 'development' || explicit === 'staging' || explicit === 'production' || explicit === 'test') {
    return explicit;
  }
  const node = (process.env.NODE_ENV || 'development').trim().toLowerCase();
  if (node === 'development') return 'development';
  if (node === 'test') return 'test';
  return 'production';
}

export const isProduction = (): boolean => getAppEnv() === 'production';

export interface OtpConfig {
  length: number;
  ttlMs: number;
  maxAttempts: number;
  resendCooldownSec: number;
  maxSendsPerHour: number;
}

export function getOtpConfig(): OtpConfig {
  return {
    length: 6,
    ttlMs: int(process.env.OTP_TTL_MINUTES, 10) * 60 * 1000,
    maxAttempts: Math.max(1, int(process.env.OTP_MAX_ATTEMPTS, 5)),
    resendCooldownSec: int(process.env.OTP_RESEND_COOLDOWN_SEC, 60),
    maxSendsPerHour: Math.max(1, int(process.env.OTP_MAX_SENDS_PER_HOUR, 5)),
  };
}

export interface TestOtpConfig {
  /** true only when the mechanism is allowed AND correctly configured for this stage */
  active: boolean;
  code: string;
  /** staging: only these numbers may use the test code. development: empty = every number */
  phones: string[];
  /** human-readable reason when the mechanism was requested but refused */
  refusedReason?: string;
}

/**
 * Secure test-OTP mechanism (no SMS provider needed).
 *  - development : on by default, fixed code 123456, any number.
 *  - staging     : off unless TEST_OTP_ENABLED=true; requires an explicit TEST_OTP_CODE
 *                  (6 digits) and a non-empty TEST_OTP_PHONES allow-list.
 *  - production  : NEVER active, whatever the variables say.
 */
export function getTestOtpConfig(): TestOtpConfig {
  const env = getAppEnv();
  const requested = process.env.TEST_OTP_ENABLED;
  const phones = list(process.env.TEST_OTP_PHONES);

  if (env === 'production') {
    return {
      active: false,
      code: '',
      phones: [],
      refusedReason: bool(requested, false) ? 'TEST_OTP_ENABLED is ignored in production' : undefined,
    };
  }

  if (env === 'development' || env === 'test') {
    const active = bool(requested, true);
    return { active, code: process.env.TEST_OTP_CODE || '123456', phones, refusedReason: undefined };
  }

  // staging
  if (!bool(requested, false)) return { active: false, code: '', phones: [] };
  const code = process.env.TEST_OTP_CODE || '';
  if (!/^\d{6}$/.test(code)) {
    return { active: false, code: '', phones, refusedReason: 'staging test OTP needs TEST_OTP_CODE (exactly 6 digits)' };
  }
  if (phones.length === 0) {
    return { active: false, code: '', phones, refusedReason: 'staging test OTP needs a non-empty TEST_OTP_PHONES allow-list' };
  }
  return { active: true, code, phones };
}

/** Phone prefixes accepted by the API (kept in sync with the frontend: +234 Nigeria, +237 Cameroon). */
export function getAllowedPhonePatterns(): RegExp[] {
  const custom = list(process.env.ALLOWED_PHONE_PREFIXES);
  if (custom.length > 0) {
    return custom.map((p) => new RegExp(`^\\${p.startsWith('+') ? p : '+' + p}\\d{6,12}$`));
  }
  return [/^\+234\d{10}$/, /^\+237\d{9}$/];
}

export type AiProviderName = 'openai' | 'ollama' | 'none';

/**
 * AI_PROVIDER = openai | ollama | none | auto (default).
 * auto  -> OpenAI when OPENAI_API_KEY is set; otherwise Ollama when OLLAMA_API_URL is set
 *          (or outside production, where localhost:11434 is a sensible default); otherwise none.
 */
export function resolveAiProvider(): AiProviderName {
  const wanted = (process.env.AI_PROVIDER || 'auto').trim().toLowerCase();
  if (wanted === 'openai' || wanted === 'ollama' || wanted === 'none') return wanted;
  if (process.env.OPENAI_API_KEY) return 'openai';
  if (process.env.OLLAMA_API_URL || !isProduction()) return 'ollama';
  return 'none';
}

export const config = {
  logLevel: () => (process.env.LOG_LEVEL || (isProduction() ? 'info' : 'debug')).toLowerCase(),
  logFormat: () => (process.env.LOG_FORMAT || (isProduction() || getAppEnv() === 'staging' ? 'json' : 'pretty')).toLowerCase(),
  smsSenderId: () => process.env.SMS_SENDER_ID || 'CircuFi',
  version: () => process.env.APP_VERSION || '1.1.0',
};
