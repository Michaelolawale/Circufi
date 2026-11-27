/**
 * Authentication service: registration, one-time-password (OTP) challenges and JWT tokens.
 *
 * OTP design
 *  - challenges are stored in the database (hashed + salted), so they survive restarts,
 *    redeploys and scale-out. The previous in-memory Map was lost whenever the host
 *    process restarted, which made codes that *had* been "sent" impossible to verify.
 *  - delivery goes through smsService (Twilio / Africa's Talking / Termii), or through the
 *    secure test-OTP mechanism (development, or allow-listed numbers in staging).
 *  - per-number limits: resend cooldown, sends per hour and wrong attempts per code.
 *
 * Registration state
 *  - a user is created as `pending` and becomes `verified` after the first valid OTP.
 *  - registering again with a number that is still `pending` RESUMES the registration
 *    (updates name/email, sends a fresh code) instead of failing with "already exists".
 *  - only a `verified` number answers PHONE_NUMBER_ALREADY_EXISTS (409) and the user is
 *    pointed to the login screen.
 */

import jwt from 'jsonwebtoken';
import * as crypto from 'crypto';
import { OtpChallenge, User } from '../types';
import { firebaseService } from './firebaseService';
import { smsService, SmsError } from './smsService';
import { generateId } from '../utils/helpers';
import { ApiError } from '../middleware/errorHandler';
import { getAllowedPhonePatterns, getOtpConfig, getTestOtpConfig, isProduction } from '../config';
import { logger, maskPhone } from '../utils/logger';

type Purpose = 'register' | 'login';

interface SendOutcome {
  sent: boolean;
  reason?: 'cooldown' | 'hourly_limit';
  retryAfterSeconds?: number;
  delivery?: 'sms' | 'test';
}

const hashCode = (code: string, salt: string): string =>
  crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');

const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
};

class AuthService {
  private jwtExpiration = (process.env.JWT_EXPIRATION || '7d') as jwt.SignOptions['expiresIn'];

  /**
   * The signing secret is read lazily. In production the server refuses to sign
   * tokens with a missing secret instead of silently falling back to a default.
   */
  private get jwtSecret(): string {
    const secret = process.env.JWT_SECRET;
    if (secret) return secret;
    if (isProduction()) {
      throw new Error('JWT_SECRET must be set in production');
    }
    return 'dev-only-insecure-secret';
  }

  // ───────────────────────────── registration ─────────────────────────────

  async register(
    phoneNumber: string,
    displayName: string,
    email?: string
  ): Promise<{ userId: string; verificationRequired: boolean; resumed: boolean }> {
    if (!this.isValidPhoneNumber(phoneNumber)) {
      throw new Error('INVALID_PHONE_NUMBER');
    }

    let user = await firebaseService.getUserByPhone(phoneNumber);
    let resumed = false;

    if (user) {
      if (user.verificationStatus === 'verified') {
        logger.warn('auth.register.conflict', { phoneNumber, userId: user.id });
        throw new Error('PHONE_NUMBER_ALREADY_EXISTS');
      }
      // Registration that was never completed (no SMS received, tab closed, wrong code...):
      // let the person start over with the same number.
      resumed = true;
      await firebaseService.updateUser(user.id, { displayName, email, lastActive: Date.now() });
      user = { ...user, displayName, email };
      logger.info('auth.register.resumed', { phoneNumber, userId: user.id });
    } else {
      const candidateId = generateId();
      const owner = await firebaseService.claimPhone(phoneNumber, candidateId);

      if (owner !== candidateId) {
        // Another request registered this number a moment ago
        const other = await firebaseService.getUser(owner);
        if (!other) throw new Error('REGISTRATION_IN_PROGRESS');
        if (other.verificationStatus === 'verified') throw new Error('PHONE_NUMBER_ALREADY_EXISTS');
        resumed = true;
        user = other;
      } else {
        const newUser: User = {
          id: candidateId,
          phoneNumber,
          displayName,
          email,
          verificationStatus: 'pending',
          joinedAt: Date.now(),
          lastActive: Date.now(),
          reputation: { totalPayments: 0, onTimeRate: 0, totalDisbursed: 0, trustScore: 50, flags: [] },
          groupIds: [],
          adminGroupIds: [],
        };
        await firebaseService.createUser(candidateId, newUser);
        user = newUser;
        logger.info('auth.register.created', { phoneNumber, userId: candidateId });
      }
    }

    // A code already in flight (cooldown) is fine here: the person is routed to the code screen.
    // Any other outcome (SMS provider down, not configured, hourly cap) is reported to the caller.
    const outcome = await this.issueOtp(phoneNumber, 'register');
    if (!outcome.sent && outcome.reason === 'hourly_limit') {
      throw this.rateLimited(outcome);
    }

    return { userId: user.id, verificationRequired: true, resumed };
  }

