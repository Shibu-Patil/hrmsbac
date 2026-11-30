import { env } from '../../config/env.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../common/errors.js';
import { hashToken, randomToken, UNUSABLE_PASSWORD_HASH, uuid } from '../../common/crypto.js';
import { countDocs, findMany, findOne, insertOne, jsonParse, nowIso, updateOne, updateMany } from '../database/database.js';
import { buildApprovalEmail, buildRejectionEmail, buildRegistrationNotice, buildSuspensionEmail } from '../../notifications/templates.js';
import { EMAIL_TEMPLATES, sendEmail } from '../../notifications/email.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { ROLES } from '../../middleware/auth.js';
import type { OrganizationDoc, OrgStatus } from './organizations.schema.js';
import type { UserDoc } from '../auth/auth.schema.js';

export const ORG_STATUSES = ['PENDING', 'APPROVED', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'ARCHIVED'] as const;
export type { OrgStatus };

type OrgRow = OrganizationDoc;
type UserRow = UserDoc;

export interface RegisterOrganizationInput {
  name: string;
  legalName?: string;
  email: string;
  phone: string;
  address?: Record<string, string>;
  adminName: string;
  adminEmail: string;
  adminPhone?: string;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function generateOrgCode(name: string): string {
  const prefix = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5).padEnd(3, 'X');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const suffix = Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  return `${prefix}-${suffix}`;
}

async function uniqueOrgCode(name: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = generateOrgCode(name);
    if (!(await findOne('organizations', { code: candidate }))) return candidate;
  }
  throw new Error('Unable to generate a unique organization code');
}

export async function getOrganizationRow(id: string): Promise<OrgRow> {
  const org = await findOne<OrgRow>('organizations', { _id: id });
  if (!org) throw new NotFoundError('Organization');
  return org;
}

export async function getOrganizationByCode(code: string): Promise<OrgRow | undefined> {
  return findOne<OrgRow>('organizations', { code: code.trim().toUpperCase() });
}

export function toPublicOrganization(org: OrgRow) {
  return {
    id: org._id,
    code: org.code,
    name: org.name,
    legalName: org.legal_name,
    email: org.email,
    phone: org.phone,
    address: jsonParse<Record<string, string>>(org.address, {}),
    adminName: org.admin_name,
    adminEmail: org.admin_email,
    adminPhone: org.admin_phone,
    status: org.status,
    statusHistory: org.status_history ?? [],
    rejectionReason: org.rejection_reason,
    approvedAt: org.approved_at,
    adminUserId: org.admin_user_id,
    createdAt: org.created_at,
    updatedAt: org.updated_at,
  };
}

export async function registerOrganization(
  input: RegisterOrganizationInput,
): Promise<ReturnType<typeof toPublicOrganization>> {
  const email = normalizeEmail(input.email);
  const adminEmail = normalizeEmail(input.adminEmail);
  if (await findOne('organizations', { email })) {
    throw new ConflictError('An organization with this email is already registered');
  }
  if (await findOne('users', { email: adminEmail, organization_id: null })) {
    throw new ConflictError('This email belongs to a platform account');
  }

  const id = uuid();
  const timestamp = nowIso();
  await insertOne('organizations', {
    _id: id,
    code: await uniqueOrgCode(input.name),
    name: input.name,
    legal_name: input.legalName ?? null,
    email,
    phone: input.phone,
    address: input.address ?? {},
    admin_name: input.adminName,
    admin_email: adminEmail,
    admin_phone: input.adminPhone ?? null,
    status: 'PENDING',
    status_history: [{ status: 'PENDING', changedBy: null, changedAt: timestamp, reason: 'Registration submitted' }],
    rejection_reason: null,
    approved_by: null,
    approved_at: null,
    admin_user_id: null,
    created_at: timestamp,
    updated_at: timestamp,
  });

  const org = await getOrganizationRow(id);
  await recordAudit({
    organizationId: id,
    module: 'ORGANIZATION',
    action: 'ORGANIZATION_REGISTERED',
    entityType: 'Organization',
    entityId: id,
    newValues: { name: org.name, email: org.email, status: org.status },
  });

  const notice = buildRegistrationNotice({
    name: org.name,
    code: org.code,
    adminName: org.admin_name,
    adminEmail: org.admin_email,
  });
  await notifySuperAdmin(notice.subject, notice.text, EMAIL_TEMPLATES.ORGANIZATION_REGISTERED, {
    organizationId: id,
  }, notice.html);
  return toPublicOrganization(org);
}

