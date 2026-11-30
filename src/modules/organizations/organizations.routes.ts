import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, ok, parseBody } from '../../common/http.js';
import { BadRequestError } from '../../common/errors.js';
import { requireAuth, requireOrgMember, requireOrgRole, ROLES } from '../../middleware/auth.js';
import { findOne, nowIso } from '../database/database.js';
import { listAudit, recordAudit } from '../audit/audit.service.js';
import {
  GLOBAL_DEFAULTS,
  getEffectiveConfig,
  getConfigurationHistory,
  upsertOverride,
} from '../configuration/configuration.service.js';
import {
  createCompany,
  getCompany,
  listCompanies,
  setCompanyStatus,
} from '../companies/companies.service.js';
import {
  createEmployee,
  getEmployee,
  getEmployeeHistory,
  listEmployees,
  setEmployeeStatus,
  transferEmployee,
} from '../employees/employees.service.js';
import {
  getOrganizationOverview,
  getOrganizationRow,
  toPublicOrganization,
  updateOrganizationProfile,
} from './organizations.service.js';
import {
  createAttendance,
  decideCorrection,
  listAttendance,
  listCorrections,
  requestCorrection,
} from '../attendance/attendance.service.js';
import {
  companyOnDate,
  createAssignment,
  listAssignments,
} from '../employees/assignments.service.js';
import {
  getPayrollSettings,
  listEmployeeSalaries,
  listPayrollSettings,
  previewPayroll,
  upsertEmployeeSalary,
  upsertPayrollSettings,
} from '../payroll/payroll.service.js';

export const organizationsRouter = Router();
organizationsRouter.use(requireAuth, requireOrgMember);

const WRITE_ROLES = [ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR, ROLES.ORG_FINANCE];

function orgId(req: Express.Request): string {
  if (!req.auth?.organizationId) throw new BadRequestError('Organization context is required', 'NO_ORGANIZATION_CONTEXT');
  return req.auth.organizationId;
}

async function assertCompanyContext(organizationId: string, companyId: string | null): Promise<void> {
  if (!companyId) return;
  if (!(await findOne('companies', { _id: companyId, organization_id: organizationId }))) {
    throw new BadRequestError('Company does not belong to this organization', 'INVALID_COMPANY');
  }
}

organizationsRouter.get(
  '/current',
  asyncHandler(async (req, res) => {
    ok(res, { organization: toPublicOrganization(await getOrganizationRow(orgId(req))) });
  }),
);

organizationsRouter.patch(
  '/current',
  requireOrgRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        name: z.string().trim().min(2).max(120).optional(),
        legalName: z.string().trim().max(160).optional(),
        phone: z.string().trim().max(30).optional(),
        address: z.record(z.string()).optional(),
      }),
      req.body,
    );
    const mapped: Record<string, unknown> = {};
    if (input.name !== undefined) mapped.name = input.name;
    if (input.legalName !== undefined) mapped.legal_name = input.legalName;
    if (input.phone !== undefined) mapped.phone = input.phone;
    if (input.address !== undefined) mapped.address = input.address;
    ok(res, { organization: await updateOrganizationProfile(orgId(req), mapped, req.auth!.userId) });
  }),
);

organizationsRouter.get(
  '/current/overview',
  asyncHandler(async (req, res) => {
    ok(res, await getOrganizationOverview(orgId(req)));
  }),
);

organizationsRouter.get(
  '/current/audit',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_AUDITOR),
  asyncHandler(async (req, res) => {
    ok(res, { entries: await listAudit({ organizationId: orgId(req) }) });
  }),
);

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------
organizationsRouter.get(
  '/current/companies',
  asyncHandler(async (req, res) => {
    ok(res, { companies: await listCompanies(orgId(req)) });
  }),
);

organizationsRouter.post(
  '/current/companies',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        name: z.string().trim().min(2).max(120),
        code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/),
        settings: z.record(z.unknown()).optional(),
      }),
      req.body,
    );
    ok(res, { company: await createCompany(orgId(req), input, req.auth!.userId, req.auth!.role) }, 201);
  }),
);

