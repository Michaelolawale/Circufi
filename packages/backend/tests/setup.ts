// Test defaults: no per-IP throttling, no OTP resend cooldown (the tests call register/login back to back)
process.env.RATE_LIMIT_DISABLED = 'true';
process.env.OTP_RESEND_COOLDOWN_SEC = '0';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