async function notifySuperAdmin(
  subject: string,
  text: string,
  template: string,
  metadata: Record<string, unknown>,
  html?: string,
) {
  const superAdmin = await findOne<UserRow>('users', {
    role: ROLES.SUPER_ADMIN,
    status: 'ACTIVE',
    organization_id: null,
  });
  if (!superAdmin) {
    console.warn('[notify] No active SUPER_ADMIN found; notification skipped');
    return;
  }
  await sendEmail({ to: superAdmin.email, subject, text, html, template, metadata });
}

async function issueInvite(userId: string, organizationId: string, actorId: string): Promise<string> {
  await updateMany('one_time_tokens', { user_id: userId, purpose: 'INVITE', used_at: null }, { $set: { used_at: nowIso() } });
  const token = randomToken(32);
  await insertOne('one_time_tokens', {
    _id: uuid(),
    user_id: userId,
    organization_id: organizationId,
    purpose: 'INVITE',
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + env.inviteTokenTtlHours * 60 * 60 * 1000).toISOString(),
    requested_by: actorId,
    created_at: nowIso(),
    used_at: null,
  });
  return token;
}

async function provisionOwner(org: OrgRow, actorId: string): Promise<string | undefined> {
  const adminEmail = normalizeEmail(org.admin_email);
  let user = await findOne<UserRow>('users', { organization_id: org._id, email: adminEmail });
  if (!user) {
    const userId = uuid();
    const timestamp = nowIso();
    await insertOne('users', {
      _id: userId,
      organization_id: org._id,
      email: adminEmail,
      name: org.admin_name,
      password_hash: UNUSABLE_PASSWORD_HASH,
      role: ROLES.ORG_OWNER,
      status: 'INVITED',
      phone: org.admin_phone ?? null,
      must_change_password: 1,
      token_version: 0,
      failed_attempts: 0,
      lock_until: null,
      invited_by: actorId,
      invited_at: timestamp,
      created_at: timestamp,
      updated_at: timestamp,
    });
    user = (await findOne<UserDoc>('users', { _id: userId }))!;
  }
  await updateOne('organizations', { _id: org._id }, { $set: { admin_user_id: user._id } });

  const token = await issueInvite(user._id, org._id, actorId);
  const mail = buildApprovalEmail(org, user.name, token);
  const metadata = { organizationId: org._id, userId: user._id };
  const delivery = await sendEmail({
    to: user.email,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    template: EMAIL_TEMPLATES.ADMIN_INVITE,
    organizationId: org._id,
    sensitive: true,
    devLink: mail.link,
    metadata,
  });

  // Also notify the organization's official inbox with the same link.
  const orgEmail = normalizeEmail(org.email);
  if (orgEmail !== user.email) {
    await sendEmail({
      to: orgEmail,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      template: EMAIL_TEMPLATES.ADMIN_INVITE,
      organizationId: org._id,
      sensitive: true,
      devLink: mail.link,
      metadata,
    });
  }
  return delivery.previewLink;
}

export interface Actor {
  id: string;
  role: string;
}

function assertSuperAdmin(actor: Actor): void {
  if (actor.role !== ROLES.SUPER_ADMIN) throw new ForbiddenError('Platform administrator access required');
}

export async function approveOrganization(
  id: string,
  actor: Actor,
  note?: string,
): Promise<{ organization: ReturnType<typeof toPublicOrganization>; previewLink?: string }> {
  assertSuperAdmin(actor);
  const org = await getOrganizationRow(id);
  if (org.status !== 'PENDING' && org.status !== 'APPROVED') {
    throw new ConflictError(`Cannot approve an organization in ${org.status} status`, 'INVALID_STATUS_TRANSITION');
  }

  const previewLink = await provisionOwner(org, actor.id);
  const timestamp = nowIso();
  const statusHistory = [
    ...(org.status_history ?? []),
    { status: 'APPROVED' as OrgStatus, changedBy: actor.id, changedAt: timestamp, reason: note ?? 'Approved by platform administrator' },
    { status: 'ACTIVE' as OrgStatus, changedBy: actor.id, changedAt: timestamp },
  ];
  await updateOne('organizations', { _id: id }, {
    $set: {
      status: 'ACTIVE',
      approved_by: actor.id,
      approved_at: timestamp,
      rejection_reason: null,
      status_history: statusHistory,
      updated_at: timestamp,
    },
  });

  await recordAudit({
    organizationId: id,
    actorId: actor.id,
    actorRole: actor.role,
    module: 'PLATFORM',
    action: 'ORGANIZATION_APPROVED',
    entityType: 'Organization',
    entityId: id,
    oldValues: { status: org.status },
    newValues: { status: 'ACTIVE', note },
  });

  return { organization: toPublicOrganization(await getOrganizationRow(id)), previewLink };
}

