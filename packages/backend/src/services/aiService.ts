/**
 * AI assistant service.
 *
 * Conversation / context logic is provider-independent; the language model is reached
 * through a small provider interface:
 *   - OpenAI  (AI_PROVIDER=openai, or auto when OPENAI_API_KEY is set)
 *   - Ollama  (AI_PROVIDER=ollama, or auto when OLLAMA_API_URL is set / outside production)
 *   - none    (AI_PROVIDER=none): the assistant answers 503 AI_NOT_CONFIGURED, nothing else is affected
 */

import axios, { AxiosInstance } from 'axios';
import { ChatSession } from '../types';
import { firebaseService } from './firebaseService';
import { generateId } from '../utils/helpers';
import { AiProviderName, resolveAiProvider } from '../config';
import { logger, errorToObject } from '../utils/logger';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export class AiServiceError extends Error {
  constructor(public code: 'AI_NOT_CONFIGURED' | 'AI_SERVICE_ERROR', message: string) {
    super(message);
    this.name = 'AiServiceError';
  }
}

interface LlmProvider {
  name: AiProviderName;
  model: string;
  complete(system: string, history: ChatMessage[]): Promise<string>;
  health(): Promise<{ ok: boolean; detail?: string }>;
}

class OpenAIProvider implements LlmProvider {
  name: AiProviderName = 'openai';
  model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      timeout: parseInt(process.env.OPENAI_TIMEOUT_MS || '30000', 10),
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY || ''}` },
    });
  }

  async complete(system: string, history: ChatMessage[]): Promise<string> {
    if (!process.env.OPENAI_API_KEY) {
      throw new AiServiceError('AI_NOT_CONFIGURED', 'OPENAI_API_KEY is not set');
    }
    const body: Record<string, unknown> = {
      model: this.model,
      messages: [{ role: 'system', content: system }, ...history],
    };
    // Optional: some newer models only accept their default sampling settings, so these are opt-in
    if (process.env.OPENAI_TEMPERATURE) body.temperature = parseFloat(process.env.OPENAI_TEMPERATURE);
    if (process.env.OPENAI_MAX_TOKENS) body.max_completion_tokens = parseInt(process.env.OPENAI_MAX_TOKENS, 10);

    const res = await this.client.post('/chat/completions', body);
    const text = res.data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('OpenAI returned an empty completion');
    return text;
  }

  async health(): Promise<{ ok: boolean; detail?: string }> {
    if (!process.env.OPENAI_API_KEY) return { ok: false, detail: 'OPENAI_API_KEY is not set' };
    try {
      await this.client.get(`/models/${encodeURIComponent(this.model)}`);
      return { ok: true };
    } catch (err) {
      const status = (err as any)?.response?.status;
      return { ok: false, detail: status ? `OpenAI answered HTTP ${status}` : (err as any)?.code || 'unreachable' };
    }
  }
}

class OllamaProvider implements LlmProvider {
  name: AiProviderName = 'ollama';
  model = process.env.OLLAMA_MODEL || 'mistral';
  private client: AxiosInstance;
  private temperature = parseFloat(process.env.OLLAMA_TEMPERATURE || '0.7');

  constructor() {
    this.client = axios.create({
      baseURL: process.env.OLLAMA_API_URL || 'http://localhost:11434',
      timeout: parseInt(process.env.OLLAMA_TIMEOUT_MS || '60000', 10), // local models can be slow
    });
  }

  async complete(system: string, history: ChatMessage[]): Promise<string> {
    const res = await this.client.post('/api/chat', {
      model: this.model,
      messages: [{ role: 'system', content: system }, ...history],
      options: { temperature: this.temperature },
      stream: false,
    });
    const text = res.data?.message?.content;
    if (!text) throw new Error('Ollama returned an empty response');
    return text;
  }

  async health(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const res = await this.client.get('/api/tags');
      return { ok: res.status === 200 };
    } catch (err) {
      return { ok: false, detail: (err as any)?.code || 'unreachable' };
    }
  }

  get baseUrl(): string {
    return this.client.defaults.baseURL || '';
  }
}

/** The provider is resolved per call so configuration changes never need a code change. */
function getProvider(): LlmProvider | null {
  const name = resolveAiProvider();
  if (name === 'openai') return new OpenAIProvider();
  if (name === 'ollama') return new OllamaProvider();
  return null;
}

class AIService {
  /**
   * Process a user message and get AI response
   */
  async processMessage(
    userId: string,
    groupId: string,
    message: string,
    sessionId?: string
  ): Promise<ChatSession> {
    // Get or create session
    let session: ChatSession;
    const isNewSession = !sessionId;

    if (sessionId) {
      const existingSession = await firebaseService.getChatSession(userId, sessionId);
      if (!existingSession) {
        throw new Error('SESSION_NOT_FOUND');
      }
      session = existingSession;
    } else {
      session = this.createNewSession(userId, groupId);
    }

    // Get context
    const context = await this.buildContext(userId, groupId);

    // Add user message to session
    session.messages.push({
      id: generateId(),
      role: 'user',
      content: message,
      timestamp: Date.now(),
    });

    // Generate AI response
    const systemPrompt = this.buildSystemPrompt(context);
    const response = await this.generateResponse(systemPrompt, session.messages);

    // Add assistant response to session
    session.messages.push({
      id: generateId(),
      role: 'assistant',
      content: response,
      timestamp: Date.now(),
    });

    // Save the session. A new session must be created in full (groupId, userId, ...),
    // otherwise a partial `update()` would leave an orphan node that cannot be continued.
    session.updatedAt = Date.now();
    session.context = {
      currentBeneficiary: context.currentBeneficiaryName,
      nextPaymentDate: context.nextPaymentDate,
      myPaymentStatus: context.myPaymentStatus,
    };
    if (isNewSession) {
      await firebaseService.createChatSession(userId, session);
    } else {
      await firebaseService.updateChatSession(userId, session.id, {
        messages: session.messages,
        context: session.context,
        updatedAt: session.updatedAt,
      });
    }

    return session;
  }

  /**
   * Generate a response with the configured provider
   */
  private async generateResponse(systemPrompt: string, conversationHistory: ChatMessage[]): Promise<string> {
    const provider = getProvider();
    if (!provider) {
      throw new AiServiceError('AI_NOT_CONFIGURED', 'No AI provider is configured (set OPENAI_API_KEY or OLLAMA_API_URL)');
    }

    // `conversationHistory` already ends with the user's latest message, so it is not appended twice.
    const recentHistory = conversationHistory.slice(-10).map((m) => ({ role: m.role, content: m.content }));
    const started = Date.now();

    try {
      const text = await provider.complete(systemPrompt, recentHistory);
      logger.info('ai.completion', { provider: provider.name, model: provider.model, ms: Date.now() - started });
      return text;
    } catch (error) {
      if (error instanceof AiServiceError) throw error;
      const status = (error as any)?.response?.status;
      logger.error('ai.failed', {
        provider: provider.name,
        model: provider.model,
        ms: Date.now() - started,
        ...errorToObject(error),
        hint:
          status === 401 ? 'check the API key'
          : status === 429 ? 'rate limit or quota exceeded at the provider'
          : status === 404 ? 'check the model name'
          : undefined,
      });
      throw new AiServiceError('AI_SERVICE_ERROR', 'The AI provider did not answer');
    }
  }

  /**
   * Build system prompt with context
   */
  private buildSystemPrompt(context: any): string {
    return `You are a helpful assistant for CircuFi, a platform for rotating savings circles (ajo / osusu / esusu).

