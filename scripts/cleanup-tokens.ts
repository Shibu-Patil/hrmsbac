import { cleanupExpiredTokens, connectDb } from '../db/database.js';

await connectDb();
const result = await cleanupExpiredTokens();
console.info(`[tokens] removed ${result.refreshTokens} refresh tokens and ${result.oneTimeTokens} one-time tokens`);
process.exit(0);
