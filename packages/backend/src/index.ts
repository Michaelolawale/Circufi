/**
 * Server entry point
 */

import 'dotenv/config';
import app from './app';
import { aiService } from './services/aiService';
import { smsStatus } from './services/smsService';
import { config, getAppEnv, getOtpConfig, getTestOtpConfig, isProduction } from './config';
import { logger, errorToObject } from './utils/logger';

const PORT = process.env.PORT || 5000;
const NODE_ENV = process.env.NODE_ENV || 'development';

/** Logs the effective configuration once and flags anything that would break sign-in. */
function startupChecks() {
  const sms = smsStatus();
  const testOtp = getTestOtpConfig();
  const otp = getOtpConfig();
  const ai = aiService.describe();
  const problems: string[] = [];

  if (!sms.configured && !testOtp.active) {
    problems.push(
      'No way to deliver one-time codes: set SMS_PROVIDER with its credentials (twilio | africastalking | termii), ' +
        'or on a staging deployment set APP_ENV=staging, TEST_OTP_ENABLED=true, TEST_OTP_CODE and TEST_OTP_PHONES. ' +
        'Sign-up and login will answer 503 until one of these is in place.'
    );
  }
  if (testOtp.refusedReason) problems.push(`Test OTP refused: ${testOtp.refusedReason}`);
  if (isProduction() && !process.env.JWT_SECRET) problems.push('JWT_SECRET is not set: tokens cannot be signed');
  for (const name of ['FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY', 'FIREBASE_DATABASE_URL']) {
    if (!process.env[name]) problems.push(`${name} is not set: the database is unreachable`);
  }
  if (!process.env.CORS_ORIGIN && isProduction()) problems.push('CORS_ORIGIN is not set: the browser frontend will be blocked');

  logger.info('server.started', {
    version: config.version(),
    port: Number(PORT),
    nodeEnv: NODE_ENV,
    appEnv: getAppEnv(),
    baseUrl: `/api/${process.env.API_VERSION || 'v1'}`,
  });
  logger.info('config.sms', { provider: sms.provider, configured: sms.configured, note: sms.note });
  logger.info('config.otp', {
    ttlMinutes: otp.ttlMs / 60000,
    maxAttempts: otp.maxAttempts,
    resendCooldownSec: otp.resendCooldownSec,
    maxSendsPerHour: otp.maxSendsPerHour,
    testOtpActive: testOtp.active,
    testOtpAllowList: testOtp.phones.length,
  });
  logger.info('config.ai', ai as unknown as Record<string, unknown>);
  problems.forEach((p) => logger.error('config.problem', { problem: p }));
}

const server = app.listen(PORT, () => {
  startupChecks();

  // One short, non-blocking probe of the selected AI provider. Never throws, never repeats.
  setTimeout(async () => {
    const info = aiService.describe();
    if (info.provider === 'none') return logger.info('ai.disabled', { hint: 'set OPENAI_API_KEY (or OLLAMA_API_URL) to enable the assistant' });
    const health = await aiService.healthCheck();
    if (health.ok) logger.info('ai.healthy', { provider: health.provider, model: health.model });
    else logger.warn('ai.unavailable', { provider: health.provider, model: health.model, detail: health.detail });
  }, 1000);
});

// Graceful shutdown
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    logger.info('server.shutdown', { signal });
    server.close(() => {
      logger.info('server.closed');
      process.exit(0);
    });
    // Do not hang forever on keep-alive sockets
    setTimeout(() => process.exit(0), 10000).unref();
  });
}

// A bug in one request must not take the whole API (and its logs) down with it.
process.on('unhandledRejection', (reason) => {
  logger.error('process.unhandled_rejection', errorToObject(reason));
});

process.on('uncaughtException', (error) => {
  logger.error('process.uncaught_exception', { ...errorToObject(error), stack: error.stack });
  // State may be corrupt after a synchronous throw: exit and let the platform restart the instance
  setTimeout(() => process.exit(1), 100).unref();
});

export default server;
