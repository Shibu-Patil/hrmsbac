import { env } from '../../config/env.js';
import { hashPassword, uuid } from '../../common/crypto.js';
import { ROLES } from '../../middleware/auth.js';
import { findOne, insertOne, nowIso } from './database.js';

export async function bootstrapSuperAdmin(): Promise<{ created: boolean; email: string }> {
  const existing = await findOne('users', { role: ROLES.SUPER_ADMIN, organization_id: null });
  if (existing) return { created: false, email: env.superAdminEmail };

  await insertOne('users', {
    _id: uuid(),
    organization_id: null,
    email: env.superAdminEmail.toLowerCase(),
    name: env.superAdminName,
    password_hash: hashPassword(env.superAdminPassword),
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
  return { created: true, email: env.superAdminEmail };
}
