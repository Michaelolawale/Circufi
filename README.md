# CircuFi

**Digital rotating-savings circles (ajo / osusu / esusu / tontine) with a transparent ledger, trust scoring and an AI assistant.**

CircuFi replaces the notebook and the WhatsApp screenshots of a traditional savings circle with a shared, auditable record: who paid, when, how reliably, and whose turn it is to receive the pot. It does **not** move money — members pay each other as they always have (bank transfer, mobile money, cash) and log the payment in CircuFi, where the circle admin confirms it.

![Node](https://img.shields.io/badge/node-%3E%3D20.9-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=next.js)
![Express](https://img.shields.io/badge/Express-4-404040?logo=express)
![Version](https://img.shields.io/badge/release-v1.1.0-00A07A)
![Tests](https://img.shields.io/badge/backend%20tests-92%20passing-brightgreen)

---

## Contents

- [How it works](#how-it-works)
- [Features](#features)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [One-time codes (OTP) and SMS](#one-time-codes-otp-and-sms)
- [AI assistant (OpenAI or Ollama)](#ai-assistant-openai-or-ollama)
- [Logging and diagnostics](#logging-and-diagnostics)
- [API overview](#api-overview)
- [Scoring model](#scoring-model)
- [Testing and quality](#testing-and-quality)
- [Deployment](#deployment)
- [Security notes](#security-notes)
- [Troubleshooting](#troubleshooting)
- [Known limitations and roadmap](#known-limitations-and-roadmap)

## How it works

1. A user **signs up** with a phone number (Nigeria `+234` or Cameroon `+237`) and confirms it with a one-time code.
2. They **create a circle** (contribution amount, frequency, member limit) and receive an **invite code** such as `OSU-4X7K`. Others join with that code, or the admin adds them by phone number.
3. Members are placed in a **rotation order**. In every round one member is the *beneficiary* and all others pay the fixed contribution to them outside the app.
4. Each payer **logs the payment**. The admin **confirms** it. Confirmation records a reputation event (on time / late), updates the payer's trust score and refreshes the circle's health score.
5. When the round is complete the admin **advances the rotation**; after the last member a cycle is completed and the next one starts.
6. Members can ask the **AI assistant** questions about their circle (next payout, own payment status, trust score).

## Features

| Area | What you get |
|---|---|
| Accounts | Phone + SMS one-time-code sign-up and login (Twilio, Africa's Talking or Termii), resumable registration, rate-limited codes, JWT sessions, profile editing |
| Circles | Create, invite by code or phone, member limits, minimum trust score, remove members |
| Ledger | Contribution logging, admin confirmation, on-time / late detection, per-user and per-circle history |
| Rotation | Ordered beneficiaries, current / next payout, advance round, cycle counter |
| Reputation | Trust score (0–100), on-time rate, reputation event log, flags |
| Circle health | Health score, completion and on-time rates, trend, risk flags, recommendations |
| Notifications | Member joined, payment logged, payment confirmed |
| AI assistant | Context-aware chat per circle, running on [OpenAI](https://platform.openai.com) or a local LLM through [Ollama](https://ollama.com) |

## Architecture

```mermaid
flowchart LR
    U[Browser / phone] -->|HTTPS| W[Next.js 16 frontend]
    W -->|REST + JWT| A[Express API]
    A --> F[(Firebase Realtime Database)]
    A -->|OTP text messages| S[SMS provider<br/>Twilio / Africa's Talking / Termii]
    A -.->|chat completions| O[OpenAI or Ollama]
    A -->|JSON logs| L[(stdout / Render logs)]
```

- **Frontend** – Next.js App Router, React 19, Tailwind CSS 4, Zustand (persisted auth store), Axios.
- **Backend** – Express 4, TypeScript, Zod request validation, JWT auth, Firebase Admin SDK.
- **Data** – Firebase Realtime Database (`users`, `groups`, `contributions`, `reputationEvents`, `notifications`, `chatSessions`).
- **SMS** – pluggable provider layer (`smsService`); one-time codes are stored hashed in the database.
- **AI** – OpenAI (default model `gpt-4o-mini`) or Ollama; optional, the rest of the app works without it.

## Repository layout

```
circufi/
├─ packages/
│  ├─ backend/            Express API  (@circufi/backend)
│  │  ├─ src/routes/      auth, users, groups, contributions, reputation, chat, notifications
│  │  ├─ src/services/    firebaseService, authService, smsService, aiService, reputationService
│  │  ├─ src/middleware/  JWT auth, error handling, request logger, rate limiter
│  │  ├─ src/config/      environment / stage / OTP / AI provider resolution
│  │  ├─ src/utils/       helpers, structured logger
│  │  └─ tests/           Jest + Supertest, in-memory database stand-in
│  ├─ frontend/           Next.js app  (@circufi/frontend)
│  │  ├─ app/             pages (landing, auth, dashboard, circles, payments, reputation, settings…)
│  │  ├─ components/      UI kit, layout, circle card
│  │  └─ lib/ stores/     API client, types, helpers, auth store
│  └─ shared/             shared TypeScript types and constants (@circufi/shared)
├─ docker-compose.yml     api + web (+ optional Ollama)
├─ render.yaml            optional Render blueprint
├─ CHANGELOG.md
└─ package.json           npm workspaces and top-level scripts
```

## Quick start

### Prerequisites

- Node.js **20.9 or newer** and npm
- A Firebase project with **Realtime Database** enabled and a service-account key
- An SMS provider account (Twilio, Africa's Talking or Termii) for real deployments - not needed locally
- *(optional)* an OpenAI API key, or [Ollama](https://ollama.com), for the AI assistant

### 1. Install

```bash
git clone <repo-url> circufi && cd circufi
npm install
```

### 2. Configure

```bash
cp packages/backend/.env.example  packages/backend/.env      # fill in Firebase values
cp packages/frontend/.env.example packages/frontend/.env.local
```

Firebase: *Project settings → Service accounts → Generate new private key*, then copy `project_id`, `client_email` and `private_key` into `packages/backend/.env`, and set `FIREBASE_DATABASE_URL` to your Realtime Database URL.

In the Realtime Database **Rules** tab, deny all client access (the API uses the Admin SDK, which bypasses rules) and add the two indexes the API queries use:

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "users":  { ".indexOn": ["phoneNumber"] },
    "groups": { ".indexOn": ["inviteCode"] }
  }
}
```

### 3. Run

```bash
npm run dev            # API on :5000 and web on :3000
```

Open <http://localhost:3000>, choose **Create account**, enter a `+234…` or `+237…` number and a name. With `APP_ENV=development` (the default locally) no SMS is sent: the code is always **`123456`** and the API console shows what would have been sent.

Optional AI assistant - either set `OPENAI_API_KEY` in `packages/backend/.env`, or run a local model:

```bash
ollama serve &
ollama pull mistral
```

### Useful commands

| Command | Purpose |
|---|---|
| `npm run dev` | API + web with hot reload |
| `npm test` | Backend test suite (no Firebase needed) |
| `npm run typecheck` | Type-check shared, backend and frontend |
| `npm run build` | Production build of all packages |
| `npm run start:backend` / `start:frontend` | Run the production builds |

## Configuration

**Backend** (`packages/backend/.env`) - the full annotated list is in `packages/backend/.env.example`.

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | yes | `development` or `production` |
| `APP_ENV` | recommended | Deployment stage: `development`, `staging` or `production`. Independent of `NODE_ENV` (Render sets `NODE_ENV=production` even for staging). Unknown values are treated as production. |
| `PORT` | no | API port, default `5000` |
| `CORS_ORIGIN` | yes | Exact origin of the frontend, e.g. `https://app.example.com` |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `FIREBASE_DATABASE_URL` | yes | Firebase Admin credentials |
| `JWT_SECRET` | **yes in production** | Token signing secret; the server refuses to sign tokens without it in production |
| `JWT_EXPIRATION` | no | Default `7d` |
| `SMS_PROVIDER` | **yes when deployed** | `twilio`, `africastalking` or `termii` (`console` for local development only) |
| `TWILIO_*`, `AT_*`, `TERMII_*` | per provider | Credentials of the chosen provider |
| `OTP_TTL_MINUTES`, `OTP_MAX_ATTEMPTS`, `OTP_RESEND_COOLDOWN_SEC`, `OTP_MAX_SENDS_PER_HOUR` | no | Defaults `10`, `5`, `60`, `5` |
| `TEST_OTP_ENABLED`, `TEST_OTP_CODE`, `TEST_OTP_PHONES` | staging only | Secure fixed-code mechanism for staging (see below) |
| `AI_PROVIDER` | no | `auto` (default), `openai`, `ollama` or `none` |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL`, `OPENAI_TIMEOUT_MS`, `OPENAI_TEMPERATURE`, `OPENAI_MAX_TOKENS` | for OpenAI | Defaults: model `gpt-4o-mini`, base URL `https://api.openai.com/v1` |
| `OLLAMA_API_URL`, `OLLAMA_MODEL`, `OLLAMA_TEMPERATURE`, `OLLAMA_TIMEOUT_MS` | for Ollama | Local LLM settings |
| `LOG_LEVEL`, `LOG_FORMAT` | no | `info` / `json` when deployed; `silent` disables logging |

**Frontend** (`packages/frontend/.env.local`)

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_API_URL` | API base **up to `/api`** (default `http://localhost:5000/api`). Inlined at build time. |

## One-time codes (OTP) and SMS

Sign-up and login use a 6-digit code sent by text message.

**How it works**

1. `POST /auth/register` creates the account as `pending` and sends a code; `POST /auth/login` sends a code to an existing account (`POST /auth/resend` is kept as an alias).
2. Only a salted SHA-256 hash of the code is stored (`otpChallenges/…` in the database), so codes survive restarts and work across several API instances.
3. `POST /auth/verify` checks the code, marks the account `verified` and returns a JWT.

**Rules** (all configurable): code valid 10 minutes, 5 wrong attempts per code, 60 s between two codes, 5 codes per hour per number, plus a per-IP limiter on the auth endpoints. A new code cancels the previous one.

**Registration state.** An account whose number was never verified is `pending`. Registering again with the same number *resumes* it (name and email are updated, a new code is sent). Only a `verified` number answers `409 PHONE_NUMBER_ALREADY_EXISTS` ("already registered, please log in").

**Choosing a delivery method**

| Stage (`APP_ENV`) | Real SMS provider | Console provider | Fixed test code |
|---|---|---|---|
| `development` | allowed | default | on by default, `123456`, any number |
| `staging` | recommended | refused | opt-in: `TEST_OTP_ENABLED=true` + 6-digit `TEST_OTP_CODE` + `TEST_OTP_PHONES` allow-list |
| `production` | required | refused | never active |

If neither a provider nor a test code is available the API answers `503 SMS_NOT_CONFIGURED` and logs the reason; if the provider rejects a message it answers `502 SMS_DELIVERY_FAILED` and logs the provider's reply. It never pretends a code was sent.

Provider setup:

```bash
# Twilio
SMS_PROVIDER=twilio  TWILIO_ACCOUNT_SID=AC…  TWILIO_AUTH_TOKEN=…  TWILIO_MESSAGING_SERVICE_SID=MG…   # or TWILIO_FROM=+1…
# Africa's Talking (good coverage for +234 and +237)
SMS_PROVIDER=africastalking  AT_USERNAME=…  AT_API_KEY=…  AT_SENDER_ID=…          # AT_SANDBOX=true for the sandbox
# Termii
SMS_PROVIDER=termii  TERMII_API_KEY=…  TERMII_SENDER_ID=…  TERMII_CHANNEL=generic
```

> Sender IDs and routes to Nigeria and Cameroon are regulated by the operators; register your sender ID with the provider before launch, otherwise messages can be filtered even though the API call succeeds.

**Staging without an SMS account** (only the listed numbers can use the fixed code, everyone else still gets a real SMS):

```bash
APP_ENV=staging  TEST_OTP_ENABLED=true  TEST_OTP_CODE=482913  TEST_OTP_PHONES=+2347012345670,+237670000000
```

## AI assistant (OpenAI or Ollama)

```bash
AI_PROVIDER=openai            # or ollama | none | auto (default)
OPENAI_API_KEY=sk-…
OPENAI_MODEL=gpt-4o-mini
```

With `AI_PROVIDER=auto` the assistant uses OpenAI when `OPENAI_API_KEY` is set, otherwise Ollama when `OLLAMA_API_URL` is set (or outside production), otherwise it is disabled - the API no longer probes `localhost:11434` on a server where no Ollama exists. `OPENAI_BASE_URL` lets you point at any OpenAI-compatible endpoint. `OPENAI_TEMPERATURE` is sent only when set, because some newer models reject non-default sampling values. `GET /api/v1/chat/health` reports the active provider.

## Logging and diagnostics

- One line per event on stdout/stderr: JSON when deployed, readable text in development.
- **Every HTTP request** is logged (`http.request`: method, path, status, duration, request id; the id is also returned in the `X-Request-Id` header).
- Authentication events: `auth.register.created|resumed|conflict`, `otp.sent`, `otp.cooldown`, `otp.hourly_limit`, `otp.verify.success|invalid|expired|locked`, `sms.sent|failed`.
- Phone numbers are masked (`+2347******670`); codes, tokens and keys are never logged.
- Start-up prints the effective configuration (`config.sms`, `config.otp`, `config.ai`) and each misconfiguration as `config.problem`.
- `GET /health` returns the version, the stage and a non-secret summary of the SMS, test-OTP and AI setup - the quickest way to check a deployed instance.

```json
{"ts":"2026-11-22T15:22:19.270Z","level":"info","event":"auth.register.resumed","phoneNumber":"+2347******670","userId":"1ea12fe4-…"}
{"ts":"2026-11-22T15:22:19.274Z","level":"warn","event":"otp.verify.invalid","phoneNumber":"+2347******670","attempt":1,"max":5}
```

## API overview

Base URL `http://localhost:5000/api/v1`. All routes except `/auth/*`, `/chat/health` and `/health` need `Authorization: Bearer <token>`. Responses use the envelope `{ "success": true, "data": … }` or `{ "success": false, "error": { "code", "message", "statusCode" } }`.

| Resource | Endpoints |
|---|---|
| Auth | `POST /auth/register` · `POST /auth/login` · `POST /auth/verify` · `POST /auth/resend` (alias of login) |
| Users | `GET /users/:id` · `PUT /users/:id` (own profile only) |
| Circles | `POST /groups` · `GET /groups` · `GET /groups/:id` · `PUT /groups/:id` · `GET /groups/code/:code` · `POST /groups/:id/join` |
| Members | `GET /groups/:id/members` · `POST /groups/:id/members` (admin) · `DELETE /groups/:id/members/:userId` (admin) |
| Rotation & health | `GET /groups/:id/rotation` · `POST /groups/:id/rotation/advance` (admin) · `GET /groups/:id/health` |
| Contributions | `POST /contributions` · `GET /contributions/:groupId` · `GET /contributions/user/:userId` · `PUT /contributions/:id` · `POST /contributions/:id/verify` (admin) |
| Reputation | `GET /reputation/:userId` · `GET /reputation/:userId/events` |
| Notifications | `GET /notifications/:userId` · `PUT /notifications/:userId/mark-read` |
| AI chat | `POST /chat/message` · `GET /chat/sessions` · `GET /chat/sessions/:id` · `GET /chat/health` |
| Service | `GET /health` · `GET /api/version` |

Phone numbers must be in E.164 format (`+2348123456789`, `+237671234567`). Circle data is visible to its members only.

Example — create a circle:

```bash
curl -X POST http://localhost:5000/api/v1/groups \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Ikeja Market Women","contributionAmount":25000,"currency":"NGN","frequency":"monthly","maxMembers":8}'
```

## Scoring model

**Trust score** (per user, 0–100):

```
score = 50 + 0.3 × onTimeRate + 2 × min(confirmedPayments, 20) − 5 × flags      (clamped to 0…100)
```

**Circle health** = `0.6 × average member trust score + 0.4 × payment completion rate`.

Every confirmed payment also writes a **reputation event** to the user's audit log (on time `+5`, late `−3` and a flag (flags are de-duplicated by reason), missed `−10` and a flag, flagged `−5`, verified `+3`, dispute resolved `+2`). The impact values are recorded for transparency; the trust score itself is recomputed from the formula above. A payment is *on time* when it is made on or before the circle's due date.

## Testing and quality

```bash
npm test               # 92 tests: auth, OTP/SMS, providers, AI providers, logging, circles, rotation, contributions, reputation
npm run typecheck      # shared + backend + frontend, strict mode
```

The API tests run against an in-memory implementation of the database layer (`packages/backend/tests/helpers/inMemoryFirebase.ts`), so they need no credentials or network.

## Deployment

### Docker Compose (api + web)

```bash
cp packages/backend/.env.example packages/backend/.env     # set NODE_ENV=production values, JWT_SECRET, Firebase
docker compose up --build                                  # web :3000, api :5000
docker compose --profile ai up --build                     # also start Ollama
```

Set the public API URL for the browser at build time (`NEXT_PUBLIC_API_URL` build arg in `docker-compose.yml`) and `CORS_ORIGIN` on the API to the public URL of the frontend.

### Separate hosts

- **API** – any Node 20 host (Render, Railway, Fly.io, a VM): `npm ci && npm run build -w @circufi/shared -w @circufi/backend`, start with `node packages/backend/dist/index.js`, health check `GET /health`.
- **Web** – Vercel or any Node host: root directory `packages/frontend`, build command `npm run build`, env `NEXT_PUBLIC_API_URL=https://<api-host>/api`.

Production checklist: strong `JWT_SECRET`, `NODE_ENV=production`, HTTPS everywhere, exact `CORS_ORIGIN`, Firebase security rules that deny all client access (the API uses the Admin SDK), and a real SMS provider (see below).

## Security notes

- JWT bearer tokens; the secret is mandatory in production.
- All circle, member, contribution and profile reads require authentication and circle membership; payment history and notifications are readable by their owner only. A user's phone number and email are shown only to that user and to people who share a circle with them.
- Only the circle admin can confirm payments, add or remove members and advance the rotation. Members cannot confirm their own payments.
- Request bodies are validated with Zod; one-time codes are 6 digits from a cryptographic RNG, stored only as salted hashes, compared in constant time, valid 10 minutes, limited to 5 attempts per code, 60 s between codes and 5 codes per hour per number; the fixed test code can never be active in production.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| No SMS arrives; `503 SMS_NOT_CONFIGURED` | No `SMS_PROVIDER` (or its credentials) set. Check `GET /health` → `services.sms` and the `config.problem` lines at start-up. |
| `502 SMS_DELIVERY_FAILED` | The provider rejected the message. The `sms.failed` log line contains the provider's reply (unverified sender ID, trial account restricted to verified numbers, no balance, unsupported country). |
| "PHONE NUMBER ALREADY EXISTS" | Fixed in 1.1.0 for unverified numbers. If it still appears the number is already `verified`: use **Log in**. |
| Login code not received | Login now uses `POST /auth/login` and the same SMS path as sign-up; check the logs for `otp.sent` followed by `sms.sent`. |
| Logs seem frozen | Every request now logs `http.request`. If nothing appears, the instance is asleep (free plans) or the log filter is limited to errors (`LOG_LEVEL`). |
| `ECONNREFUSED … 11434` | Ollama is not running on that host. Set `AI_PROVIDER=openai` with `OPENAI_API_KEY`, or `AI_PROVIDER=none`. Note the default Ollama port is **11434**. |
| Firebase "index not defined" warnings | Add the `.indexOn` rules from *Configure*. |

## Known limitations and roadmap

- **SMS delivery depends on the provider account.** The Twilio, Africa's Talking and Termii integrations follow each provider's public REST API and are covered by automated tests with a mocked HTTP layer; they have not been exercised against live accounts in this release. Test with one real number per provider before launch.
- Pending (never verified) accounts are kept indefinitely; schedule a clean-up if sign-up volume is high.
- The per-IP rate limiter is in memory (per instance); the per-number OTP limits are stored in the database and work across instances.
- **No money movement.** Payments are logged, not processed; there is no escrow.
- Circle currency is currently created as NGN in the UI; the API accepts any 3-letter ISO code.
- `packages/shared` is built but not yet consumed by the backend or frontend; adopt it for the API types or remove it.
- Notification and privacy preferences, account deletion and phone-number change are not implemented.
