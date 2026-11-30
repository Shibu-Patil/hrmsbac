import { BadRequestError, NotFoundError } from '../../common/errors.js';
import { findMany, findOne, insertOne, nowIso, updateMany, updateOne, uuid } from '../database/database.js';
import { recordAudit } from '../audit/audit.service.js';
import { evaluateFormula } from './formula.js';
import type { EmployeeSalaryDoc, PayFrequency, PayrollSettingsDoc, SalaryComponentDef, StatutoryRule } from './payroll.schema.js';

type SettingsView = Pick<
  PayrollSettingsDoc,
  'pay_frequency' | 'cutoff_days' | 'currency' | 'working_days_per_month' | 'prorate_by_attendance' | 'components' | 'statutory'
>;

const DEFAULT_SETTINGS: SettingsView = {
  pay_frequency: 'MONTHLY',
  cutoff_days: [],
  currency: 'INR',
  working_days_per_month: 26,
  prorate_by_attendance: true,
  components: [
    { code: 'basic', label: 'Basic', type: 'EARNING', calculation: 'FIXED', value: 0 },
    { code: 'hra', label: 'House Rent Allowance', type: 'EARNING', calculation: 'PERCENTAGE', value: 20, base: 'basic' },
  ],
  statutory: {
    pf: { enabled: true, percentage: 12, baseComponent: 'basic', ceiling: 1800 },
  },
};

function validateDate(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())) {
    throw new BadRequestError('Dates must use YYYY-MM-DD', 'INVALID_DATE');
  }
}

