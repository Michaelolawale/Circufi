/**
 * Chat/AI Assistant routes
 * POST /chat/message
 * GET /chat/sessions
 * GET /chat/sessions/:sessionId
 */

import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { AuthRequest, authMiddleware } from '../middleware/auth';
import { firebaseService } from '../services/firebaseService';
import { aiService, AiServiceError } from '../services/aiService';

const router = Router();

// Validation schemas
const sendMessageSchema = z.object({
  groupId: z.string().min(1, 'Group ID is required'),
  message: z.string().min(1, 'Message is required'),
  sessionId: z.string().optional(),
});

/**
 * POST /chat/message
 * Send a message and get AI response
 */
router.post('/message', authMiddleware, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const body = sendMessageSchema.parse(req.body);
    const userId = req.userId!;

    // Verify user is in the group
    const group = await firebaseService.getGroup(body.groupId);
    if (!group) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'GROUP_NOT_FOUND',
          message: 'Group not found',
          statusCode: 404,
        },
      });
    }

    if (!group.members[userId]) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'NOT_A_MEMBER',
          message: 'You are not a member of this group',
          statusCode: 403,
        },
      });
    }

    // Get or create chat session
    let session;

    try {
      if (body.sessionId) {
        session = await aiService.continueChat(userId, body.sessionId, body.message);
      } else {
        session = await aiService.chat(userId, body.groupId, body.message);
      }
    } catch (error) {
      // aiService already logged the provider-level cause (status code, hint) as `ai.failed`
      if (!(error instanceof AiServiceError)) {
        // Session / context errors (SESSION_NOT_FOUND, USER_OR_GROUP_NOT_FOUND...) keep their own status codes
        return next(error);
      }
      const notConfigured = error.code === 'AI_NOT_CONFIGURED';
      return res.status(503).json({
        success: false,
        error: {
          code: error.code,
          message: notConfigured
            ? 'The AI assistant is not configured on this server.'
            : 'The AI assistant is temporarily unavailable. Please try again in a moment.',
          statusCode: 503,
        },
      });
    }

    res.status(200).json({
      success: true,
      data: {
        sessionId: session.id,
        messages: session.messages,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: error.errors[0].message,
          statusCode: 400,
        },
      });
    }

    next(error);
  }
});

/**
 * GET /chat/sessions
 * Get list of user's chat sessions
 */
router.get('/sessions', authMiddleware, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.userId!;

    const { groupId } = req.query as { groupId?: string };

    const allSessions = await firebaseService.getUserChatSessions(userId);
    const sessions = groupId ? allSessions.filter((s) => s.groupId === groupId) : allSessions;

    res.status(200).json({
      success: true,
      data: {
        sessions: sessions.map((s) => ({
          id: s.id,
          groupId: s.groupId,
          messageCount: s.messages.length,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          lastMessage: s.messages.length > 0 ? s.messages[s.messages.length - 1].content : null,
        })),
        count: sessions.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /chat/sessions/:sessionId
 * Get full chat session with all messages
 */
router.get('/sessions/:sessionId', authMiddleware, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { sessionId } = req.params;
    const userId = req.userId!;

    const session = await firebaseService.getChatSession(userId, sessionId);

    if (!session) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'SESSION_NOT_FOUND',
          message: 'Chat session not found',
          statusCode: 404,
        },
      });
    }

    res.status(200).json({
      success: true,
      data: {
        id: session.id,
        groupId: session.groupId,
        messages: session.messages,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /chat/health
 * Check the configured AI provider (OpenAI or Ollama)
 */
router.get('/health', async (req: AuthRequest, res: Response) => {
  const info = aiService.describe();
  const result = await aiService.healthCheck();

  if (result.ok) {
    return res.status(200).json({
      success: true,
      data: { status: 'healthy', provider: info.provider, model: info.model },
    });
  }
  return res.status(503).json({
    success: false,
    error: {
      code: result.provider === 'none' ? 'AI_NOT_CONFIGURED' : 'AI_SERVICE_UNAVAILABLE',
      message: result.provider === 'none' ? 'No AI provider is configured' : `AI provider "${result.provider}" is not reachable`,
      detail: result.detail,
      statusCode: 503,
    },
  });
});

export default router;