organizationsRouter.patch(
  '/current/companies/:companyId',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN),
  asyncHandler(async (req, res) => {
    const input = parseBody(z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }), req.body);
    await assertCompanyContext(orgId(req), req.params.companyId);
    await getCompany(orgId(req), req.params.companyId);
    ok(res, { company: await setCompanyStatus(orgId(req), req.params.companyId, input.status, req.auth!.userId, req.auth!.role) });
  }),
);

// ---------------------------------------------------------------------------
// Employees
// ---------------------------------------------------------------------------
organizationsRouter.get(
  '/current/employees',
  asyncHandler(async (req, res) => {
    const str = (key: string) => (typeof req.query[key] === 'string' ? (req.query[key] as string) : undefined);
    ok(res, {
      employees: await listEmployees(orgId(req), {
        search: str('search'),
        companyId: str('companyId'),
        status: str('status'),
        department: str('department'),
      }),
    });
  }),
);

organizationsRouter.get(
  '/current/employees/:id',
  asyncHandler(async (req, res) => {
    ok(res, { employee: await getEmployee(orgId(req), req.params.id) });
  }),
);

organizationsRouter.get(
  '/current/employees/:id/history',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR, ROLES.ORG_AUDITOR),
  asyncHandler(async (req, res) => {
    ok(res, { history: await getEmployeeHistory(orgId(req), req.params.id) });
  }),
);

organizationsRouter.post(
  '/current/employees',
  requireOrgRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        fullName: z.string().trim().min(2).max(120),
        email: z.string().trim().email().max(254).optional(),
        companyId: z.string().nullable().optional(),
        department: z.string().trim().max(120).optional(),
        designation: z.string().trim().max(120).optional(),
        joiningDate: z.string().trim().max(10).optional(),
      }),
      req.body,
    );
    await assertCompanyContext(orgId(req), input.companyId ?? null);
    ok(res, { employee: await createEmployee(orgId(req), input, req.auth!.userId, req.auth!.role) }, 201);
  }),
);

organizationsRouter.patch(
  '/current/employees/:id/status',
  requireOrgRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const input = parseBody(z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }), req.body);
    ok(res, { employee: await setEmployeeStatus(orgId(req), req.params.id, input.status, req.auth!.userId, req.auth!.role) });
  }),
);

organizationsRouter.post(
  '/current/employees/:id/transfer',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR),
  asyncHandler(async (req, res) => {
    const input = parseBody(z.object({ companyId: z.string().nullable() }), req.body);
    await assertCompanyContext(orgId(req), input.companyId);
    ok(res, { employee: await transferEmployee(orgId(req), req.params.id, input.companyId, req.auth!.userId, req.auth!.role) });
  }),
);

// ---------------------------------------------------------------------------
// Effective-dated company assignments (including one-day moves)
// ---------------------------------------------------------------------------
organizationsRouter.get(
  '/current/employees/:id/company',
  asyncHandler(async (req, res) => {
    const date = typeof req.query.date === 'string' ? req.query.date : nowIso().slice(0, 10);
    ok(res, await companyOnDate(orgId(req), req.params.id, date));
  }),
);

organizationsRouter.get(
  '/current/employees/:id/assignments',
  asyncHandler(async (req, res) => {
    ok(res, { assignments: await listAssignments(orgId(req), req.params.id) });
  }),
);

organizationsRouter.post(
  '/current/employees/:id/assignments',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        companyId: z.string().nullable(),
        effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
        effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
        reason: z.string().trim().max(500).optional(),
      }),
      req.body,
    );
    await assertCompanyContext(orgId(req), input.companyId);
    ok(
      res,
      {
        assignment: await createAssignment(orgId(req), req.params.id, input, req.auth!.userId, req.auth!.role),
      },
      201,
    );
  }),
);

// ---------------------------------------------------------------------------
// Configurable payroll (frequency, cutoffs, components, statutory rules)
// ---------------------------------------------------------------------------
organizationsRouter.get(
  '/current/payroll/settings',
  asyncHandler(async (req, res) => {
    ok(res, { settings: await listPayrollSettings(orgId(req)) });
  }),
);