export async function rejectOrganization(id: string, reason: string, actor: Actor) {
  assertSuperAdmin(actor);
  const org = await getOrganizationRow(id);
  if (org.status !== 'PENDING' && org.status !== 'APPROVED') {
    throw new ConflictError(`Cannot reject an organization in ${org.status} status`, 'INVALID_STATUS_TRANSITION');
  }
  await updateOne('organizations', { _id: id }, {
    $set: {
      status: 'REJECTED',
      rejection_reason: reason,
      status_history: [...(org.status_history ?? []), { status: 'REJECTED' as OrgStatus, changedBy: actor.id, changedAt: nowIso(), reason }],
      updated_at: nowIso(),
    },
  });
  await updateMany('one_time_tokens', { organization_id: id, used_at: null }, { $set: { used_at: nowIso() } });
  await updateMany('users', { organization_id: id, status: 'INVITED' }, { $set: { status: 'INACTIVE' } });

  await recordAudit({
    organizationId: id,
    actorId: actor.id,
    actorRole: actor.role,
    module: 'PLATFORM',
    action: 'ORGANIZATION_REJECTED',
    entityType: 'Organization',
    entityId: id,
    oldValues: { status: org.status },
    newValues: { status: 'REJECTED', reason },
  });

  const mail = buildRejectionEmail(org.name, reason);
  await sendEmail({
    to: org.admin_email,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    template: EMAIL_TEMPLATES.ORGANIZATION_REJECTED,
    organizationId: id,
  });
  return toPublicOrganization(await getOrganizationRow(id));
}

export async function suspendOrganization(id: string, reason: string, actor: Actor) {
  assertSuperAdmin(actor);
  const org = await getOrganizationRow(id);
  if (org.status !== 'ACTIVE') throw new ConflictError('Only active organizations can be suspended', 'INVALID_STATUS_TRANSITION');
  await updateOne('organizations', { _id: id }, {
    $set: {
      status: 'SUSPENDED',
      status_history: [...(org.status_history ?? []), { status: 'SUSPENDED' as OrgStatus, changedBy: actor.id, changedAt: nowIso(), reason }],
      updated_at: nowIso(),
    },
  });
  await updateMany('users', { organization_id: id }, { $inc: { token_version: 1 } });
  await updateMany('one_time_tokens', { organization_id: id, used_at: null }, { $set: { used_at: nowIso() } });

  await recordAudit({
    organizationId: id,
    actorId: actor.id,
    actorRole: actor.role,
    module: 'PLATFORM',
    action: 'ORGANIZATION_SUSPENDED',
    entityType: 'Organization',
    entityId: id,
    oldValues: { status: org.status },
    newValues: { status: 'SUSPENDED', reason },
  });
  const mail = buildSuspensionEmail(org.name, reason);
  await sendEmail({
    to: org.admin_email,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    template: EMAIL_TEMPLATES.ORGANIZATION_SUSPENDED,
    organizationId: id,
  });
  return toPublicOrganization(await getOrganizationRow(id));
}

export async function reactivateOrganization(id: string, actor: Actor, note?: string) {
  assertSuperAdmin(actor);
  const org = await getOrganizationRow(id);
  if (org.status !== 'SUSPENDED') throw new ConflictError('Only suspended organizations can be reactivated', 'INVALID_STATUS_TRANSITION');
  await updateOne('organizations', { _id: id }, {
    $set: {
      status: 'ACTIVE',
      status_history: [...(org.status_history ?? []), { status: 'ACTIVE' as OrgStatus, changedBy: actor.id, changedAt: nowIso(), reason: note ?? 'Reactivated' }],
      updated_at: nowIso(),
    },
  });
  await recordAudit({
    organizationId: id,
    actorId: actor.id,
    actorRole: actor.role,
    module: 'PLATFORM',
    action: 'ORGANIZATION_REACTIVATED',
    entityType: 'Organization',
    entityId: id,
    oldValues: { status: org.status },
    newValues: { status: 'ACTIVE', note },
  });
  return toPublicOrganization(await getOrganizationRow(id));
}

