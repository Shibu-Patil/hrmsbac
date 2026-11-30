import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../common/errors.js';

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const AUTH_WINDOW_MS = env.authRateLimitWindowMinutes * 60_000;
const API_WINDOW_MS = env.apiRateLimitWindowMinutes * 60_000;

function consume(key: string, max: number, windowMs: number): { allowed: boolean; remaining: number; retryAfter: number } {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  return { allowed: bucket.count <= max, remaining: Math.max(0, max - bucket.count), retryAfter };
}

function limiter(options: {
  name: string;
  max: number;
  windowMs: number;
  includeUser?: boolean;
}): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const identity = options.includeUser && req.auth?.userId ? req.auth.userId : (req.ip ?? 'unknown');
    const key = `${options.name}:${identity}:${req.path}`;
    const result = consume(key, options.max, options.windowMs);
    res.setHeader('X-RateLimit-Limit', String(options.max));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(Date.now() / 1000) + result.retryAfter));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfter));
      return next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please try again later.'));
    }
    next();
  };
}

/**
 * Strict limits on unauthenticated/credential endpoints. Session checks on
 * every page load (/auth/me, /auth/logout) are deliberately exempt.
 */
export const authRateLimit: RequestHandler = (req, res, next) => {
  if (req.path === '/me' || req.path === '/logout') return next();
  return limiter({ name: 'auth', max: env.authRateLimitMax, windowMs: AUTH_WINDOW_MS })(req, res, next);
};

/** Coarse global ceiling for all API traffic, keyed by IP or authenticated user. */
export const apiRateLimit = limiter({
  name: 'api',
  max: env.apiRateLimitMax,
  windowMs: API_WINDOW_MS,
  includeUser: true,
});

if (env.isProduction) {
  setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, Math.min(AUTH_WINDOW_MS, API_WINDOW_MS)).unref();
}