organizationsRouter.get(
  '/current/payroll/settings/effective',
  asyncHandler(async (req, res) => {
    const companyId = typeof req.query.companyId === 'string' ? req.query.companyId : null;
    await assertCompanyContext(orgId(req), companyId);
    const date = typeof req.query.date === 'string' ? req.query.date : nowIso().slice(0, 10);
    const { settings, source } = await getPayrollSettings(orgId(req), companyId, date);
    ok(res, {
      source,
      settings: {
        payFrequency: settings.pay_frequency,
        cutoffDays: settings.cutoff_days,
        currency: settings.currency,
        workingDaysPerMonth: settings.working_days_per_month,
        prorateByAttendance: settings.prorate_by_attendance,
        components: settings.components,
        statutory: settings.statutory,
      },
    });
  }),
);

organizationsRouter.post(
  '/current/payroll/settings',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        companyId: z.string().nullable().optional(),
        effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
        payFrequency: z.enum(['MONTHLY', 'FORTNIGHTLY', 'WEEKLY', 'CUSTOM']).optional(),
        cutoffDays: z.array(z.number().int().min(1).max(31)).optional(),
        currency: z.string().trim().min(3).max(5).optional(),
        workingDaysPerMonth: z.number().int().min(1).max(31).optional(),
        prorateByAttendance: z.boolean().optional(),
        components: z.array(z.object({
          code: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(120),
          type: z.enum(['EARNING', 'DEDUCTION']),
          calculation: z.enum(['FIXED', 'PERCENTAGE', 'FORMULA']),
          value: z.union([z.number(), z.string()]),
          base: z.string().trim().max(40).optional(),
          effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          appliesToCompany: z.string().nullable().optional(),
          statutory: z.boolean().optional(),
        })).optional(),
        statutory: z.record(z.object({
          enabled: z.boolean(),
          percentage: z.number().min(0).max(100).optional(),
          baseComponent: z.string().max(40).optional(),
          ceiling: z.number().min(0).optional(),
          slabs: z.array(z.object({
            from: z.number().min(0),
            to: z.number().min(0).nullable(),
            amount: z.number().min(0),
          })).optional(),
        })).optional(),
      }),
      req.body,
    );
    await assertCompanyContext(orgId(req), input.companyId ?? null);
    ok(res, await upsertPayrollSettings(orgId(req), input, req.auth!.userId, req.auth!.role), 201);
  }),
);

organizationsRouter.get(
  '/current/payroll/salaries',
  asyncHandler(async (req, res) => {
    const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined;
    ok(res, { salaries: await listEmployeeSalaries(orgId(req), employeeId) });
  }),
);

organizationsRouter.post(
  '/current/payroll/salaries',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_FINANCE),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        employeeId: z.string().min(1),
        amounts: z.record(z.number().min(0)),
        effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
        effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
        currency: z.string().trim().min(3).max(5).optional(),
      }),
      req.body,
    );
    ok(res, await upsertEmployeeSalary(orgId(req), input, req.auth!.userId, req.auth!.role), 201);
  }),
);

organizationsRouter.post(
  '/current/payroll/preview',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR, ROLES.ORG_FINANCE),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        employeeId: z.string().optional(),
        companyId: z.string().nullable().optional(),
        periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
        periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
        anchorDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
      }),
      req.body ?? {},
    );
    await assertCompanyContext(orgId(req), input.companyId ?? null);
    ok(res, await previewPayroll(orgId(req), input, req.auth!.userId, req.auth!.role));
  }),
);

// ---------------------------------------------------------------------------
// Attendance + correction approval workflow
// ---------------------------------------------------------------------------
organizationsRouter.get(
  '/current/attendance',
  asyncHandler(async (req, res) => {
    const str = (key: string) => (typeof req.query[key] === 'string' ? (req.query[key] as string) : undefined);
    ok(res, {
      records: await listAttendance(orgId(req), {
        dateFrom: str('dateFrom'),
        dateTo: str('dateTo'),
        employeeId: str('employeeId'),
        companyId: str('companyId'),
        status: str('status'),
      }),
    });
  }),
);

