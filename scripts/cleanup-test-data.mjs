/**
 * Removes test organizations and every document owned by them from MongoDB.
 * Dry run by default:  node scripts/cleanup-test-data.mjs
 * Apply:               node scripts/cleanup-test-data.mjs --apply
 * The SUPER_ADMIN (organization_id = null) is never touched.
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';

const uri = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').match(/^MONGODB_URI=(.*)$/m)[1].trim();
const apply = process.argv.includes('--apply');
const client = new MongoClient(uri);
await client.connect();
const db = client.db();

const orgs = await db.collection('organizations').find({}).toArray();
const orgIds = orgs.map((org) => org._id);
const users = await db.collection('users').find({ organization_id: { $in: orgIds } }).toArray();
const userIds = users.map((user) => user._id);

const collections = [
  'organizations', 'users', 'companies', 'employees', 'employee_company_assignments',
  'attendance_records', 'attendance_corrections', 'configuration_values', 'configuration_history',
  'payroll_settings', 'employee_salary_assignments', 'audit_logs', 'email_logs',
  'refresh_tokens', 'one_time_tokens',
];

let total = 0;
for (const name of collections) {
  const filter = name === 'organizations'
    ? { _id: { $in: orgIds } }
    : name === 'users'
      ? { organization_id: { $in: orgIds } }
      : name === 'refresh_tokens' || name === 'one_time_tokens'
      ? { $or: [{ organization_id: { $in: orgIds } }, { user_id: { $in: userIds } }] }
      : { organization_id: { $in: orgIds } };
  const count = await db.collection(name).countDocuments(filter);
  total += count;
  if (count > 0) {
    console.log(`${name.padEnd(32)} ${count}`);
    if (apply) await db.collection(name).deleteMany(filter);
  }
}

const superAdmins = await db.collection('users').countDocuments({ role: 'SUPER_ADMIN', organization_id: null });
console.log(`\n${apply ? 'DELETED' : 'WOULD DELETE'} ${total} documents across ${orgs.length} organizations`);
console.log(`Super Admin accounts preserved: ${superAdmins}`);
await client.close();
