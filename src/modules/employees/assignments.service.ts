import { BadRequestError, NotFoundError } from '../../common/errors.js';
import { findMany, findOne, insertOne, nowIso, updateMany, updateOne, uuid } from '../database/database.js';
import { recordAudit } from '../audit/audit.service.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validateDate(value: string): void {
  if (!DATE_RE.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())) {
    throw new BadRequestError('Dates must use YYYY-MM-DD', 'INVALID_DATE');
  }
}

function dayBefore(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() - 1);
  return value.toISOString().slice(0, 10);
}

export interface AssignmentInput {
  companyId: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  reason?: string;
}

export async function listAssignments(organizationId: string, employeeId: string) {
  const rows = await findMany<Record<string, unknown>>(
    'employee_company_assignments',
    { organization_id: organizationId, employee_id: employeeId },
    { sort: { effective_from: -1 }, limit: 200 },
  );
  return rows.map((row) => ({
    id: row._id,
    companyId: row.company_id,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    reason: row.reason,
    createdAt: row.created_at,
  }));
}

/** Resolves the company that owns an employee's work on a given date. */
export async function companyForDate(organizationId: string, employeeId: string, date: string): Promise<string | null> {
  const assignment = await findOne<{ company_id: string | null }>('employee_company_assignments', {
    organization_id: organizationId,
    employee_id: employeeId,
    effective_from: { $lte: date },
    $or: [{ effective_to: null }, { effective_to: { $gte: date } }],
  }, { sort: { effective_from: -1 } });
  if (assignment) return assignment.company_id;
  const employee = await findOne<{ company_id: string | null }>('employees', { _id: employeeId, organization_id: organizationId });
  return employee?.company_id ?? null;
}

/** Answers: which company owns this employee's work on a specific date? */
export async function companyOnDate(organizationId: string, employeeId: string, date: string) {
  validateDate(date);
  const companyId = await companyForDate(organizationId, employeeId, date);
  const company = companyId
    ? await findOne<{ name: string }>('companies', { _id: companyId, organization_id: organizationId })
    : undefined;
  const employee = await findOne<{ company_id: string | null }>('employees', {
    _id: employeeId,
    organization_id: organizationId,
  });
  return {
    employeeId,
    date,
    companyId,
    companyName: company?.name ?? (companyId ? 'Direct assignment' : 'Organization (direct)'),
    homeCompanyId: employee?.company_id ?? null,
  };
}

export async function createAssignment(
  organizationId: string,
  employeeId: string,
  input: AssignmentInput,
  actorId: string,
  actorRole: string,
) {
  validateDate(input.effectiveFrom);
  if (input.effectiveTo) {
    validateDate(input.effectiveTo);
    if (input.effectiveTo < input.effectiveFrom) throw new BadRequestError('effectiveTo cannot precede effectiveFrom', 'INVALID_RANGE');
  }
  if (!(await findOne('employees', { _id: employeeId, organization_id: organizationId }))) {
    throw new NotFoundError('Employee');
  }
  if (input.companyId && !(await findOne('companies', { _id: input.companyId, organization_id: organizationId }))) {
    throw new BadRequestError('Company does not belong to this organization', 'INVALID_COMPANY');
  }

  // Close overlapping ranges so exactly one assignment is effective on any date.
  const overlaps = await findMany<{ _id: string }>('employee_company_assignments', {
    organization_id: organizationId,
    employee_id: employeeId,
    effective_from: { $lte: input.effectiveTo ?? '9999-12-31' },
    $or: [
      { effective_to: null },
      { effective_to: { $gte: input.effectiveFrom } },
    ],
  });
  for (const overlap of overlaps) {
    await updateOne('employee_company_assignments', { _id: overlap._id }, {
      $set: { effective_to: dayBefore(input.effectiveFrom) },
    });
  }

  const id = uuid();
  await insertOne('employee_company_assignments', {
    _id: id,
    organization_id: organizationId,
    employee_id: employeeId,
    company_id: input.companyId,
    effective_from: input.effectiveFrom,
    effective_to: input.effectiveTo ?? null,
    reason: input.reason?.trim() || null,
    created_by: actorId,
    created_at: nowIso(),
  });

  // Only an ongoing assignment changes the employee's "home" company.
  // A one-day/temporary override must not become the fallback after it ends.
  const today = nowIso().slice(0, 10);
  if (!input.effectiveTo && input.effectiveFrom <= today) {
    await updateOne('employees', { _id: employeeId, organization_id: organizationId }, {
      $set: { company_id: input.companyId, updated_at: nowIso() },
    });
  }

  // Keep attendance already recorded in the affected range consistent.
  await updateMany('attendance_records', {
    organization_id: organizationId,
    employee_id: employeeId,
    record_date: { $gte: input.effectiveFrom, $lte: input.effectiveTo ?? '9999-12-31' },
  }, { $set: { company_id: input.companyId, updated_at: nowIso() } });

  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'EMPLOYEE',
    action: 'EMPLOYEE_COMPANY_ASSIGNED',
    entityType: 'Employee',
    entityId: employeeId,
    newValues: { companyId: input.companyId, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, reason: input.reason, attendanceSynced: true },
  });
  return { id, companyId: input.companyId, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo ?? null };
}