function shifted(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export interface PayrollSettingsInput {
  companyId?: string | null;
  effectiveFrom?: string;
  payFrequency?: PayFrequency;
  cutoffDays?: number[];
  currency?: string;
  workingDaysPerMonth?: number;
  prorateByAttendance?: boolean;
  components?: SalaryComponentDef[];
  statutory?: Record<string, StatutoryRule>;
}

export async function getPayrollSettings(
  organizationId: string,
  companyId: string | null,
  date: string,
): Promise<{ settings: SettingsView; source: string }> {
  const own = await findOne<PayrollSettingsDoc>(
    'payroll_settings',
    { organization_id: organizationId, company_id: companyId, effective_from: { $lte: date } },
    { sort: { effective_from: -1 } },
  );
  if (own) {
    return {
      settings: { ...own, prorate_by_attendance: own.prorate_by_attendance ?? true },
      source: companyId ? 'COMPANY' : 'ORGANIZATION',
    };
  }
  if (companyId) {
    const inherited = await findOne<PayrollSettingsDoc>(
      'payroll_settings',
      { organization_id: organizationId, company_id: null, effective_from: { $lte: date } },
      { sort: { effective_from: -1 } },
    );
    if (inherited) {
      return {
        settings: { ...inherited, prorate_by_attendance: inherited.prorate_by_attendance ?? true },
        source: 'ORGANIZATION',
      };
    }
  }
  return { settings: DEFAULT_SETTINGS, source: 'GLOBAL' };
}

export async function listPayrollSettings(organizationId: string) {
  const rows = await findMany<PayrollSettingsDoc>('payroll_settings', { organization_id: organizationId }, {
    sort: { effective_from: -1 },
    limit: 200,
  });
  return rows.map((row) => ({
    id: row._id,
    companyId: row.company_id,
    effectiveFrom: row.effective_from,
    version: row.version,
    payFrequency: row.pay_frequency,
    cutoffDays: row.cutoff_days,
    currency: row.currency,
    workingDaysPerMonth: row.working_days_per_month,
    prorateByAttendance: row.prorate_by_attendance ?? true,
    components: row.components,
    statutory: row.statutory,
    createdAt: row.created_at,
  }));
}

export async function upsertPayrollSettings(
  organizationId: string,
  input: PayrollSettingsInput,
  actorId: string,
  actorRole: string,
) {
  const companyId = input.companyId ?? null;
  const effectiveFrom = input.effectiveFrom ?? nowIso().slice(0, 10);
  validateDate(effectiveFrom);
  if (companyId && !(await findOne('companies', { _id: companyId, organization_id: organizationId }))) {
    throw new BadRequestError('Company does not belong to this organization', 'INVALID_COMPANY');
  }
  if (input.payFrequency && !['MONTHLY', 'FORTNIGHTLY', 'WEEKLY', 'CUSTOM'].includes(input.payFrequency)) {
    throw new BadRequestError('Invalid pay frequency', 'INVALID_FREQUENCY');
  }
  if (input.cutoffDays && (input.cutoffDays.length < 2 || input.cutoffDays.some((day) => day < 1 || day > 31))) {
    throw new BadRequestError('cutoffDays needs at least two days between 1 and 31', 'INVALID_CUTOFFS');
  }
  // Validate formulas before persisting. Any component code may be referenced,
  // including components defined later in the list.
  const formulaVariables: Record<string, number> = {
    basic: 1,
    daysInPeriod: 1,
    workingDays: 1,
  };
  for (const component of input.components ?? []) formulaVariables[component.code] = 1;
  for (const component of input.components ?? []) {
    if (component.calculation === 'FORMULA') evaluateFormula(String(component.value), formulaVariables);
  }

  const existing = await findOne<{ version: number }>(
    'payroll_settings',
    { organization_id: organizationId, company_id: companyId, effective_from: effectiveFrom },
    { sort: { version: -1 } },
  );
  const id = uuid();
  await insertOne('payroll_settings', {
    _id: id,
    organization_id: organizationId,
    company_id: companyId,
    effective_from: effectiveFrom,
    version: (existing?.version ?? 0) + 1,
    pay_frequency: input.payFrequency ?? DEFAULT_SETTINGS.pay_frequency,
    cutoff_days: input.cutoffDays ?? DEFAULT_SETTINGS.cutoff_days,
    currency: input.currency ?? DEFAULT_SETTINGS.currency,
    working_days_per_month: input.workingDaysPerMonth ?? DEFAULT_SETTINGS.working_days_per_month,
    prorate_by_attendance: input.prorateByAttendance ?? true,
    components: input.components ?? DEFAULT_SETTINGS.components,
    statutory: input.statutory ?? DEFAULT_SETTINGS.statutory,
    created_by: actorId,
    created_at: nowIso(),
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'PAYROLL',
    action: 'PAYROLL_SETTINGS_SAVED',
    entityType: 'PayrollSettings',
    entityId: id,
    newValues: { companyId, effectiveFrom, payFrequency: input.payFrequency, cutoffDays: input.cutoffDays },
  });
  return { id, companyId, effectiveFrom, version: (existing?.version ?? 0) + 1 };
}

export interface SalaryInput {
  employeeId: string;
  amounts: Record<string, number>;
  effectiveFrom?: string;
  effectiveTo?: string | null;
  currency?: string;
}

export async function upsertEmployeeSalary(
  organizationId: string,
  input: SalaryInput,
  actorId: string,
  actorRole: string,
) {
  const effectiveFrom = input.effectiveFrom ?? nowIso().slice(0, 10);
  validateDate(effectiveFrom);
  if (input.effectiveTo) validateDate(input.effectiveTo);
  if (!(await findOne('employees', { _id: input.employeeId, organization_id: organizationId }))) {
    throw new NotFoundError('Employee');
  }
  for (const amount of Object.values(input.amounts)) {
    if (!Number.isFinite(amount) || amount < 0) throw new BadRequestError('Salary amounts must be non-negative numbers', 'INVALID_AMOUNT');
  }
  await updateMany('employee_salary_assignments', {
    organization_id: organizationId,
    employee_id: input.employeeId,
    effective_to: null,
  }, { $set: { effective_to: shifted(effectiveFrom, -1) } });

  const id = uuid();
  await insertOne('employee_salary_assignments', {
    _id: id,
    organization_id: organizationId,
    employee_id: input.employeeId,
    amounts: input.amounts,
    effective_from: effectiveFrom,
    effective_to: input.effectiveTo ?? null,
    currency: input.currency ?? null,
    created_by: actorId,
    created_at: nowIso(),
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'PAYROLL',
    action: 'EMPLOYEE_SALARY_ASSIGNED',
    entityType: 'Employee',
    entityId: input.employeeId,
    newValues: { amounts: input.amounts, effectiveFrom },
  });
  return { id, employeeId: input.employeeId, effectiveFrom, amounts: input.amounts };
}

export async function listEmployeeSalaries(organizationId: string, employeeId?: string) {
  const rows = await findMany<EmployeeSalaryDoc>(
    'employee_salary_assignments',
    employeeId ? { organization_id: organizationId, employee_id: employeeId } : { organization_id: organizationId },
    { sort: { effective_from: -1 }, limit: 200 },
  );
  return rows.map((row) => ({
    id: row._id,
    employeeId: row.employee_id,
    amounts: row.amounts,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    currency: row.currency,
  }));
}

interface AssignmentLite {
  company_id: string | null;
  effective_from: string;
  effective_to: string | null;
}

function resolveCompany(assignments: AssignmentLite[], fallback: string | null, date: string): string | null {
  const sorted = [...assignments].sort((a, b) => b.effective_from.localeCompare(a.effective_from));
  const match = sorted.find(
    (item) => item.effective_from <= date && (!item.effective_to || item.effective_to >= date),
  );
  return match ? match.company_id : fallback;
}

function derivePeriod(settings: SettingsView, anchor: string): { start: string; end: string } {
  const [year, month] = anchor.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthStart = `${anchor.slice(0, 7)}-01`;
  const monthEnd = `${anchor.slice(0, 7)}-${String(lastDay).padStart(2, '0')}`;
  if (settings.pay_frequency === 'MONTHLY') return { start: monthStart, end: monthEnd };
  if (settings.pay_frequency === 'WEEKLY') return { start: shifted(anchor, -6), end: anchor };
  if (settings.cutoff_days.length >= 2) {
    const [startDay, endDay] = settings.cutoff_days;
    const day = Number(anchor.slice(8, 10));
    return day <= endDay
      ? {
          start: `${anchor.slice(0, 7)}-${String(startDay).padStart(2, '0')}`,
          end: `${anchor.slice(0, 7)}-${String(endDay).padStart(2, '0')}`,
        }
      : { start: `${anchor.slice(0, 7)}-${String(endDay + 1).padStart(2, '0')}`, end: monthEnd };
  }
  return { start: monthStart, end: monthEnd };
}

export interface PreviewQuery {
  employeeId?: string;
  companyId?: string | null;
  periodStart?: string;
  periodEnd?: string;
  anchorDate?: string;
}

export async function previewPayroll(organizationId: string, query: PreviewQuery, actorId: string, actorRole: string) {
  const anchor = query.anchorDate ?? nowIso().slice(0, 10);
  const baseSettings = await getPayrollSettings(organizationId, query.companyId ?? null, anchor);
  const period = query.periodStart && query.periodEnd
    ? { start: query.periodStart, end: query.periodEnd }
    : derivePeriod(baseSettings.settings, anchor);
  validateDate(period.start);
  validateDate(period.end);
  if (period.end < period.start) throw new BadRequestError('periodEnd cannot precede periodStart', 'INVALID_RANGE');

  const employeeFilter: Record<string, unknown> = { organization_id: organizationId, status: 'ACTIVE' };
  if (query.employeeId) employeeFilter._id = query.employeeId;
  const employees = await findMany<{ _id: string; full_name: string; employee_code: string; company_id: string | null }>(
    'employees',
    employeeFilter,
    { limit: 500 },
  );

  const rows = [];
  for (const employee of employees) {
    const assignments = await findMany<AssignmentLite>('employee_company_assignments', {
      organization_id: organizationId,
      employee_id: employee._id,
      effective_from: { $lte: period.end },
      $or: [{ effective_to: null }, { effective_to: { $gte: period.start } }],
    });
    const dominantCompany = resolveCompany(assignments, employee.company_id, period.end);
    if (query.companyId && dominantCompany !== query.companyId) continue;

    const companyDays: Record<string, number> = {};
    const loopStart = new Date(`${period.start}T00:00:00Z`);
    const loopEnd = new Date(`${period.end}T00:00:00Z`);
    for (let time = loopStart.getTime(); time <= loopEnd.getTime(); time += 24 * 60 * 60 * 1000) {
      const date = new Date(time).toISOString().slice(0, 10);
      const company = resolveCompany(assignments, employee.company_id, date) ?? 'DIRECT';
      companyDays[company] = (companyDays[company] ?? 0) + 1;
    }

    // Resolve settings at period end, matching how salary assignments are read.
    const { settings, source } = await getPayrollSettings(organizationId, dominantCompany, period.end);
    const salary = await findOne<EmployeeSalaryDoc>('employee_salary_assignments', {
      organization_id: organizationId,
      employee_id: employee._id,
      effective_from: { $lte: period.end },
      $or: [{ effective_to: null }, { effective_to: { $gte: period.start } }],
    }, { sort: { effective_from: -1 } });

    const attendance = await findMany<{ status: string }>('attendance_records', {
      organization_id: organizationId,
      employee_id: employee._id,
      record_date: { $gte: period.start, $lte: period.end },
    });
    const paidDays = attendance.reduce((sum, record) => {
      if (record.status === 'PRESENT') return sum + 1;
      if (record.status === 'HALF_DAY') return sum + 0.5;
      return sum;
    }, 0);
    const prorationFactor = settings.prorate_by_attendance
      ? paidDays / Math.max(settings.working_days_per_month, 1)
      : 1;

    const amounts = salary?.amounts ?? {};
    const variables: Record<string, number> = {
      ...amounts,
      daysInPeriod: Object.values(companyDays).reduce((sum, value) => sum + value, 0),
      workingDays: settings.working_days_per_month,
      paidDays,
      prorationFactor,
    };
    const earnings: Array<{ code: string; label: string; amount: number; calculation: string }> = [];
    const deductions: Array<{ code: string; label: string; amount: number; calculation: string }> = [];

    for (const component of settings.components) {
      if (component.effectiveFrom && component.effectiveFrom > period.end) continue;
      if (component.appliesToCompany && component.appliesToCompany !== dominantCompany) continue;
      // An explicit employee salary amount always wins over the template default.
      const explicit = amounts[component.code];
      let amount: number;
      if (explicit !== undefined) amount = explicit;
      else if (component.calculation === 'FIXED') amount = Number(component.value);
      else if (component.calculation === 'PERCENTAGE') amount = (variables[component.base ?? 'basic'] ?? 0) * (Number(component.value) / 100);
      else amount = evaluateFormula(String(component.value), variables);
      amount = Math.round(amount * prorationFactor * 100) / 100;
      variables[component.code] = amount;
      const entry = { code: component.code, label: component.label, amount, calculation: explicit !== undefined ? 'SALARY' : component.calculation };
      if (component.type === 'EARNING') earnings.push(entry);
      else deductions.push(entry);
    }

    const gross = Math.round(earnings.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
    for (const [code, rule] of Object.entries(settings.statutory)) {
      if (!rule.enabled) continue;
      let amount = 0;
      if (rule.slabs) {
        const slab = rule.slabs.find((item) => gross >= item.from && (item.to === null || gross <= item.to));
        amount = slab?.amount ?? 0;
      } else {
        const base = variables[rule.baseComponent ?? 'basic'] ?? 0;
        amount = base * ((rule.percentage ?? 0) / 100);
        if (rule.ceiling !== undefined) amount = Math.min(amount, rule.ceiling);
      }
      amount = Math.round(amount * 100) / 100;
      variables[code] = amount;
      deductions.push({ code: `statutory_${code}`, label: `${code.toUpperCase()} (statutory)`, amount, calculation: 'RULE' });
    }

    const deductionsTotal = Math.round(deductions.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
    rows.push({
      employeeId: employee._id,
      employeeName: employee.full_name,
      employeeCode: employee.employee_code,
      companyId: dominantCompany,
      companyDays,
      paidDays,
      prorationFactor: Math.round(prorationFactor * 10000) / 10000,
      attendanceRecords: attendance.length,
      currency: salary?.currency ?? settings.currency,
      earnings,
      deductions,
      grossEarnings: gross,
      totalDeductions: deductionsTotal,
      netPay: Math.round((gross - deductionsTotal) * 100) / 100,
      settingsSource: source,
      payFrequency: settings.pay_frequency,
      period,
    });
  }

  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'PAYROLL',
    action: 'PAYROLL_PREVIEW_GENERATED',
    entityType: 'PayrollRun',
    newValues: { period, employeeCount: rows.length, companyId: query.companyId ?? null },
  });

  return { period, frequency: baseSettings.settings.pay_frequency, cutoffDays: baseSettings.settings.cutoff_days, rows };
}
