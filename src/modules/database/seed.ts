import { env } from '../../config/env.js';
import { hashPassword, uuid, verifyPassword } from '../../common/crypto.js';
import { ROLES } from '../../middleware/auth.js';
import { findOne, insertOne, nowIso, updateOne } from './database.js';

interface SuperAdminRow {
  _id: string;
  email: string;
  name: string;
  password_hash: string;
}

/**
 * The SUPER_ADMIN identity is environment-owned: this keeps the stored email,
 * name and password hash in sync with the env on every boot. Changing
 * SUPER_ADMIN_PASSWORD in .env / Render therefore takes effect on restart.
 */
export async function bootstrapSuperAdmin(): Promise<{
  created: boolean;
  updated: boolean;
  email: string;
}> {
  const email = env.superAdminEmail.toLowerCase();
  const passwordHash = hashPassword(env.superAdminPassword);
  const existing = await findOne<SuperAdminRow>('users', {
    role: ROLES.SUPER_ADMIN,
    organization_id: null,
  });

  if (existing) {
    const changes: Record<string, unknown> = {};
    if (existing.email !== email) changes.email = email;
    if (existing.name !== env.superAdminName) changes.name = env.superAdminName;
    if (!verifyPassword(env.superAdminPassword, existing.password_hash)) changes.password_hash = passwordHash;

    if (Object.keys(changes).length > 0) {
      await updateOne('users', { _id: existing._id }, { $set: { ...changes, updated_at: nowIso() } });
      console.info(`[bootstrap] Super Admin synced from env: ${email}`);
      return { created: false, updated: true, email };
    }
    return { created: false, updated: false, email };
  }

  await insertOne('users', {
    _id: uuid(),
    organization_id: null,
    email,
    name: env.superAdminName,
    password_hash: passwordHash,
    role: ROLES.SUPER_ADMIN,
    status: 'ACTIVE',
    must_change_password: 0,
    token_version: 0,
    failed_attempts: 0,
    lock_until: null,
    last_login_at: null,
    password_changed_at: nowIso(),
    created_at: nowIso(),
    updated_at: nowIso(),
  });
  return { created: true, updated: false, email };
}