export async function resendOwnerInvite(id: string, actor: Actor): Promise<{ message: string; previewLink?: string }> {
  assertSuperAdmin(actor);
  const org = await getOrganizationRow(id);
  if (org.status !== 'ACTIVE' && org.status !== 'APPROVED') {
    throw new BadRequestError('Invites can only be sent for approved organizations');
  }
  if (!org.admin_user_id) throw new NotFoundError('Organization administrator');
  const user = await findOne<UserRow>('users', { _id: org.admin_user_id, organization_id: id });
  if (!user) throw new NotFoundError('Organization administrator');
  if (user.status !== 'INVITED') throw new ConflictError('Administrator has already activated the account');

  const token = await issueInvite(user._id, org._id, actor.id);
  const mail = buildApprovalEmail(org, user.name, token);
  const delivery = await sendEmail({
    to: user.email,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    template: EMAIL_TEMPLATES.ADMIN_INVITE,
    organizationId: org._id,
    sensitive: true,
    devLink: mail.link,
    metadata: { organizationId: org._id, userId: user._id },
  });
  await recordAudit({
    organizationId: id,
    actorId: actor.id,
    actorRole: actor.role,
    module: 'PLATFORM',
    action: 'ADMIN_INVITE_RESENT',
    entityType: 'User',
    entityId: user._id,
  });
  return { message: 'Invitation email sent', previewLink: delivery.previewLink };
}

export async function listOrganizations(query: { status?: string; search?: string }) {
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.search) {
    const regex = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: regex }, { code: regex }, { email: regex }, { admin_email: regex }];
  }
  const rows = await findMany<OrgRow>('organizations', filter, { sort: { created_at: -1 } });
  return rows.map(toPublicOrganization);
}

export async function updateOrganizationProfile(id: string, input: Record<string, unknown>, actorId: string) {
  const org = await getOrganizationRow(id);
  const allowed = ['name', 'legal_name', 'phone', 'address'] as const;
  const previous: Record<string, unknown> = {};
  const $set: Record<string, unknown> = { updated_at: nowIso() };
  for (const key of allowed) {
    if (input[key] !== undefined) {
      previous[key] = org[key];
      $set[key] = input[key];
    }
  }
  await updateOne('organizations', { _id: id }, { $set });
  await recordAudit({
    organizationId: id,
    actorId,
    module: 'ORGANIZATION',
    action: 'ORGANIZATION_PROFILE_UPDATED',
    entityType: 'Organization',
    entityId: id,
    oldValues: previous,
    newValues: input,
  });
  return toPublicOrganization(await getOrganizationRow(id));
}

export async function getOrganizationOverview(organizationId: string) {
  const org = await getOrganizationRow(organizationId);
  const [companiesActive, companiesTotal, employees, users, departments] = await Promise.all([
    countDocs('companies', { organization_id: organizationId, status: 'ACTIVE' }),
    countDocs('companies', { organization_id: organizationId }),
    findMany<{ status: string }>('employees', { organization_id: organizationId }),
    countDocs('users', { organization_id: organizationId, status: 'ACTIVE' }),
    findMany<{ department: string | null }>('employees', { organization_id: organizationId, status: 'ACTIVE' }),
  ]);
  const departmentCounts = new Map<string, number>();
  for (const employee of departments) {
    const key = employee.department || 'Unassigned';
    departmentCounts.set(key, (departmentCounts.get(key) ?? 0) + 1);
  }
  return {
    companies: { total: companiesTotal, active: companiesActive },
    employees: {
      total: employees.length,
      active: employees.filter((e) => e.status === 'ACTIVE').length,
      inactive: employees.filter((e) => e.status === 'INACTIVE').length,
    },
    users,
    departmentDistribution: Array.from(departmentCounts, ([department, count]) => ({ department, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
    organization: { name: org.name, code: org.code },
  };
}

export async function getPlatformOverview() {
  const [rows, recent, users, employees] = await Promise.all([
    findMany<{ status: OrgStatus }>('organizations', {}),
    findMany<OrgRow>('organizations', {}, { sort: { created_at: -1 }, limit: 8 }),
    countDocs('users', { organization_id: { $ne: null } }),
    countDocs('employees', {}),
  ]);
  const byStatus: Record<string, number> = {};
  for (const row of rows) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
  return {
    organizations: {
      total: rows.length,
      pending: byStatus.PENDING ?? 0,
      approved: byStatus.APPROVED ?? 0,
      active: byStatus.ACTIVE ?? 0,
      rejected: byStatus.REJECTED ?? 0,
      suspended: byStatus.SUSPENDED ?? 0,
    },
    totals: { users, employees },
    recentOrganizations: recent.map((org) => ({
      id: org._id,
      name: org.name,
      code: org.code,
      status: org.status,
      adminEmail: org.admin_email,
      createdAt: org.created_at,
    })),
  };
}
