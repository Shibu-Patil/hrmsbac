import { connectDb } from '../modules/database/database.js';
import { bootstrapSuperAdmin } from '../modules/database/seed.js';

await connectDb();
const result = await bootstrapSuperAdmin();
console.info(result.created ? `Created Super Admin: ${result.email}` : `Super Admin already exists (${result.email})`);
process.exit(0);
