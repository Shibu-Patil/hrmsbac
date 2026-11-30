import { app } from './app.js';
import { env } from './config/env.js';
import { cleanupExpiredTokens, closeDb, connectDb } from './modules/database/database.js';
import { bootstrapSuperAdmin } from './modules/database/seed.js';

process.on('unhandledRejection', (reason) => {
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'fatal', event: 'unhandledRejection', reason: String(reason) }));
  process.exitCode = 1;
});
process.on('uncaughtException', (error) => {
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'fatal', event: 'uncaughtException', error: String(error) }));
  process.exit(1);
});

await connectDb();
console.info(
  JSON.stringify({
    ts: new Date().toISOString(),
    level: 'info',
    event: 'db_connected',
    database: 'from MONGODB_URI',
    mode: env.nodeEnv,
  }),
);

const result = await bootstrapSuperAdmin();
if (result.created) {
  console.info(`[bootstrap] Super Admin created: ${result.email}`);
  if (env.isProduction) console.warn('[bootstrap] Change SUPER_ADMIN_PASSWORD immediately.');
}

const cleaned = await cleanupExpiredTokens();
console.info(`[tokens] cleanup removed ${cleaned.refreshTokens} refresh and ${cleaned.oneTimeTokens} one-time tokens`);
const cleanupTimer = setInterval(() => {
  void cleanupExpiredTokens().catch((error) => {
    console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'error', event: 'token_cleanup_failed', error: String(error) }));
  });
}, 60 * 60 * 1000);
cleanupTimer.unref();

const server = app.listen(env.port, () => {
  console.info(`[api] HRMS API listening on http://localhost:${env.port}${env.apiPrefix}`);
  console.info(`[mail] provider=${env.emailProvider} baseUrl=${env.appBaseUrl}`);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`[shutdown] ${signal} received`);
  clearInterval(cleanupTimer);
  server.close(async () => {
    await closeDb();
    console.info('[shutdown] complete');
    process.exit(0);
  });
  setTimeout(() => {
    console.error('[shutdown] forced timeout');
    process.exit(1);
  }, 15_000).unref();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
