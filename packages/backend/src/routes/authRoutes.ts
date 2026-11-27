/**
 * Authentication routes
 * POST /auth/register   create (or resume) an account and send the first code
 * POST /auth/login      send a login code to an existing account
 * POST /auth/verify     check a code and return a JWT
 * POST /auth/resend     alias of /login, kept for older clients
 */

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authService } from '../services/authService';
import { firebaseService } from '../services/firebaseService';
import { rateLimit } from '../middleware/rateLimit';

// Per-IP guard on top of the per-number OTP limits stored in the database
const otpLimiter = rateLimit({ name: 'auth-otp', windowMs: 15 * 60 * 1000, max: 30 });
const verifyLimiter = rateLimit({ name: 'auth-verify', windowMs: 15 * 60 * 1000, max: 60 });

const router = Router();

// Validation schemas
const registerSchema = z.object({
  phoneNumber: z.string().min(1, 'Phone number is required'),
  displayName: z.string().min(1, 'Display name is required'),
  email: z.string().email('Invalid email format').optional(),
});

const verifySchema = z.object({
  phoneNumber: z.string().min(1, 'Phone number is required'),
  code: z.string().min(1, 'Verification code is required'),
});

const resendSchema = z.object({
  phoneNumber: z.string().min(1, 'Phone number is required'),
});

/**
 * POST /auth/register
 * Register a new user with phone number
 */
router.post('/register', otpLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = registerSchema.parse(req.body);

    const result = await authService.register(body.phoneNumber, body.displayName, body.email);

    return res.status(201).json({
      success: true,
      data: {
        userId: result.userId,
        verificationRequired: result.verificationRequired,
        resumed: result.resumed,
        message: result.resumed
          ? 'Registration resumed. A new verification code was sent to your phone.'
          : 'User registered. Verification code sent to phone.',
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

    return next(error);
  }
});

/**
 * POST /auth/verify
 * Verify phone number with OTP code
 */
router.post('/verify', verifyLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = verifySchema.parse(req.body);

    const result = await authService.verify(body.phoneNumber, body.code);

    return res.status(200).json({
      success: true,
      data: {
        userId: result.userId,
        token: result.token,
        user: {
          id: result.user.id,
          phoneNumber: result.user.phoneNumber,
          displayName: result.user.displayName,
          email: result.user.email,
          reputation: result.user.reputation,
        },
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

    return next(error);
  }
});

router.post('/resend', otpLimiter, sendLoginCode);
router.post('/login', otpLimiter, sendLoginCode);

/**
 * POST /auth/login  (and /auth/resend)
 * Send a one-time code to an existing account
 */
async function sendLoginCode(req: Request, res: Response, next: NextFunction) {
  try {
    const body = resendSchema.parse(req.body);

    await authService.requestLoginCode(body.phoneNumber);

    return res.status(200).json({
      success: true,
      data: {
        message: 'Verification code sent to phone.',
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

    return next(error);
  }
}

export default router;
