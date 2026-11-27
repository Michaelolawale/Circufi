/**
 * SMS delivery.
 *
 * Select a provider with SMS_PROVIDER:
 *   twilio         TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM (or TWILIO_MESSAGING_SERVICE_SID)
 *   africastalking AT_USERNAME, AT_API_KEY [, AT_SENDER_ID, AT_SANDBOX=true]
 *   termii         TERMII_API_KEY [, TERMII_SENDER_ID, TERMII_CHANNEL]
 *   console        logs the message (including the code) instead of sending it: development only
 *
 * When SMS_PROVIDER is empty: "console" in development, otherwise no provider
 * (the API then answers 503 SMS_NOT_CONFIGURED instead of pretending a code was sent).
 */
import axios from 'axios';
import { getAppEnv, config } from '../config';
import { logger, errorToObject, maskPhone } from '../utils/logger';

export type SmsProviderName = 'twilio' | 'africastalking' | 'termii' | 'console';

export class SmsError extends Error {
  constructor(public code: 'SMS_NOT_CONFIGURED' | 'SMS_DELIVERY_FAILED', message: string, public provider?: string) {
    super(message);
    this.name = 'SmsError';
  }
}

interface SmsProvider {
  name: SmsProviderName;
  send(to: string, message: string): Promise<{ messageId?: string }>;
}

const HTTP_TIMEOUT = 15000;

function requireEnv(provider: string, names: string[]): Record<string, string> {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) {
    throw new SmsError('SMS_NOT_CONFIGURED', `${provider}: missing ${missing.join(', ')}`, provider);
  }
  return Object.fromEntries(names.map((n) => [n, process.env[n] as string]));
}

const consoleProvider: SmsProvider = {
  name: 'console',
  async send(to, message) {
    // Only reachable in development (see resolveProvider)
    logger.info('sms.console', { to: maskPhone(to), preview: message });
    return {};
  },
};

