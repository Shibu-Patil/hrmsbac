import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

// Environment is loaded from the service folder first, then the workspace root.
for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '..', '.env')]) {
  if (existsSync(candidate)) config({ path: candidate, override: false });
}

function str(key: string, fallback: string): string {
  return (process.env[key] ?? fallback).trim();
}

function num(key: string, fallback: number): number {
  const parsed = Number(process.env[key] ?? fallback);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

const nodeEnv = str('NODE_ENV', 'development');
const isProduction = nodeEnv === 'production';
const emailProvider = str('EMAIL_PROVIDER', 'console').toLowerCase();

export const env = {
  nodeEnv,
  isProduction,
  port: num('PORT', 4100),
  apiPrefix: str('API_PREFIX', '/api/v1'),
  appBaseUrl: str('APP_BASE_URL', 'http://localhost:5175').replace(/\/$/, ''),
  corsOrigins: str('CORS_ORIGINS', 'http://localhost:5175,http://localhost:3000')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
  trustProxy: bool('TRUST_PROXY', true),
  mongodbUri: str('MONGODB_URI', 'mongodb://127.0.0.1:27017/hrms'),

  jwtSecret: str('JWT_SECRET', ''),
  jwtRefreshSecret: str('JWT_REFRESH_SECRET', ''),
  accessTokenTtlMinutes: num('ACCESS_TOKEN_TTL_MINUTES', 15),
  refreshTokenTtlDays: num('REFRESH_TOKEN_TTL_DAYS', 7),
  passwordResetTtlMinutes: num('PASSWORD_RESET_TTL_MINUTES', 60),
  inviteTokenTtlHours: num('INVITE_TOKEN_TTL_HOURS', 72),
  maxLoginAttempts: num('MAX_LOGIN_ATTEMPTS', 5),
  loginLockMinutes: num('LOGIN_LOCK_MINUTES', 15),

  authRateLimitMax: num('AUTH_RATE_LIMIT_MAX', 30),
  authRateLimitWindowMinutes: num('AUTH_RATE_LIMIT_WINDOW_MINUTES', 15),
  apiRateLimitMax: num('API_RATE_LIMIT_MAX', 300),
  apiRateLimitWindowMinutes: num('API_RATE_LIMIT_WINDOW_MINUTES', 15),

  superAdminEmail: str('SUPER_ADMIN_EMAIL', 'superadmin@hrms.local'),
  superAdminPassword: str('SUPER_ADMIN_PASSWORD', 'ChangeMe@12345'),
  superAdminName: str('SUPER_ADMIN_NAME', 'Platform Super Admin'),

  emailProvider,
  emailFrom: str('EMAIL_FROM', 'HRMS Platform <no-reply@hrms.local>'),
  smtpHost: str('SMTP_HOST', ''),
  smtpPort: num('SMTP_PORT', 587),
  smtpSecure: bool('SMTP_SECURE', false),
  smtpUser: str('SMTP_USER', ''),
  smtpPass: process.env.SMTP_PASS ?? '',
  gmailClientId: str('GMAIL_CLIENT_ID', ''),
  gmailClientSecret: str('GMAIL_CLIENT_SECRET', ''),
  gmailRefreshToken: str('GMAIL_REFRESH_TOKEN', ''),
  gmailSender: str('GMAIL_SENDER', ''),
  gmailUserId: str('GMAIL_USER_ID', 'me'),
  mailWebhookUrl: str('MAIL_WEBHOOK_URL', ''),
  mailWebhookSecret: str('MAIL_WEBHOOK_SECRET', ''),
};

const knownProviders = new Set(['console', 'noop', 'preview', 'smtp', 'gmail', 'webhook']);
const problems: string[] = [];

if (!knownProviders.has(emailProvider)) problems.push(`Unknown EMAIL_PROVIDER: ${emailProvider}`);
if (isProduction) {
  if (emailProvider === 'preview') problems.push('EMAIL_PROVIDER=preview is forbidden in production');
  if (!['smtp', 'gmail', 'webhook'].includes(emailProvider)) {
    problems.push('Production requires EMAIL_PROVIDER=smtp, gmail or webhook');
  }
  if (!process.env.MONGODB_URI) problems.push('MONGODB_URI must be set explicitly in production');
  if (!env.appBaseUrl.startsWith('https://')) problems.push('APP_BASE_URL must use HTTPS in production');
  if (env.corsOrigins.length === 0 || env.corsOrigins.some((origin) => !origin.startsWith('https://'))) {
    problems.push('CORS_ORIGINS must contain HTTPS origins in production');
  }
  if (env.jwtSecret.length < 32 || env.jwtRefreshSecret.length < 32 || env.jwtSecret === env.jwtRefreshSecret) {
    problems.push('JWT_SECRET and JWT_REFRESH_SECRET must be distinct and at least 32 characters');
  }
  if (env.superAdminPassword === 'ChangeMe@12345') {
    problems.push('Change SUPER_ADMIN_PASSWORD before production');
  }
  if (emailProvider === 'smtp') {
    for (const [key, value] of [['SMTP_HOST', env.smtpHost], ['SMTP_USER', env.smtpUser], ['SMTP_PASS', env.smtpPass]]) {
      if (!value) problems.push(`${key} is required for EMAIL_PROVIDER=smtp`);
    }
  }
  if (emailProvider === 'gmail') {
    for (const [key, value] of [
      ['GMAIL_CLIENT_ID', env.gmailClientId],
      ['GMAIL_CLIENT_SECRET', env.gmailClientSecret],
      ['GMAIL_REFRESH_TOKEN', env.gmailRefreshToken],
    ]) {
      if (!value) problems.push(`${key} is required for EMAIL_PROVIDER=gmail`);
    }
  }
  if (emailProvider === 'webhook') {
    if (!env.mailWebhookUrl.startsWith('https://')) problems.push('MAIL_WEBHOOK_URL must be HTTPS');
    if (env.mailWebhookSecret.length < 16) problems.push('MAIL_WEBHOOK_SECRET must be at least 16 characters');
  }
}

if (problems.length > 0) {
  throw new Error(`Invalid production configuration:\n- ${problems.join('\n- ')}`);
}

// Development fallbacks are intentionally obvious and never used in production.
if (!env.jwtSecret) env.jwtSecret = 'dev-access-secret-change-me-please-1234567890';
if (!env.jwtRefreshSecret) env.jwtRefreshSecret = 'dev-refresh-secret-change-me-please-1234567890';
