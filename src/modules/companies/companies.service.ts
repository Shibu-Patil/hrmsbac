import { ConflictError, NotFoundError } from '../../common/errors.js';
import { findMany, findOne, insertOne, jsonParse, nowIso, updateOne, uuid } from '../database/database.js';
import { recordAudit } from '../audit/audit.service.js';
import type { CompanyDoc } from './companies.schema.js';

type CompanyRow = CompanyDoc;

function toPublic(row: CompanyRow) {
  return {
    id: row._id,
    code: row.code,
    name: row.name,
    status: row.status,
    settings: jsonParse<Record<string, unknown>>(row.settings, {}),
    createdAt: row.created_at,
  };
}

export async function listCompanies(organizationId: string) {
  const rows = await findMany<CompanyRow>('companies', { organization_id: organizationId }, { sort: { created_at: 1 } });
  return rows.map(toPublic);
}

export async function getCompany(organizationId: string, companyId: string) {
  const row = await findOne<CompanyRow>('companies', { _id: companyId, organization_id: organizationId });
  if (!row) throw new NotFoundError('Company');
  return toPublic(row);
}

export async function createCompany(
  organizationId: string,
  input: { name: string; code: string; settings?: Record<string, unknown> },
  actorId: string,
  actorRole: string,
) {
  const code = input.code.toUpperCase();
  if (await findOne('companies', { organization_id: organizationId, code })) {
    throw new ConflictError('A company with this code already exists');
  }
  const id = uuid();
  const timestamp = nowIso();
  await insertOne('companies', {
    _id: id,
    organization_id: organizationId,
    code,
    name: input.name,
    status: 'ACTIVE',
    settings: input.settings ?? {},
    created_at: timestamp,
    updated_at: timestamp,
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'COMPANY',
    action: 'COMPANY_CREATED',
    entityType: 'Company',
    entityId: id,
    newValues: { name: input.name, code },
  });
  return getCompany(organizationId, id);
}

export async function setCompanyStatus(
  organizationId: string,
  companyId: string,
  status: string,
  actorId: string,
  actorRole: string,
) {
  const company = await getCompany(organizationId, companyId);
  await updateOne('companies', { _id: companyId, organization_id: organizationId }, {
    $set: { status, updated_at: nowIso() },
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'COMPANY',
    action: 'COMPANY_STATUS_CHANGED',
    entityType: 'Company',
    entityId: companyId,
    oldValues: { status: company.status },
    newValues: { status },
  });
  return getCompany(organizationId, companyId);
}