const twilioProvider: SmsProvider = {
  name: 'twilio',
  async send(to, message) {
    const env = requireEnv('twilio', ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN']);
    if (!process.env.TWILIO_FROM && !process.env.TWILIO_MESSAGING_SERVICE_SID) {
      throw new SmsError('SMS_NOT_CONFIGURED', 'twilio: set TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID', 'twilio');
    }
    const body = new URLSearchParams({ To: to, Body: message });
    if (process.env.TWILIO_MESSAGING_SERVICE_SID) body.set('MessagingServiceSid', process.env.TWILIO_MESSAGING_SERVICE_SID);
    else body.set('From', process.env.TWILIO_FROM as string);

    const res = await axios.post(
      `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
      body.toString(),
      {
        auth: { username: env.TWILIO_ACCOUNT_SID, password: env.TWILIO_AUTH_TOKEN },
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: HTTP_TIMEOUT,
      }
    );
    return { messageId: res.data?.sid };
  },
};

const africasTalkingProvider: SmsProvider = {
  name: 'africastalking',
  async send(to, message) {
    const env = requireEnv('africastalking', ['AT_USERNAME', 'AT_API_KEY']);
    const host = process.env.AT_SANDBOX === 'true' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
    const body = new URLSearchParams({ username: env.AT_USERNAME, to, message });
    if (process.env.AT_SENDER_ID) body.set('from', process.env.AT_SENDER_ID);

    const res = await axios.post(`https://${host}/version1/messaging`, body.toString(), {
      headers: {
        apiKey: env.AT_API_KEY,
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      timeout: HTTP_TIMEOUT,
    });

    const recipient = res.data?.SMSMessageData?.Recipients?.[0];
    // AT answers HTTP 201 even when the recipient was rejected, so check the status text
    if (!recipient || !/success/i.test(String(recipient.status))) {
      throw new SmsError(
        'SMS_DELIVERY_FAILED',
        `africastalking rejected the message: ${recipient?.status || res.data?.SMSMessageData?.Message || 'no recipient'}`,
        'africastalking'
      );
    }
    return { messageId: recipient.messageId };
  },
};

const termiiProvider: SmsProvider = {
  name: 'termii',
  async send(to, message) {
    const env = requireEnv('termii', ['TERMII_API_KEY']);
    const base = process.env.TERMII_BASE_URL || 'https://api.ng.termii.com';
    const res = await axios.post(
      `${base}/api/sms/send`,
      {
        api_key: env.TERMII_API_KEY,
        to: to.replace(/^\+/, ''),
        from: process.env.TERMII_SENDER_ID || config.smsSenderId(),
        sms: message,
        type: 'plain',
        channel: process.env.TERMII_CHANNEL || 'generic',
      },
      { timeout: HTTP_TIMEOUT }
    );
    return { messageId: res.data?.message_id };
  },
};

const PROVIDERS: Record<SmsProviderName, SmsProvider> = {
  twilio: twilioProvider,
  africastalking: africasTalkingProvider,
  termii: termiiProvider,
  console: consoleProvider,
};

/** Returns the selected provider, or null when none is usable in this environment. */
export function resolveProvider(): SmsProvider | null {
  const wanted = (process.env.SMS_PROVIDER || '').trim().toLowerCase() as SmsProviderName | '';
  if (!wanted) return getAppEnv() === 'development' || getAppEnv() === 'test' ? consoleProvider : null;
  if (!(wanted in PROVIDERS)) return null;
  // The console provider prints the code in the logs: development only. In staging/production it would
  // either leak codes or leave the user waiting for an SMS that cannot arrive.
  if (wanted === 'console' && getAppEnv() !== 'development' && getAppEnv() !== 'test') return null;
  return PROVIDERS[wanted];
}

/** Non-secret summary used by /health and the start-up banner. */
export function smsStatus(): { provider: string; configured: boolean; note?: string } {
  const wanted = (process.env.SMS_PROVIDER || '').trim().toLowerCase();
  const provider = resolveProvider();
  if (!provider) {
    return {
      provider: wanted || 'none',
      configured: false,
      note: wanted === 'console' ? 'console provider is only allowed in development' : 'set SMS_PROVIDER',
    };
  }
  const needs: Record<SmsProviderName, string[]> = {
    twilio: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'],
    africastalking: ['AT_USERNAME', 'AT_API_KEY'],
    termii: ['TERMII_API_KEY'],
    console: [],
  };
  const missing = needs[provider.name].filter((n) => !process.env[n]);
  if (provider.name === 'twilio' && !process.env.TWILIO_FROM && !process.env.TWILIO_MESSAGING_SERVICE_SID) {
    missing.push('TWILIO_FROM|TWILIO_MESSAGING_SERVICE_SID');
  }
  return {
    provider: provider.name,
    configured: missing.length === 0,
    note: missing.length ? `missing ${missing.join(', ')}` : undefined,
  };
}

export const smsService = {
  isConfigured(): boolean {
    return smsStatus().configured;
  },

  async send(to: string, message: string): Promise<{ provider: string; messageId?: string }> {
    const provider = resolveProvider();
    if (!provider) {
      throw new SmsError('SMS_NOT_CONFIGURED', 'No SMS provider is configured (set SMS_PROVIDER)');
    }
    const started = Date.now();
    try {
      const result = await provider.send(to, message);
      logger.info('sms.sent', { provider: provider.name, to: maskPhone(to), messageId: result.messageId, ms: Date.now() - started });
      return { provider: provider.name, messageId: result.messageId };
    } catch (err) {
      if (err instanceof SmsError) {
        logger.error('sms.failed', { provider: provider.name, to: maskPhone(to), reason: err.message });
        throw err;
      }
      const anyErr = err as any;
      // Provider error bodies explain why (unverified number, bad sender id, no balance...) and contain no secrets
      logger.error('sms.failed', {
        provider: provider.name,
        to: maskPhone(to),
        ...errorToObject(err),
        providerResponse: anyErr?.response?.data,
      });
      throw new SmsError('SMS_DELIVERY_FAILED', `Could not deliver SMS through ${provider.name}`, provider.name);
    }
  },
};