organizationsRouter.post(
  '/current/attendance',
  requireOrgRole(...WRITE_ROLES),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        employeeId: z.string().min(1),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
        checkIn: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').nullable().optional(),
        checkOut: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').nullable().optional(),
        status: z.enum(['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE']).optional(),
        remarks: z.string().max(500).optional(),
      }),
      req.body,
    );
    ok(res, { record: await createAttendance(orgId(req), input, req.auth!.userId, req.auth!.role) }, 201);
  }),
);

organizationsRouter.get(
  '/current/attendance/corrections',
  asyncHandler(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    ok(res, { corrections: await listCorrections(orgId(req), status) });
  }),
);

organizationsRouter.post(
  '/current/attendance/:id/correction',
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        reason: z.string().trim().min(3).max(500),
        changes: z.object({
          checkIn: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').nullable().optional(),
          checkOut: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').nullable().optional(),
          status: z.enum(['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE']).nullable().optional(),
          remarks: z.string().max(500).nullable().optional(),
        }),
      }),
      req.body,
    );
    ok(
      res,
      { correction: await requestCorrection(orgId(req), req.params.id, input, req.auth!.userId, req.auth!.role) },
      201,
    );
  }),
);

organizationsRouter.post(
  '/current/attendance/corrections/:id/approve',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR),
  asyncHandler(async (req, res) => {
    const input = parseBody(z.object({ note: z.string().trim().max(500).optional() }), req.body ?? {});
    ok(res, await decideCorrection(orgId(req), req.params.id, 'APPROVED', input.note, req.auth!.userId, req.auth!.role));
  }),
);

organizationsRouter.post(
  '/current/attendance/corrections/:id/reject',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR),
  asyncHandler(async (req, res) => {
    const input = parseBody(z.object({ note: z.string().trim().min(3).max(500) }), req.body);
    ok(res, await decideCorrection(orgId(req), req.params.id, 'REJECTED', input.note, req.auth!.userId, req.auth!.role));
  }),
);

// ---------------------------------------------------------------------------
// Configuration inheritance engine
// ---------------------------------------------------------------------------
organizationsRouter.get(
  '/current/configurations',
  asyncHandler(async (req, res) => {
    const companyId = typeof req.query.companyId === 'string' ? req.query.companyId : null;
    await assertCompanyContext(orgId(req), companyId);
    ok(res, {
      settings: await getEffectiveConfig(orgId(req), companyId),
      companyId,
    });
  }),
);

organizationsRouter.post(
  '/current/configurations/overrides',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN),
  asyncHandler(async (req, res) => {
    const input = parseBody(
      z.object({
        scope: z.enum(['ORGANIZATION', 'COMPANY']),
        companyId: z.string().nullable().optional(),
        key: z.string().trim().min(1).max(80),
        value: z.unknown(),
      }),
      req.body,
    );
    const companyId = input.companyId ?? null;
    await assertCompanyContext(orgId(req), companyId);
    ok(
      res,
      await upsertOverride({
        organizationId: orgId(req),
        companyId,
        scope: input.scope,
        key: input.key,
        value: input.value,
        actorId: req.auth!.userId,
        actorRole: req.auth!.role,
      }),
      201,
    );
  }),
);

organizationsRouter.get(
  '/current/configurations/defaults',
  asyncHandler(async (_req, res) => {
    ok(res, { defaults: GLOBAL_DEFAULTS });
  }),
);

organizationsRouter.get(
  '/current/configurations/history',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_AUDITOR),
  asyncHandler(async (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key : undefined;
    ok(res, { history: await getConfigurationHistory(orgId(req), key) });
  }),
);

// Explicitly record privileged access to organization data.
organizationsRouter.post(
  '/current/audit/access-note',
  requireOrgRole(ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_AUDITOR),
  asyncHandler(async (req, res) => {
    const input = parseBody(z.object({ note: z.string().min(1).max(500) }), req.body);
    await recordAudit({
      organizationId: orgId(req),
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      module: 'AUDIT',
      action: 'PRIVILEGED_ACCESS_RECORDED',
      entityType: 'Organization',
      entityId: orgId(req),
      newValues: { note: input.note },
    });
    ok(res, { message: 'Access recorded' }, 201);
  }),
);