  // ───────────────────────────── login / resend ─────────────────────────────

  /** Sends a login (or re-sends a registration) code to an existing account. */
  async requestLoginCode(phoneNumber: string): Promise<void> {
    if (!this.isValidPhoneNumber(phoneNumber)) {
      throw new Error('INVALID_PHONE_NUMBER');
    }
    const user = await firebaseService.getUserByPhone(phoneNumber);
    if (!user) {
      logger.warn('auth.login.unknown_number', { phoneNumber });
      throw new Error('USER_NOT_FOUND');
    }

    const purpose: Purpose = user.verificationStatus === 'verified' ? 'login' : 'register';
    const outcome = await this.issueOtp(phoneNumber, purpose);
    if (!outcome.sent) throw this.rateLimited(outcome);
  }

  /** Kept for backward compatibility with clients that still call POST /auth/resend. */
  async resendVerificationCode(phoneNumber: string): Promise<void> {
    return this.requestLoginCode(phoneNumber);
  }

  // ───────────────────────────── verification ─────────────────────────────

  async verify(phoneNumber: string, code: string): Promise<{ userId: string; token: string; user: User }> {
    const cfg = getOtpConfig();
    const challenge = await firebaseService.getOtpChallenge(phoneNumber);

    if (!challenge) {
      logger.warn('otp.verify.no_challenge', { phoneNumber });
      throw new Error('NO_VERIFICATION_CODE_SENT');
    }

    if (challenge.expiresAt < Date.now()) {
      await firebaseService.deleteOtpChallenge(phoneNumber);
      logger.warn('otp.verify.expired', { phoneNumber });
      throw new Error('VERIFICATION_CODE_EXPIRED');
    }

    if (challenge.attempts >= cfg.maxAttempts) {
      await firebaseService.deleteOtpChallenge(phoneNumber);
      logger.warn('otp.verify.locked', { phoneNumber });
      throw new Error('TOO_MANY_ATTEMPTS');
    }

    if (!safeEqual(hashCode(code, challenge.salt), challenge.codeHash)) {
      await firebaseService.saveOtpChallenge(phoneNumber, { ...challenge, attempts: challenge.attempts + 1 });
      logger.warn('otp.verify.invalid', { phoneNumber, attempt: challenge.attempts + 1, max: cfg.maxAttempts });
      throw new Error('INVALID_VERIFICATION_CODE');
    }

    const user = await firebaseService.getUserByPhone(phoneNumber);
    if (!user) {
      throw new Error('USER_NOT_FOUND');
    }

    const now = Date.now();
    await firebaseService.updateUser(user.id, { verificationStatus: 'verified', lastActive: now });
    await firebaseService.deleteOtpChallenge(phoneNumber);

    const verifiedUser: User = { ...user, verificationStatus: 'verified', lastActive: now };
    logger.info('otp.verify.success', { phoneNumber, userId: user.id, purpose: challenge.purpose });

    return { userId: user.id, token: this.generateToken(user.id), user: verifiedUser };
  }

  // ───────────────────────────── OTP issuing ─────────────────────────────

