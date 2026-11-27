# @circufi/backend

Express + TypeScript REST API for CircuFi. See the [root README](../../README.md) for the product overview, configuration reference and the full endpoint list.

```bash
cp .env.example .env     # Firebase credentials, JWT secret, CORS origin
npm run dev              # ts-node on http://localhost:5000
npm test                 # Jest + Supertest, no Firebase needed
npm run build && npm start
```

| Path | Role |
|---|---|
| `src/app.ts` | Express app: request logger, CORS, JSON parsing, route mounting under `/api/v1`, `/health` diagnostics, error handling |
| `src/index.ts` | HTTP server, start-up configuration report, one AI-provider probe, graceful shutdown |
| `src/config/index.ts` | Stage (`APP_ENV`), OTP limits, test-OTP rules, AI provider resolution |
| `src/routes/` | One router per resource (auth, users, groups, contributions, reputation, chat, notifications) |
| `src/services/firebaseService.ts` | All Realtime Database access; initialised lazily on first use |
| `src/services/authService.ts` | Registration state, OTP issue / verify (hashed, persistent, rate-limited), JWT |
| `src/services/smsService.ts` | SMS providers: Twilio, Africa's Talking, Termii, console (dev) |
| `src/services/reputationService.ts` | Trust score, circle health, reputation events |
| `src/services/aiService.ts` | Context-aware chat on top of OpenAI or Ollama |
| `src/middleware/requestLogger.ts`, `rateLimit.ts` | Access log + request id; per-IP limiter |
| `src/utils/logger.ts` | Structured logger (masking, redaction) |
| `tests/helpers/inMemoryFirebase.ts` | In-memory stand-in for the database layer used by the API tests |
