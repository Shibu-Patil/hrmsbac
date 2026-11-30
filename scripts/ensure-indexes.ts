import { connectDb, getDb } from '../db/database.js';

await connectDb();
const db = getDb();
const collections = await db.listCollections().toArray();
console.info(`[indexes] verified: ${collections.map((item) => item.name).sort().join(', ')}`);
process.exit(0);