  /**
   * Creates a fresh code, stores its hash and delivers it.
   * Applies the cooldown / hourly limits. Throws ApiError when delivery is impossible.
   */
  private async issueOtp(phoneNumber: string, purpose: Purpose): Promise<SendOutcome> {
    const cfg = getOtpConfig();
    const now = Date.now();
    const existing = await firebaseService.getOtpChallenge(phoneNumber);

    let sendWindowStart = now;
    let sendCount = 0;
    if (existing) {
      const inWindow = now - existing.sendWindowStart < 60 * 60 * 1000;
      sendWindowStart = inWindow ? existing.sendWindowStart : now;
      sendCount = inWindow ? existing.sendCount : 0;

      const sinceLast = (now - existing.lastSentAt) / 1000;
      if (sinceLast < cfg.resendCooldownSec && existing.expiresAt > now) {
        const retryAfterSeconds = Math.ceil(cfg.resendCooldownSec - sinceLast);
        logger.info('otp.cooldown', { phoneNumber, retryAfterSeconds });
        return { sent: false, reason: 'cooldown', retryAfterSeconds };
      }
      if (sendCount >= cfg.maxSendsPerHour) {
        const retryAfterSeconds = Math.ceil((sendWindowStart + 60 * 60 * 1000 - now) / 1000);
        logger.warn('otp.hourly_limit', { phoneNumber, retryAfterSeconds });
        return { sent: false, reason: 'hourly_limit', retryAfterSeconds };
      }
    }

    const testOtp = getTestOtpConfig();
    const useTestCode = testOtp.active && (testOtp.phones.length === 0 || testOtp.phones.includes(phoneNumber));
    const code = useTestCode ? testOtp.code : this.generateCode(cfg.length);
    const delivery: 'sms' | 'test' = useTestCode ? 'test' : 'sms';

    const salt = crypto.randomBytes(8).toString('hex');
    const challenge: OtpChallenge = {
      codeHash: hashCode(code, salt),
      salt,
      purpose,
      expiresAt: now + cfg.ttlMs,
      attempts: 0,
      lastSentAt: now,
      sendWindowStart,
      sendCount: sendCount + 1,
      delivery,
    };

    // Save first, then deliver: if the SMS provider is slow the code is already verifiable.
    await firebaseService.saveOtpChallenge(phoneNumber, challenge);

    if (useTestCode) {
      logger.warn('otp.test_code_used', { phoneNumber, purpose });
      return { sent: true, delivery };
    }

    try {
      const minutes = Math.round(cfg.ttlMs / 60000);
      await smsService.send(
        phoneNumber,
        `Your CircuFi verification code is ${code}. It expires in ${minutes} minutes. Never share this code.`
      );
    } catch (err) {
      // Do not leave a code behind that nobody received
      await firebaseService.deleteOtpChallenge(phoneNumber);
      if (err instanceof SmsError && err.code === 'SMS_NOT_CONFIGURED') {
        logger.error('otp.sms_not_configured', { phoneNumber, hint: 'set SMS_PROVIDER and its credentials, or enable the staging test OTP' });
        throw new ApiError('SMS_NOT_CONFIGURED', 'SMS verification is not available right now. Please try again later.', 503);
      }
      throw new ApiError('SMS_DELIVERY_FAILED', 'We could not send the verification code. Please try again in a few minutes.', 502);
    }

    logger.info('otp.sent', { phoneNumber, purpose, delivery });
    return { sent: true, delivery };
  }

  private rateLimited(outcome: SendOutcome): ApiError {
    const wait = outcome.retryAfterSeconds ?? 60;
    const message =
      outcome.reason === 'hourly_limit'
        ? 'Too many codes requested for this number. Please try again later.'
        : `Please wait ${wait} seconds before requesting another code.`;
    return new ApiError('OTP_RATE_LIMITED', message, 429, { retryAfterSeconds: wait });
  }

  // ───────────────────────────── tokens & helpers ─────────────────────────────

  generateToken(userId: string): string {
    return jwt.sign({ userId }, this.jwtSecret, { expiresIn: this.jwtExpiration });
  }

  verifyToken(token: string): { userId: string } {
    try {
      return jwt.verify(token, this.jwtSecret) as { userId: string };
    } catch (error) {
      throw new Error('INVALID_TOKEN');
    }
  }

  private generateCode(length: number): string {
    return crypto.randomInt(0, 10 ** length).toString().padStart(length, '0');
  }

  private isValidPhoneNumber(phoneNumber: string): boolean {
    return getAllowedPhonePatterns().some((re) => re.test(phoneNumber));
  }
}

export const authService = new AuthService();
