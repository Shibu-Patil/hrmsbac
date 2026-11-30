import {
  MongoClient,
  type Collection,
  type Db,
  type Document,
  type Filter,
  type UpdateFilter,
} from 'mongodb';
import { env } from '../../config/env.js';

export { uuid } from '../../common/crypto.js';

let client: MongoClient | null = null;
let database: Db | null = null;

/** Connect once at startup. All tenant collections live in the database named in MONGODB_URI. */
export async function connectDb(): Promise<void> {
  if (database) return;
  client = new MongoClient(env.mongodbUri, {
    serverSelectionTimeoutMS: 15_000,
    retryWrites: true,
  });
  await client.connect();
  database = client.db();

  // createIndexes is the supported bulk API; createIndex is deprecated in driver v7.
  await Promise.all([
    database.collection('organizations').createIndexes([
      { key: { code: 1 }, unique: true },
      { key: { status: 1 } },
    ]),
    database.collection('users').createIndexes([
      {
        key: { organization_id: 1, email: 1 },
        unique: true,
        partialFilterExpression: { organization_id: { $type: 'string' } },
      },
      { key: { email: 1 }, unique: true, partialFilterExpression: { organization_id: null } },
      { key: { role: 1 } },
    ]),
    database.collection('companies').createIndexes([
      { key: { organization_id: 1, code: 1 }, unique: true },
    ]),
    database.collection('employees').createIndexes([
      { key: { organization_id: 1, employee_code: 1 }, unique: true },
      { key: { organization_id: 1, company_id: 1 } },
    ]),
    database.collection('employee_company_assignments').createIndexes([
      { key: { organization_id: 1, employee_id: 1, effective_from: -1 } },
    ]),
    database.collection('payroll_settings').createIndexes([
      { key: { organization_id: 1, company_id: 1, effective_from: -1 }, unique: true },
    ]),
    database.collection('employee_salary_assignments').createIndexes([
      { key: { organization_id: 1, employee_id: 1, effective_from: -1 } },
    ]),
    database.collection('attendance_records').createIndexes([
      { key: { organization_id: 1, employee_id: 1, record_date: 1 }, unique: true },
    ]),
    database.collection('attendance_corrections').createIndexes([
      { key: { organization_id: 1, status: 1 } },
    ]),
    database.collection('configuration_values').createIndexes([
      { key: { organization_id: 1, company_id: 1, scope: 1, key: 1 }, unique: true },
    ]),
    database.collection('configuration_history').createIndexes([
      { key: { organization_id: 1, created_at: -1 } },
    ]),
    database.collection('audit_logs').createIndexes([
      { key: { organization_id: 1, created_at: -1 } },
      { key: { created_at: -1 } },
    ]),
    database.collection('email_logs').createIndexes([{ key: { created_at: -1 } }]),
    database.collection('refresh_tokens').createIndexes([{ key: { token_hash: 1 }, unique: true }]),
    database.collection('one_time_tokens').createIndexes([{ key: { token_hash: 1 }, unique: true }]),
  ]);
}

export async function closeDb(): Promise<void> {
  await client?.close();
  client = null;
  database = null;
}

export function getDb(): Db {
  if (!database) throw new Error('Database is not connected. Call connectDb() at startup.');
  return database;
}

export function col<T extends Document = Document>(name: string): Collection<T> {
  return getDb().collection<T>(name);
}

export interface FindOptions {
  sort?: Record<string, 1 | -1>;
  limit?: number;
  skip?: number;
}

export async function findOne<T extends Document = Document>(
  name: string,
  filter: Record<string, unknown>,
  options: Pick<FindOptions, 'sort'> = {},
): Promise<T | undefined> {
  const document = await col(name).findOne(filter as Filter<Document>, options);
  return (document ?? undefined) as unknown as T | undefined;
}

export async function findMany<T extends Document = Document>(
  name: string,
  filter: Record<string, unknown>,
  options: FindOptions = {},
): Promise<T[]> {
  let cursor = col(name).find(filter as Filter<Document>);
  if (options.sort) cursor = cursor.sort(options.sort);
  if (options.skip) cursor = cursor.skip(options.skip);
  if (options.limit) cursor = cursor.limit(options.limit);
  return (await cursor.toArray()) as unknown as T[];
}

export async function insertOne(name: string, document: Record<string, unknown>): Promise<void> {
  await col(name).insertOne(document as Document);
}

export async function updateOne(
  name: string,
  filter: Record<string, unknown>,
  update: Record<string, unknown>,
  options?: { upsert?: boolean },
): Promise<void> {
  await col(name).updateOne(filter as Filter<Document>, update as UpdateFilter<Document>, options ?? {});
}

export async function updateMany(
  name: string,
  filter: Record<string, unknown>,
  update: Record<string, unknown>,
): Promise<void> {
  await col(name).updateMany(filter as Filter<Document>, update as UpdateFilter<Document>);
}

export async function countDocs(name: string, filter: Record<string, unknown> = {}): Promise<number> {
  return col(name).countDocuments(filter as Filter<Document>);
}

/** Removes expired/consumed credentials. Audit and email logs are never touched. */
export async function cleanupExpiredTokens(): Promise<{ refreshTokens: number; oneTimeTokens: number }> {
  const now = nowIso();
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const refresh = await col('refresh_tokens').deleteMany({
    $or: [{ expires_at: { $lt: now } }, { revoked_at: { $lt: weekAgo } }],
  });
  const oneTime = await col('one_time_tokens').deleteMany({
    $or: [{ used_at: { $lt: weekAgo } }, { expires_at: { $lt: weekAgo } }],
  });
  return { refreshTokens: refresh.deletedCount, oneTimeTokens: oneTime.deletedCount };
}

export function jsonParse<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return value as T;
  }
}

export function jsonStringify(value: unknown): string {
  return JSON.stringify(value ?? {});
}

export function nowIso(): string {
  return new Date().toISOString();
}
