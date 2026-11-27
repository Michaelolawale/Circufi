/**
 * Main Express server application
 */

import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import 'dotenv/config';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { getAppEnv, getTestOtpConfig, config } from './config';
import { smsStatus } from './services/smsService';
import { aiService } from './services/aiService';
import authRoutes from './routes/authRoutes';
import userRoutes from './routes/userRoutes';
import groupRoutes from './routes/groupRoutes';
import contributionRoutes from './routes/contributionRoutes';
import reputationRoutes from './routes/reputationRoutes';
import chatRoutes from './routes/chatRoutes';
import notificationRoutes from './routes/notificationRoutes';

const app: Express = express();

// Render (and most PaaS) terminate TLS in a proxy: trust it so req.ip is the real client address
app.set('trust proxy', 1);

// Middleware
app.use(requestLogger);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// CORS
app.use(
  cors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    credentials: true,
  })
);

// Health check endpoint
app.get('/health', (req: Request, res: Response) => {
  const sms = smsStatus();
  const testOtp = getTestOtpConfig();
  res.status(200).json({
    success: true,
    data: {
      message: 'Server is running',
      timestamp: new Date().toISOString(),
      version: config.version(),
      environment: getAppEnv(),
      // Non-secret deployment diagnostics: lets you confirm the OTP and AI setup of a deployed instance
      services: {
        sms: { provider: sms.provider, configured: sms.configured, note: sms.note },
        testOtp: { active: testOtp.active, restrictedToAllowList: testOtp.phones.length > 0, refused: testOtp.refusedReason },
        ai: aiService.describe(),
      },
    },
  });
});

// API version endpoint
app.get('/api/version', (req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    data: {
      version: config.version(),
      name: 'CircuFi Backend',
      description: 'AI-Powered Trust Infrastructure for Cooperative Savings',
    },
  });
});

// Mount routes
const apiVersion = process.env.API_VERSION || 'v1';
const baseUrl = `/api/${apiVersion}`;

app.use(`${baseUrl}/auth`, authRoutes);
app.use(`${baseUrl}/users`, userRoutes);
app.use(`${baseUrl}/groups`, groupRoutes);
app.use(`${baseUrl}/contributions`, contributionRoutes);
app.use(`${baseUrl}/reputation`, reputationRoutes);
app.use(`${baseUrl}/chat`, chatRoutes);
app.use(`${baseUrl}/notifications`, notificationRoutes);

// 404 handler
app.use(notFoundHandler);

// Error handler (must be last)
app.use(errorHandler);

export default app;
