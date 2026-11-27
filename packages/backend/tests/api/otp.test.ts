/**
 * OTP / SMS behaviour: persistence, hashing, limits, provider failures, staging test OTP.
 */
import request from 'supertest';

jest.mock('../../src/services/firebaseService', () => {
  const { InMemoryFirebase } = require('../helpers/inMemoryFirebase');
  return { firebaseService: new InMemoryFirebase() };
});

import app from '../../src/app';
import { firebaseService } from '../../src/services/firebaseService';
import { smsService, SmsError } from '../../src/services/smsService';

const db = firebaseService as any;
const PHONE = '+2347012345670';
const ENV_KEYS = ['APP_ENV', 'NODE_ENV', 'SMS_PROVIDER', 'TEST_OTP_ENABLED', 'TEST_OTP_CODE', 'TEST_OTP_PHONES', 'OTP_RESEND_COOLDOWN_SEC', 'OTP_MAX_SENDS_PER_HOUR', 'JWT_SECRET'];
const saved: Record<string, string | undefined> = {};

let sent: { to: string; message: string }[] = [];
let sendSpy: jest.SpyInstance;

const lastCode = () => /(\d{6})/.exec(sent[sent.length - 1].message)![1];

beforeAll(() => ENV_KEYS.forEach((k) => (saved[k] = process.env[k])));
afterAll(() => ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

beforeEach(() => {
  db.reset();
  sent = [];
  // Behave like a deployed instance: staging stage, a configured provider, no test OTP
  process.env.APP_ENV = 'staging';
  process.env.SMS_PROVIDER = 'twilio';
  process.env.JWT_SECRET = 'test-secret';
  delete process.env.TEST_OTP_ENABLED;
  delete process.env.TEST_OTP_CODE;
  delete process.env.TEST_OTP_PHONES;
  process.env.OTP_RESEND_COOLDOWN_SEC = '0';
  delete process.env.OTP_MAX_SENDS_PER_HOUR;
  sendSpy = jest.spyOn(smsService, 'send').mockImplementation(async (to, message) => {
    sent.push({ to, message });
    return { provider: 'twilio', messageId: 'SM123' };
  });
  jest.spyOn(smsService, 'isConfigured').mockReturnValue(true);
});

afterEach(() => jest.restoreAllMocks());

const register = (phone = PHONE, name = 'Amina') =>
  request(app).post('/api/v1/auth/register').send({ phoneNumber: phone, displayName: name });

describe('OTP delivery', () => {
  it('sends a random 6-digit code through the SMS provider (not a fixed code)', async () => {
    await register().expect(201);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(PHONE);
    expect(sent[0].message).toMatch(/CircuFi verification code is \d{6}/);
  });

  it('stores only a salted hash of the code, never the code itself', async () => {
    await register().expect(201);
    const challenge = await db.getOtpChallenge(PHONE);
    expect(challenge.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(challenge)).not.toContain(lastCode());
    expect(challenge.delivery).toBe('sms');
  });

  it('verifies the code that was actually sent, and only once', async () => {
    await register().expect(201);
    const code = lastCode();
    await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code }).expect(200);
    const again = await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('NO_VERIFICATION_CODE_SENT');
  });

  it('rejects a code that was never sent', async () => {
    await register().expect(201);
    const wrong = lastCode() === '000000' ? '111111' : '000000';
    const res = await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: wrong });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_VERIFICATION_CODE');
  });

  it('rejects an expired code', async () => {
    await register().expect(201);
    const challenge = await db.getOtpChallenge(PHONE);
    await db.saveOtpChallenge(PHONE, { ...challenge, expiresAt: Date.now() - 1000 });
    const res = await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: lastCode() });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VERIFICATION_CODE_EXPIRED');
  });

  it('a new code invalidates the previous one', async () => {
    await register().expect(201);
    const first = lastCode();
    await request(app).post('/api/v1/auth/login').send({ phoneNumber: PHONE }).expect(200);
    const second = lastCode();
    if (first !== second) {
      const old = await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: first });
      expect(old.status).toBe(400);
    }
    await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: second }).expect(200);
  });
});

describe('Registration state', () => {
  it('registering again before verifying resumes the same account and sends a new code', async () => {
    const a = await register().expect(201);
    const b = await register(PHONE, 'Amina B.').expect(201);
    expect(b.body.data.userId).toBe(a.body.data.userId);
    expect(b.body.data.resumed).toBe(true);
    expect(sent).toHaveLength(2);
    await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: lastCode() }).expect(200);
  });

  it('two simultaneous registrations of one number create ONE account', async () => {
    const [a, b] = await Promise.all([register(), register()]);
    expect([a.status, b.status].every((s) => s === 201 || s === 409)).toBe(true);
    expect(db.users.size).toBe(1);
  });

  it('rejects numbers outside +234 / +237', async () => {
    const res = await register('+14155550123');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PHONE_NUMBER');
    expect(res.body.error.message).toMatch(/\+234/);
  });
});

