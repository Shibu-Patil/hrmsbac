import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { randomUUID } from 'node:crypto';
import { env } from './config/env.js';
import { AppError } from './common/errors.js';
import { getDb } from './modules/database/database.js';
import { apiRateLimit } from './middleware/rate-limit.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { platformRouter } from './modules/platform/platform.routes.js';
import { organizationsRouter } from './modules/organizations/organizations.routes.js';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', env.trustProxy ? 1 : false);

app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(compression());

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || env.corsOrigins.includes(origin)) return callback(null, true);
      return callback(new Error('Origin not allowed by CORS'));
    },
    credentials: true,
  }),
);

app.use((req: Request, res: Response, next: NextFunction) => {
  const requestId = req.header('x-request-id') || randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  const started = Date.now();
  res.on('finish', () => {
    console.info(
      JSON.stringify({
        ts: new Date().toISOString(),
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Date.now() - started,
        ip: req.ip,
      }),
    );
  });
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(`${env.apiPrefix}`, apiRateLimit);

const liveness = (_req: Request, res: Response) => {
  res.json({ data: { status: 'ok', service: 'hrms-api', mode: env.nodeEnv, time: new Date().toISOString() } });
};
const readiness = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    await getDb().command({ ping: 1 });
    res.json({ data: { status: 'ready', database: 'connected', time: new Date().toISOString() } });
  } catch (error) {
    next(error);
  }
};

app.get('/health/live', liveness);
app.get('/health/ready', readiness);
app.get('/health', liveness);

const prefix = env.apiPrefix;
app.get(`${prefix}/health`, liveness);
app.get(`${prefix}/health/ready`, readiness);
app.use(`${prefix}/auth`, authRouter);
app.use(`${prefix}/platform`, platformRouter);
app.use(`${prefix}/organizations`, organizationsRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found' } });
});

app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
  const requestId = req.requestId ?? randomUUID();
  if (error instanceof AppError) {
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
        requestId,
      },
    });
    return;
  }
  if (error instanceof Error && error.message.includes('CORS')) {
    res.status(403).json({ error: { code: 'CORS_DENIED', message: 'Origin not allowed', requestId } });
    return;
  }
  console.error(JSON.stringify({ ts: new Date().toISOString(), requestId, level: 'error', error: String(error) }));
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: env.isProduction ? 'Something went wrong' : String(error),
      requestId,
    },
  });
});