User Information:
- Trust Score: ${context.trustScore}/100
- Total Payments: ${context.totalPayments}
- On-Time Payment Rate: ${context.onTimeRate}%
- Total Disbursed: ${context.totalDisbursed}

Current Group:
- Name: ${context.groupName}
- Current Beneficiary: ${context.currentBeneficiaryName}
- Next Payment Date: ${new Date(context.nextPaymentDate).toLocaleDateString()}
- Your Payment Status: ${context.myPaymentStatus}
- Member Count: ${context.memberCount}
- Group Health Score: ${context.groupHealthScore}/100

Important Guidelines:
1. Provide friendly, clear responses
2. Be specific when answering about payment schedules
3. Do NOT provide financial advice or investment recommendations
4. Do NOT store or share sensitive financial data
5. Always encourage on-time payments and cooperation
6. If asked about untrusted members, focus on facts from their payment history
7. Suggest contacting the group admin for policy or rule changes

Respond naturally to questions about the group, payment status, member reliability, and general guidance.`;
  }

  /**
   * Build context from user and group data
   */
  private async buildContext(
    userId: string,
    groupId: string
  ): Promise<Record<string, any>> {
    const user = await firebaseService.getUser(userId);
    const group = await firebaseService.getGroup(groupId);

    if (!user || !group) {
      throw new Error('USER_OR_GROUP_NOT_FOUND');
    }

    // Get user's payment status
    const userContributions = await firebaseService.getUserContributions(
      groupId,
      userId
    );
    const hasContributedThisCycle = userContributions.some(
      (c) =>
        c.status === 'completed' &&
        c.actualDate > Date.now() - 7 * 24 * 60 * 60 * 1000
    ); // Last 7 days

    const myPaymentStatus = hasContributedThisCycle ? 'Paid' : 'Awaiting payment';

    // Get current beneficiary name
    const currentBeneficiary = await firebaseService.getUser(
      group.rotation.currentBeneficiary
    );

    return {
      trustScore: user.reputation.trustScore,
      totalPayments: user.reputation.totalPayments,
      onTimeRate: user.reputation.onTimeRate,
      totalDisbursed: user.reputation.totalDisbursed,
      groupName: group.name,
      currentBeneficiaryName: currentBeneficiary?.displayName || 'Unknown',
      nextPaymentDate: group.rules.nextPaymentDate,
      myPaymentStatus,
      memberCount: Object.keys(group.members).length,
      groupHealthScore: group.stats.healthScore,
    };
  }

  /**
   * Create a new chat session
   */
  private createNewSession(userId: string, groupId: string): ChatSession {
    return {
      id: generateId(),
      userId,
      groupId,
      messages: [],
      context: {
        currentBeneficiary: '',
        nextPaymentDate: 0,
        myPaymentStatus: '',
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  /** Non-secret description of the active provider (used by /chat/health, /health and the start-up banner). */
  describe(): { provider: AiProviderName; model?: string; endpoint?: string } {
    const p = getProvider();
    if (!p) return { provider: 'none' };
    return {
      provider: p.name,
      model: p.model,
      endpoint: p instanceof OllamaProvider ? p.baseUrl : undefined,
    };
  }

  /** Live check of the provider (one short request, short error message, never a stack dump). */
  async healthCheck(): Promise<{ ok: boolean; provider: AiProviderName; model?: string; detail?: string }> {
    const p = getProvider();
    if (!p) return { ok: false, provider: 'none', detail: 'AI provider not configured' };
    const result = await p.health();
    return { ...result, provider: p.name, model: p.model };
  }

  /**
   * Generate response with conversation context
   */
  async chat(userId: string, groupId: string, message: string): Promise<ChatSession> {
    return this.processMessage(userId, groupId, message);
  }

  /**
   * Continue existing chat session
   */
  async continueChat(userId: string, sessionId: string, message: string): Promise<ChatSession> {
    const session = await firebaseService.getChatSession(userId, sessionId);
    if (!session) {
      throw new Error('SESSION_NOT_FOUND');
    }

    return this.processMessage(userId, session.groupId, message, sessionId);
  }
}

export const aiService = new AIService();
