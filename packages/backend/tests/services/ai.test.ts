/**
 * AI provider selection and OpenAI / Ollama requests.
 */
import axios from 'axios';
import { resolveAiProvider } from '../../src/config';

jest.mock('axios', () => {
  const instance = { post: jest.fn(), get: jest.fn(), defaults: { baseURL: 'http://x' } };
  return { __esModule: true, default: { create: jest.fn(() => instance), post: jest.fn() }, __instance: instance };
});
jest.mock('../../src/services/firebaseService', () => {
  const { InMemoryFirebase } = require('../helpers/inMemoryFirebase');
  return { firebaseService: new InMemoryFirebase() };
});

import { aiService } from '../../src/services/aiService';
import { firebaseService } from '../../src/services/firebaseService';
const instance = (require('axios') as any).__instance;
const db = firebaseService as any;

const KEYS = ['APP_ENV', 'AI_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_TEMPERATURE', 'OLLAMA_API_URL'];
const saved: Record<string, string | undefined> = {};
beforeAll(() => KEYS.forEach((k) => (saved[k] = process.env[k])));
afterAll(() => KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));
beforeEach(() => {
  KEYS.forEach((k) => delete process.env[k]);
  instance.post.mockReset();
  instance.get.mockReset();
});

describe('resolveAiProvider', () => {
  it('auto: OpenAI as soon as OPENAI_API_KEY is set', () => {
    process.env.APP_ENV = 'production';
    process.env.OPENAI_API_KEY = 'sk-test';
    expect(resolveAiProvider()).toBe('openai');
  });

  it('auto in production without any key or Ollama URL: disabled (no localhost probing)', () => {
    process.env.APP_ENV = 'production';
    expect(resolveAiProvider()).toBe('none');
  });

  it('auto in production with OLLAMA_API_URL: ollama', () => {
    process.env.APP_ENV = 'production';
    process.env.OLLAMA_API_URL = 'http://ollama:11434';
    expect(resolveAiProvider()).toBe('ollama');
  });

  it('auto in development falls back to local Ollama', () => {
    process.env.APP_ENV = 'development';
    expect(resolveAiProvider()).toBe('ollama');
  });

  it('an explicit AI_PROVIDER always wins', () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.AI_PROVIDER = 'ollama';
    expect(resolveAiProvider()).toBe('ollama');
    process.env.AI_PROVIDER = 'none';
    expect(resolveAiProvider()).toBe('none');
  });
});

describe('chat through the configured provider', () => {
  async function seed() {
    db.reset();
    const user = { id: 'u1', phoneNumber: '+2347012345670', displayName: 'A', verificationStatus: 'verified', joinedAt: 1, lastActive: 1,
      reputation: { totalPayments: 1, onTimeRate: 100, totalDisbursed: 0, trustScore: 60, flags: [] }, groupIds: ['g1'], adminGroupIds: [] };
    await db.createUser('u1', user);
    await db.createGroup('g1', { id: 'g1', name: 'Test circle', admin: { userId: 'u1', name: 'A' }, members: { u1: { userId: 'u1' } },
      rotation: { currentBeneficiary: 'u1', order: ['u1'] }, rules: { nextPaymentDate: Date.now() }, stats: { healthScore: 80 } });
  }

  it('calls OpenAI chat/completions with a system prompt and the history', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'sk-test';
    await seed();
    instance.post.mockResolvedValue({ data: { choices: [{ message: { content: 'Hello from OpenAI' } }] } });

    const session = await aiService.chat('u1', 'g1', 'When is my next payment?');
    expect(session.messages.map((m) => m.content)).toEqual(['When is my next payment?', 'Hello from OpenAI']);

    const [path, body] = instance.post.mock.calls[0];
    expect(path).toBe('/chat/completions');
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[body.messages.length - 1]).toEqual({ role: 'user', content: 'When is my next payment?' });
    expect(body.temperature).toBeUndefined(); // opt-in only, newer models reject it
  });

  it('sends temperature only when OPENAI_TEMPERATURE is set', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.OPENAI_TEMPERATURE = '0.3';
    await seed();
    instance.post.mockResolvedValue({ data: { choices: [{ message: { content: 'ok' } }] } });
    await aiService.chat('u1', 'g1', 'hi');
    expect(instance.post.mock.calls[0][1].temperature).toBe(0.3);
  });

  it('calls Ollama /api/chat when selected', async () => {
    process.env.AI_PROVIDER = 'ollama';
    await seed();
    instance.post.mockResolvedValue({ data: { message: { content: 'Hello from Ollama' } } });
    const session = await aiService.chat('u1', 'g1', 'hi');
    expect(session.messages[1].content).toBe('Hello from Ollama');
    expect(instance.post.mock.calls[0][0]).toBe('/api/chat');
  });

  it('AI_NOT_CONFIGURED when no provider is available (nothing is called)', async () => {
    process.env.AI_PROVIDER = 'none';
    await seed();
    await expect(aiService.chat('u1', 'g1', 'hi')).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED' });
    expect(instance.post).not.toHaveBeenCalled();
  });

  it('maps provider HTTP errors to AI_SERVICE_ERROR', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'sk-bad';
    await seed();
    instance.post.mockRejectedValue(Object.assign(new Error('401'), { response: { status: 401 } }));
    await expect(aiService.chat('u1', 'g1', 'hi')).rejects.toMatchObject({ code: 'AI_SERVICE_ERROR' });
  });

  it('describe() and healthCheck() never expose the key', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_API_KEY = 'sk-very-secret';
    instance.get.mockResolvedValue({ status: 200 });
    const info = aiService.describe();
    const health = await aiService.healthCheck();
    expect(health.ok).toBe(true);
    expect(JSON.stringify({ info, health })).not.toContain('sk-very-secret');
  });
});
