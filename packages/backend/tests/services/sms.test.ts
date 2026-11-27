/**
 * SMS providers: correct request per provider, error handling, environment rules.
 */
import axios from 'axios';
import { smsService, smsStatus, resolveProvider, SmsError } from '../../src/services/smsService';

jest.mock('axios');
const post = axios.post as unknown as jest.Mock;

const KEYS = ['APP_ENV', 'NODE_ENV', 'SMS_PROVIDER', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM', 'TWILIO_MESSAGING_SERVICE_SID', 'AT_USERNAME', 'AT_API_KEY', 'AT_SENDER_ID', 'AT_SANDBOX', 'TERMII_API_KEY', 'TERMII_SENDER_ID'];
const saved: Record<string, string | undefined> = {};
beforeAll(() => KEYS.forEach((k) => (saved[k] = process.env[k])));
afterAll(() => KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));
beforeEach(() => {
  KEYS.forEach((k) => delete process.env[k]);
  process.env.APP_ENV = 'production';
  post.mockReset();
});

describe('provider selection', () => {
  it('has no provider in production unless SMS_PROVIDER is set', () => {
    expect(resolveProvider()).toBeNull();
    expect(smsStatus().configured).toBe(false);
  });

  it('refuses the console provider outside development', () => {
    process.env.SMS_PROVIDER = 'console';
    process.env.APP_ENV = 'production';
    expect(resolveProvider()).toBeNull();
    process.env.APP_ENV = 'staging';
    expect(resolveProvider()).toBeNull();
    process.env.APP_ENV = 'development';
    expect(resolveProvider()?.name).toBe('console');
  });

  it('defaults to console in development', () => {
    process.env.APP_ENV = 'development';
    expect(resolveProvider()?.name).toBe('console');
  });

  it('reports missing credentials without leaking values', () => {
    process.env.SMS_PROVIDER = 'twilio';
    process.env.TWILIO_ACCOUNT_SID = 'ACxxxxxxxx';
    const status = smsStatus();
    expect(status.configured).toBe(false);
    expect(status.note).toContain('TWILIO_AUTH_TOKEN');
    expect(JSON.stringify(status)).not.toContain('ACxxxxxxxx');
  });

  it('send() throws SMS_NOT_CONFIGURED without a provider', async () => {
    await expect(smsService.send('+2347012345670', 'hi')).rejects.toMatchObject({ code: 'SMS_NOT_CONFIGURED' });
  });
});

describe('Twilio', () => {
  beforeEach(() => {
    process.env.SMS_PROVIDER = 'twilio';
    process.env.TWILIO_ACCOUNT_SID = 'AC123';
    process.env.TWILIO_AUTH_TOKEN = 'tok';
    process.env.TWILIO_FROM = '+15005550006';
  });

  it('posts a form-encoded message with basic auth', async () => {
    post.mockResolvedValue({ data: { sid: 'SM1' } });
    const res = await smsService.send('+2347012345670', 'Your code 123456');
    expect(res).toEqual({ provider: 'twilio', messageId: 'SM1' });
    const [url, body, opts] = post.mock.calls[0];
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
    expect(body).toContain('To=%2B2347012345670');
    expect(body).toContain('From=%2B15005550006');
    expect(opts.auth).toEqual({ username: 'AC123', password: 'tok' });
  });

  it('prefers a messaging service when configured', async () => {
    process.env.TWILIO_MESSAGING_SERVICE_SID = 'MG1';
    post.mockResolvedValue({ data: { sid: 'SM2' } });
    await smsService.send('+2347012345670', 'x');
    expect(post.mock.calls[0][1]).toContain('MessagingServiceSid=MG1');
    expect(post.mock.calls[0][1]).not.toContain('From=');
  });

  it('turns provider errors into SMS_DELIVERY_FAILED', async () => {
    post.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { status: 400, data: { code: 21608 } } }));
    await expect(smsService.send('+2347012345670', 'x')).rejects.toMatchObject({ code: 'SMS_DELIVERY_FAILED', provider: 'twilio' });
  });
});

describe("Africa's Talking", () => {
  beforeEach(() => {
    process.env.SMS_PROVIDER = 'africastalking';
    process.env.AT_USERNAME = 'sandbox';
    process.env.AT_API_KEY = 'key';
  });

  it('posts to the live endpoint with the apiKey header', async () => {
    post.mockResolvedValue({ data: { SMSMessageData: { Recipients: [{ status: 'Success', messageId: 'ATXid_1' }] } } });
    const res = await smsService.send('+237670000000', 'x');
    expect(res.messageId).toBe('ATXid_1');
    expect(post.mock.calls[0][0]).toBe('https://api.africastalking.com/version1/messaging');
    expect(post.mock.calls[0][2].headers.apiKey).toBe('key');
  });

  it('uses the sandbox host when AT_SANDBOX=true', async () => {
    process.env.AT_SANDBOX = 'true';
    post.mockResolvedValue({ data: { SMSMessageData: { Recipients: [{ status: 'Success', messageId: 'a' }] } } });
    await smsService.send('+237670000000', 'x');
    expect(post.mock.calls[0][0]).toContain('api.sandbox.africastalking.com');
  });

  it('detects a rejected recipient even though HTTP succeeded', async () => {
    post.mockResolvedValue({ data: { SMSMessageData: { Recipients: [{ status: 'InvalidPhoneNumber' }] } } });
    await expect(smsService.send('+237670000000', 'x')).rejects.toBeInstanceOf(SmsError);
  });
});

describe('Termii', () => {
  it('posts JSON with the number in international format without "+"', async () => {
    process.env.SMS_PROVIDER = 'termii';
    process.env.TERMII_API_KEY = 'tk';
    post.mockResolvedValue({ data: { message_id: 'm1' } });
    const res = await smsService.send('+2347012345670', 'x');
    expect(res.messageId).toBe('m1');
    expect(post.mock.calls[0][1]).toMatchObject({ to: '2347012345670', api_key: 'tk', type: 'plain' });
  });
});
