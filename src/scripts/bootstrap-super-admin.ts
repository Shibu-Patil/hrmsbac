import { connectDb, closeDb } from '../modules/database/database.js';
import { bootstrapSuperAdmin } from '../modules/database/seed.js';

await connectDb();
const result = await bootstrapSuperAdmin();
await closeDb();
if (result.created) console.info(`Created Super Admin: ${result.email}`);
else if (result.updated) console.info(`Updated Super Admin from env: ${result.email}`);
else console.info(`Super Admin already matches env (${result.email})`);
process.exit(0);
