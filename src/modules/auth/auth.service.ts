import { env } from '../../config/env.js';
import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  hashToken,
  randomToken,
  signJwt,
  uuid,
  verifyPassword,
} from '../../common/crypto.js';
import { AppError, BadRequestError, ConflictError, ForbiddenError, UnauthorizedError } from '../../common/errors.js';
import { findMany, findOne, insertOne, nowIso, updateMany, updateOne } from '../database/database.js';
import { EMAIL_TEMPLATES, sendEmail } from '../../notifications/email.service.js';
import { buildPasswordResetEmail } from '../../notifications/templates.js';
import { recordAudit } from '../audit/audit.service.js';
import { getOrganizationByCode, getOrganizationRow, toPublicOrganization } from '../organizations/organizations.service.js';
import { ROLES } from '../../middleware/auth.js';
import type { OneTimeTokenDoc, UserDoc } from './auth.schema.js';
import type { OrganizationDoc } from '../organizations/organizations.schema.js';

type UserRow = UserDoc;
type OrgRow = OrganizationDoc;
type TokenRow = OneTimeTokenDoc;

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  organizationId: string | null;
  organization: ReturnType<typeof toPublicOrganization> | null;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
}

async function safeUser(user: UserRow): Promise<SafeUser> {
  let organization: SafeUser['organization'] = null;
  if (user.organization_id) {
    try {
      organization = toPublicOrganization(await getOrganizationRow(user.organization_id));
    } catch {
      organization = null;
    }
  }
  return {
    id: user._id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    organizationId: user.organization_id,
    organization,
    mustChangePassword: user.must_change_password === 1,
    lastLoginAt: user.last_login_at,
  };
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

async function assertOrgUsable(orgId: string | null): Promise<void> {
  if (!orgId) return;
  const org = await findOne<OrgRow>('organizations', { _id: orgId });
  if (!org) throw new ForbiddenError('Organization was not found', 'ORGANIZATION_NOT_FOUND');
  if (org.status === 'SUSPENDED') throw new ForbiddenError('This organization is suspended', 'ORGANIZATION_SUSPENDED');
  if (org.status === 'REJECTED') throw new ForbiddenError('This organization was rejected', 'ORGANIZATION_REJECTED');
  if (org.status !== 'ACTIVE') {
    throw new ForbiddenError('This organization is not active yet', 'ORGANIZATION_NOT_ACTIVE');
  }
}

function issueAccessToken(user: UserRow): string {
  return signJwt(
    { sub: user._id, orgId: user.organization_id, role: user.role, ver: user.token_version, type: 'access' },
    env.accessTokenTtlMinutes * 60,
    env.jwtSecret,
  );
}

async function issueRefreshToken(user: UserRow): Promise<string> {
  const token = randomToken(40);
  await insertOne('refresh_tokens', {
    _id: uuid(),
    user_id: user._id,
    organization_id: user.organization_id,
    token_hash: hashToken(token),
    family_id: uuid(),
    expires_at: new Date(Date.now() + env.refreshTokenTtlDays * 24 * 60 * 60 * 1000).toISOString(),
    revoked_at: null,
    revoke_reason: null,
    created_at: nowIso(),
  });
  return token;
}

async function resolveLoginUser(email: string, organizationCode?: string): Promise<{ user: UserRow | null; orgCode?: string }> {
  if (organizationCode) {
    const org = await getOrganizationByCode(organizationCode);
    if (!org) return { user: null, orgCode: organizationCode };
    const user = await findOne<UserRow>('users', { organization_id: org._id, email });
    return { user: user ?? null, orgCode: org.code };
  }

  const superAdmin = await findOne<UserRow>('users', { email, organization_id: null, role: ROLES.SUPER_ADMIN });
  if (superAdmin) return { user: superAdmin };

  const candidates = await findMany<Pick<UserRow, '_id' | 'organization_id'>>('users', { email }, { limit: 2 });
  if (candidates.length !== 1 || !candidates[0]!.organization_id) return { user: null };
  const org = await findOne<OrgRow>('organizations', { _id: candidates[0]!.organization_id });
  if (!org) return { user: null };
  return {
    user: (await findOne<UserRow>('users', { _id: candidates[0]!._id })) ?? null,
    orgCode: org.code,
  };
}

export async function login(input: { email: string; password: string; organizationCode?: string }) {
  const email = normalizeEmail(input.email);
  const { user, orgCode } = await resolveLoginUser(email, input.organizationCode);

  if (!user) {
    void verifyPassword(input.password, DUMMY_PASSWORD_HASH);
    throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const valid = verifyPassword(input.password, user.password_hash);
  if (!valid) {
    const attempts = user.failed_attempts + 1;
    const lockUntil = attempts >= env.maxLoginAttempts
      ? new Date(Date.now() + env.loginLockMinutes * 60_000).toISOString()
      : null;
    await updateOne('users', { _id: user._id }, {
      $set: { failed_attempts: lockUntil ? 0 : attempts, lock_until: lockUntil },
    });
    await recordAudit({
      organizationId: user.organization_id,
      actorId: user._id,
      module: 'AUTH',
      action: 'LOGIN_FAILED',
      entityType: 'User',
      entityId: user._id,
      newValues: { email, reason: 'INVALID_PASSWORD' },
    });
    throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  if (user.lock_until && user.lock_until > nowIso()) {
    throw new AppError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked. Try again later.');
  }
  if (user.status === 'INVITED') {
    throw new ForbiddenError('Please set your password using the invitation email', 'INVITE_PENDING');
  }
  if (user.status !== 'ACTIVE') throw new ForbiddenError('This account is not active', 'ACCOUNT_INACTIVE');

  await assertOrgUsable(user.organization_id);

  // Platform administrators get a single active session.
  await updateMany('refresh_tokens', { user_id: user._id, revoked_at: null }, {
    $set: { revoked_at: nowIso(), revoke_reason: 'NEW_ADMIN_SESSION' },
  });

  await updateOne('users', { _id: user._id }, {
    $set: { last_login_at: nowIso(), failed_attempts: 0, lock_until: null },
  });
  await recordAudit({
    organizationId: user.organization_id,
    actorId: user._id,
    actorRole: user.role,
    module: 'AUTH',
    action: 'LOGIN_SUCCESS',
    entityType: 'User',
    entityId: user._id,
  });

  const refreshed = (await findOne<UserRow>('users', { _id: user._id }))!;
  return {
    user: await safeUser(refreshed),
    organizationCode: orgCode ?? null,
    accessToken: issueAccessToken(refreshed),
    refreshToken: await issueRefreshToken(refreshed),
    tokenType: 'Bearer',
    expiresIn: `${env.accessTokenTtlMinutes}m`,
  };
}

export async function refreshSession(refreshToken: string) {
  const hash = hashToken(refreshToken);
  const record = await findOne<{ _id: string; user_id: string; family_id: string; expires_at: string; revoked_at: string | null }>(
    'refresh_tokens',
    { token_hash: hash },
  );
  if (!record) throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
  if (record.revoked_at) {
    await updateMany('refresh_tokens', { family_id: record.family_id, revoked_at: null }, {
      $set: { revoked_at: nowIso(), revoke_reason: 'REUSE_DETECTED' },
    });
    throw new UnauthorizedError('Session has been revoked', 'REFRESH_REUSE_DETECTED');
  }
  if (record.expires_at <= nowIso()) throw new UnauthorizedError('Session has expired', 'REFRESH_EXPIRED');

  const user = await findOne<UserRow>('users', { _id: record.user_id });
  if (!user || user.status !== 'ACTIVE') throw new UnauthorizedError('Account is not active');
  await assertOrgUsable(user.organization_id);

  await updateOne('refresh_tokens', { _id: record._id }, { $set: { revoked_at: nowIso(), revoke_reason: 'ROTATED' } });
  return {
    user: await safeUser(user),
    accessToken: issueAccessToken(user),
    refreshToken: await issueRefreshToken(user),
    tokenType: 'Bearer',
    expiresIn: `${env.accessTokenTtlMinutes}m`,
  };
}

export async function logout(userId: string, refreshToken?: string): Promise<void> {
  const filter = refreshToken ? { token_hash: hashToken(refreshToken) } : { user_id: userId };
  await updateMany('refresh_tokens', { ...filter, revoked_at: null }, {
    $set: { revoked_at: nowIso(), revoke_reason: 'LOGOUT' },
  });
}

export async function getMe(userId: string): Promise<SafeUser> {
  const user = await findOne<UserRow>('users', { _id: userId });
  if (!user) throw new UnauthorizedError();
  return safeUser(user);
}

async function issueOneTimeToken(userId: string, organizationId: string | null, purpose: 'RESET' | 'INVITE'): Promise<string> {
  await updateMany('one_time_tokens', { user_id: userId, purpose, used_at: null }, { $set: { used_at: nowIso() } });
  const token = randomToken(32);
  const ttlMinutes = purpose === 'INVITE' ? env.inviteTokenTtlHours * 60 : env.passwordResetTtlMinutes;
  await insertOne('one_time_tokens', {
    _id: uuid(),
    user_id: userId,
    organization_id: organizationId,
    purpose,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + ttlMinutes * 60_000).toISOString(),
    used_at: null,
    created_at: nowIso(),
  });
  return token;
}

async function findUsableToken(token: string, purpose: 'RESET' | 'INVITE'): Promise<TokenRow> {
  const record = await findOne<TokenRow>('one_time_tokens', {
    token_hash: hashToken(token),
    purpose,
    used_at: null,
    expires_at: { $gt: nowIso() },
  });
  if (!record) throw new UnauthorizedError('This link is invalid or has expired', 'INVALID_ONE_TIME_TOKEN');
  return record;
}

export async function getOneTimeInfo(token: string, purpose: 'RESET' | 'INVITE') {
  const record = await findUsableToken(token, purpose);
  const user = await findOne<UserRow>('users', { _id: record.user_id });
  if (!user) throw new UnauthorizedError('This link is invalid or has expired', 'INVALID_ONE_TIME_TOKEN');
  let organizationName: string | null = null;
  let organizationCode: string | null = null;
  if (user.organization_id) {
    const org = await findOne<OrgRow>('organizations', { _id: user.organization_id });
    organizationName = org?.name ?? null;
    organizationCode = org?.code ?? null;
  }
  return {
    email: user.email,
    name: user.name,
    organizationName,
    organizationCode,
    expiresAt: record.expires_at,
    purpose,
  };
}

export const FORGOT_PASSWORD_MESSAGE = 'If the account exists, a password reset email has been sent';

export async function forgotPassword(input: { email: string; organizationCode?: string }) {
  const email = normalizeEmail(input.email);
  let user: UserRow | null = null;

  if (input.organizationCode) {
    const org = await getOrganizationByCode(input.organizationCode);
    if (!org || org.status !== 'ACTIVE') return { message: FORGOT_PASSWORD_MESSAGE };
    user = (await findOne<UserRow>('users', {
      organization_id: org._id,
      email,
      status: 'ACTIVE',
    })) ?? null;
  } else {
    const candidates = await findMany<Pick<UserRow, '_id' | 'organization_id'>>(
      'users',
      { email, status: 'ACTIVE' },
      { limit: 2 },
    );
    if (candidates.length === 1) {
      const candidate = candidates[0]!;
      if (candidate.organization_id) await assertOrgUsable(candidate.organization_id);
      user = (await findOne<UserRow>('users', { _id: candidate._id })) ?? null;
    }
  }
  if (!user) return { message: FORGOT_PASSWORD_MESSAGE };

  const token = await issueOneTimeToken(user._id, user.organization_id, 'RESET');
  const mail = buildPasswordResetEmail(user.name, token);
  const delivery = await sendEmail({
    to: user.email,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    template: EMAIL_TEMPLATES.PASSWORD_RESET,
    organizationId: user.organization_id,
    sensitive: true,
    devLink: mail.link,
    metadata: { userId: user._id },
  });

  await recordAudit({
    organizationId: user.organization_id,
    actorId: user._id,
    module: 'AUTH',
    action: 'PASSWORD_RESET_REQUESTED',
    entityType: 'User',
    entityId: user._id,
  });

  return {
    message: FORGOT_PASSWORD_MESSAGE,
    ...(delivery.previewLink ? { previewLink: delivery.previewLink } : {}),
  };
}

async function completeOneTimeSetup(record: TokenRow, newPassword: string, purpose: 'RESET' | 'INVITE', name?: string) {
  const user = await findOne<UserRow>('users', { _id: record.user_id });
  if (!user) throw new BadRequestError('This link is invalid or has expired', 'INVALID_ONE_TIME_TOKEN');
  if (purpose === 'INVITE' && user.status !== 'INVITED') {
    throw new ConflictError('This invitation has already been used', 'INVITE_ALREADY_USED');
  }
  if (purpose === 'RESET' && user.status !== 'ACTIVE') {
    throw new ForbiddenError('This account cannot be reset with a link', 'ACCOUNT_NOT_ACTIVE');
  }

  await updateOne('users', { _id: user._id }, {
    $set: {
      password_hash: hashPassword(newPassword),
      name: name?.trim() || user.name,
      status: 'ACTIVE',
      must_change_password: 0,
      token_version: user.token_version + 1,
      failed_attempts: 0,
      lock_until: null,
      password_changed_at: nowIso(),
      activated_at: purpose === 'INVITE' ? nowIso() : (user as unknown as { activated_at?: string }).activated_at ?? nowIso(),
      updated_at: nowIso(),
    },
  });
  await updateOne('one_time_tokens', { _id: record._id }, { $set: { used_at: nowIso() } });
  await updateMany('refresh_tokens', { user_id: user._id, revoked_at: null }, {
    $set: { revoked_at: nowIso(), revoke_reason: purpose === 'INVITE' ? 'INVITE_ACCEPTED' : 'PASSWORD_RESET' },
  });
  await recordAudit({
    organizationId: user.organization_id,
    actorId: user._id,
    module: 'AUTH',
    action: purpose === 'INVITE' ? 'INVITE_ACCEPTED' : 'PASSWORD_RESET_COMPLETED',
    entityType: 'User',
    entityId: user._id,
  });
  const refreshed = (await findOne<UserRow>('users', { _id: user._id }))!;
  return safeUser(refreshed);
}

export async function resetPassword(token: string, newPassword: string) {
  const record = await findUsableToken(token, 'RESET');
  return {
    user: await completeOneTimeSetup(record, newPassword, 'RESET'),
    message: 'Password reset successfully',
  };
}

export async function acceptInvite(token: string, newPassword: string, name?: string) {
  const record = await findUsableToken(token, 'INVITE');
  return {
    user: await completeOneTimeSetup(record, newPassword, 'INVITE', name),
    message: 'Account activated successfully',
  };
}
