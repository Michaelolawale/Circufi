import { logger, maskPhone, errorToObject } from '../../src/utils/logger';

describe('logger', () => {
  let out: string[];
  beforeEach(() => {
    out = [];
    process.env.LOG_LEVEL = 'debug';
    process.env.LOG_FORMAT = 'json';
    jest.spyOn(process.stdout, 'write').mockImplementation((c: any) => (out.push(String(c)), true));
    jest.spyOn(process.stderr, 'write').mockImplementation((c: any) => (out.push(String(c)), true));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env.LOG_LEVEL = 'silent';
    delete process.env.LOG_FORMAT;
  });

  it('masks phone numbers', () => {
    expect(maskPhone('+2347012345670')).toBe('+2347******670');
    expect(maskPhone('')).toBe('');
  });

  it('writes one JSON line with timestamp, level and event', () => {
    logger.info('otp.sent', { phoneNumber: '+2347012345670', purpose: 'login' });
    const line = JSON.parse(out[0]);
    expect(line).toMatchObject({ level: 'info', event: 'otp.sent', purpose: 'login', phoneNumber: '+2347******670' });
    expect(new Date(line.ts).getTime()).not.toBeNaN();
  });

  it('redacts secrets but keeps error codes readable', () => {
    logger.error('x', { token: 'abc', apiKey: 'k', authorization: 'Bearer z', code: 'ECONNREFUSED' });
    const line = JSON.parse(out[0]);
    expect(line.token).toBe('[redacted]');
    expect(line.apiKey).toBe('[redacted]');
    expect(line.authorization).toBe('[redacted]');
    expect(line.code).toBe('ECONNREFUSED');
  });

  it('respects the log level', () => {
    process.env.LOG_LEVEL = 'warn';
    logger.info('hidden');
    logger.warn('shown');
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]).event).toBe('shown');
  });

  it('summarises an Axios-style error without dumping the request', () => {
    const err: any = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), {
      code: 'ECONNREFUSED',
      config: { baseURL: 'http://localhost:11434', url: '/api/chat', headers: { Authorization: 'secret' } },
    });
    const o = errorToObject(err);
    expect(o).toMatchObject({ code: 'ECONNREFUSED', url: 'http://localhost:11434/api/chat' });
    expect(JSON.stringify(o)).not.toContain('secret');
  });
});
