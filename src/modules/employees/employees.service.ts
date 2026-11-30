import { BadRequestError, NotFoundError } from '../../common/errors.js';
import { countDocs, findMany, findOne, insertOne, jsonParse, nowIso, updateOne, uuid } from '../database/database.js';
import { recordAudit } from '../audit/audit.service.js';
import { getEffectiveValue } from '../configuration/configuration.service.js';
import type { EmployeeDoc } from './employees.schema.js';

type EmployeeRow = EmployeeDoc;

function toPublic(row: EmployeeRow) {
  return {
    id: row._id,
    employeeCode: row.employee_code,
    fullName: row.full_name,
    email: row.email,
    companyId: row.company_id,
    department: row.department,
    designation: row.designation,
    status: row.status,
    joiningDate: row.joining_date,
    createdAt: row.created_at,
  };
}

async function generateEmployeeCode(organizationId: string, companyId: string | null): Promise<string> {
  const template = String(await getEffectiveValue(organizationId, companyId, 'employeeIdFormat'));
  const count = await countDocs('employees', { organization_id: organizationId });
  const number = String(count + 1).padStart(4, '0');
  return template
    .replaceAll('{YEAR}', String(new Date().getFullYear()))
    .replaceAll('{COMPANY}', companyId ? companyId.slice(0, 3).toUpperCase() : 'ORG')
    .replaceAll('{NUMBER}', number);
}

export async function listEmployees(
  organizationId: string,
  query: { search?: string; companyId?: string; status?: string; department?: string },
) {
  const filter: Record<string, unknown> = { organization_id: organizationId };
  if (query.companyId === 'NONE') filter.company_id = null;
  else if (query.companyId) filter.company_id = query.companyId;
  if (query.status) filter.status = query.status;
  if (query.department) filter.department = query.department;
  if (query.search) {
    const regex = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ full_name: regex }, { employee_code: regex }, { email: regex }];
  }
  const rows = await findMany<EmployeeRow>('employees', filter, { sort: { created_at: -1 }, limit: 500 });
  return rows.map(toPublic);
}

export async function getEmployee(organizationId: string, employeeId: string) {
  const row = await findOne<EmployeeRow>('employees', { _id: employeeId, organization_id: organizationId });
  if (!row) throw new NotFoundError('Employee');
  return toPublic(row);
}

export interface CreateEmployeeInput {
  fullName: string;
  email?: string;
  companyId?: string | null;
  department?: string;
  designation?: string;
  joiningDate?: string;
}

export async function createEmployee(
  organizationId: string,
  input: CreateEmployeeInput,
  actorId: string,
  actorRole: string,
) {
  if (input.companyId && !(await findOne('companies', { _id: input.companyId, organization_id: organizationId }))) {
    throw new BadRequestError('Company does not belong to this organization', 'INVALID_COMPANY');
  }
  const id = uuid();
  const timestamp = nowIso();
  const code = await generateEmployeeCode(organizationId, input.companyId ?? null);
  await insertOne('employees', {
    _id: id,
    organization_id: organizationId,
    company_id: input.companyId ?? null,
    employee_code: code,
    full_name: input.fullName,
    email: input.email ?? null,
    department: input.department ?? null,
    designation: input.designation ?? null,
    status: 'ACTIVE',
    joining_date: input.joiningDate ?? null,
    created_at: timestamp,
    updated_at: timestamp,
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'EMPLOYEE',
    action: 'EMPLOYEE_CREATED',
    entityType: 'Employee',
    entityId: id,
    newValues: { employeeCode: code, fullName: input.fullName, companyId: input.companyId },
  });
  return getEmployee(organizationId, id);
}

/** Status changes preserve history; records are never hard-deleted. */
export async function setEmployeeStatus(
  organizationId: string,
  employeeId: string,
  status: string,
  actorId: string,
  actorRole: string,
) {
  const employee = await getEmployee(organizationId, employeeId);
  await updateOne('employees', { _id: employeeId, organization_id: organizationId }, {
    $set: { status, updated_at: nowIso() },
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'EMPLOYEE',
    action: 'EMPLOYEE_STATUS_CHANGED',
    entityType: 'Employee',
    entityId: employeeId,
    oldValues: { status: employee.status },
    newValues: { status },
  });
  return getEmployee(organizationId, employeeId);
}

/** Transfer keeps the original company assignment in the audit history. */
export async function transferEmployee(
  organizationId: string,
  employeeId: string,
  companyId: string | null,
  actorId: string,
  actorRole: string,
) {
  const employee = await getEmployee(organizationId, employeeId);
  if (companyId && !(await findOne('companies', { _id: companyId, organization_id: organizationId }))) {
    throw new BadRequestError('Company does not belong to this organization', 'INVALID_COMPANY');
  }
  await updateOne('employees', { _id: employeeId, organization_id: organizationId }, {
    $set: { company_id: companyId, updated_at: nowIso() },
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'EMPLOYEE',
    action: 'EMPLOYEE_TRANSFERRED',
    entityType: 'Employee',
    entityId: employeeId,
    oldValues: { companyId: employee.companyId },
    newValues: { companyId },
  });
  return getEmployee(organizationId, employeeId);
}

export async function getEmployeeHistory(organizationId: string, employeeId: string) {
  await getEmployee(organizationId, employeeId);
  const rows = await findMany<Record<string, unknown>>('audit_logs', {
    organization_id: organizationId,
    entity_id: employeeId,
  }, { sort: { created_at: -1 } });
  return rows.map((row) => ({
    id: row._id,
    action: row.action,
    module: row.module,
    entityType: row.entity_type,
    oldValues: jsonParse(row.old_values, null),
    newValues: jsonParse(row.new_values, null),
    reason: row.reason,
    createdAt: row.created_at,
  }));
}