describe('Limits', () => {
  it('enforces the resend cooldown on login requests', async () => {
    process.env.OTP_RESEND_COOLDOWN_SEC = '60';
    await register().expect(201);
    await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: lastCode() }).expect(200);
    await request(app).post('/api/v1/auth/login').send({ phoneNumber: PHONE }).expect(200);
    const res = await request(app).post('/api/v1/auth/login').send({ phoneNumber: PHONE });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('OTP_RATE_LIMITED');
    expect(res.body.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.headers['retry-after']).toBeDefined();
  });

  it('a quick re-submit of the sign-up form does not fail while a code is already on its way', async () => {
    process.env.OTP_RESEND_COOLDOWN_SEC = '60';
    await register().expect(201);
    const again = await register();
    expect(again.status).toBe(201);
    expect(sent).toHaveLength(1); // no second SMS was sent
  });

  it('caps the number of codes per number per hour', async () => {
    process.env.OTP_MAX_SENDS_PER_HOUR = '2';
    await register().expect(201);
    await request(app).post('/api/v1/auth/login').send({ phoneNumber: PHONE }).expect(200);
    const res = await request(app).post('/api/v1/auth/login').send({ phoneNumber: PHONE });
    expect(res.status).toBe(429);
    expect(sent).toHaveLength(2);
  });
});

describe('Provider failures are reported, never hidden', () => {
  it('answers 502 SMS_DELIVERY_FAILED and leaves no usable code behind', async () => {
    sendSpy.mockRejectedValueOnce(new SmsError('SMS_DELIVERY_FAILED', 'boom', 'twilio'));
    const res = await register();
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('SMS_DELIVERY_FAILED');
    expect(await db.getOtpChallenge(PHONE)).toBeNull();

    // ...and the person can simply try again with the same number
    const retry = await register();
    expect(retry.status).toBe(201);
    expect(retry.body.data.resumed).toBe(true);
  });

  it('answers 503 SMS_NOT_CONFIGURED when there is no provider and no test OTP', async () => {
    sendSpy.mockRejectedValueOnce(new SmsError('SMS_NOT_CONFIGURED', 'none'));
    const res = await register();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SMS_NOT_CONFIGURED');
  });
});

describe('Staging test OTP (no SMS provider needed)', () => {
  beforeEach(() => {
    process.env.TEST_OTP_ENABLED = 'true';
    process.env.TEST_OTP_CODE = '482913';
    process.env.TEST_OTP_PHONES = PHONE;
  });

  it('works for an allow-listed number without calling the SMS provider', async () => {
    await register().expect(201);
    expect(sent).toHaveLength(0);
    const res = await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: '482913' });
    expect(res.status).toBe(200);
  });

  it('does NOT apply to numbers that are not on the allow-list', async () => {
    await register('+2348012345678').expect(201);
    expect(sent).toHaveLength(1); // a real SMS was requested
    const res = await request(app).post('/api/v1/auth/verify').send({ phoneNumber: '+2348012345678', code: '482913' });
    expect(res.status).toBe(400);
  });

  it('is refused in staging without an allow-list or without a 6-digit code', async () => {
    process.env.TEST_OTP_PHONES = '';
    await register().expect(201);
    expect(sent).toHaveLength(1);

    db.reset();
    sent = [];
    process.env.TEST_OTP_PHONES = PHONE;
    process.env.TEST_OTP_CODE = '123';
    await register().expect(201);
    expect(sent).toHaveLength(1);
  });

  it('is NEVER active in production, whatever the variables say', async () => {
    process.env.APP_ENV = 'production';
    await register().expect(201);
    expect(sent).toHaveLength(1);
    const res = await request(app).post('/api/v1/auth/verify').send({ phoneNumber: PHONE, code: '482913' });
    expect(res.status).toBe(400);
  });
});

describe('GET /health diagnostics', () => {
  it('reports the SMS / test-OTP / AI setup without exposing secrets', async () => {
    process.env.SMS_PROVIDER = 'twilio';
    process.env.TWILIO_AUTH_TOKEN = 'super-secret-token';
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.data.services.sms.provider).toBe('twilio');
    expect(res.body.data.services.testOtp).toBeDefined();
    expect(res.body.data.services.ai).toBeDefined();
    expect(JSON.stringify(res.body)).not.toContain('super-secret-token');
    delete process.env.TWILIO_AUTH_TOKEN;
  });
});
