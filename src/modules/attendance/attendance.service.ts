import { env } from '../../config/env.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../common/errors.js';
import { countDocs, findMany, findOne, insertOne, jsonParse, nowIso, updateOne, uuid } from '../database/database.js';
import { EMAIL_TEMPLATES, sendEmail } from '../../notifications/email.service.js';
import {
  buildAttendanceCorrectionRequestEmail,
  buildAttendanceDecisionEmail,
} from '../../notifications/templates.js';
import { recordAudit } from '../audit/audit.service.js';
import { ROLES } from '../../middleware/auth.js';
import type { AttendanceCorrectionDoc, AttendanceRecordDoc } from './attendance.schema.js';
import type { EmployeeDoc } from '../employees/employees.schema.js';
import type { UserDoc } from '../auth/auth.schema.js';
import { companyForDate } from '../employees/assignments.service.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const STATUSES = ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'] as const;
const EDITABLE_FIELDS = ['checkIn', 'checkOut', 'status', 'remarks'] as const;

type EditableField = (typeof EDITABLE_FIELDS)[number];
type Changes = Partial<Record<EditableField, string | null>>;

type AttendanceRow = AttendanceRecordDoc & { employee_name?: string; employee_code?: string };
type CorrectionRow = AttendanceCorrectionDoc & {
  employee_name?: string;
  employee_code?: string;
  record_date?: string;
  old_check_in?: string | null;
  old_check_out?: string | null;
  old_status?: string;
};
type EmployeeRow = Pick<EmployeeDoc, '_id' | 'company_id' | 'full_name' | 'employee_code'>;
type UserRow = Pick<UserDoc, '_id' | 'email' | 'name' | 'role' | 'status'>;

function toMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function computeHours(checkIn: string | null, checkOut: string | null): number {
  if (!checkIn || !checkOut) return 0;
  const diff = toMinutes(checkOut) - toMinutes(checkIn);
  if (diff <= 0) return 0;
  return Math.round((diff / 60) * 100) / 100;
}

function validateDate(value: string): void {
  if (!DATE_RE.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())) {
    throw new BadRequestError('Date must be in YYYY-MM-DD format', 'INVALID_DATE');
  }
}

function validateTime(value: string | null | undefined, field: string): void {
  if (value === null || value === undefined || value === '') return;
  if (!TIME_RE.test(value)) throw new BadRequestError(`${field} must be in HH:MM format`, 'INVALID_TIME');
}

function validateStatus(value: string | null | undefined): void {
  if (value === null || value === undefined || value === '') return;
  if (!STATUSES.includes(value as (typeof STATUSES)[number])) {
    throw new BadRequestError(`Status must be one of ${STATUSES.join(', ')}`, 'INVALID_STATUS');
  }
}

async function assertEmployee(organizationId: string, employeeId: string): Promise<EmployeeRow> {
  const employee = await findOne<EmployeeRow>('employees', { _id: employeeId, organization_id: organizationId });
  if (!employee) throw new NotFoundError('Employee');
  return employee;
}

async function getRecord(organizationId: string, recordId: string): Promise<AttendanceRow> {
  const row = await findOne<AttendanceRow>('attendance_records', { _id: recordId, organization_id: organizationId });
  if (!row) throw new NotFoundError('Attendance record');
  const employee = await findOne<EmployeeRow>('employees', { _id: row.employee_id });
  return { ...row, employee_name: employee?.full_name, employee_code: employee?.employee_code };
}

function toPublicRecord(row: AttendanceRow) {
  return {
    id: row._id,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    employeeCode: row.employee_code,
    companyId: row.company_id,
    date: row.record_date,
    checkIn: row.check_in,
    checkOut: row.check_out,
    status: row.status,
    hours: row.hours,
    remarks: row.remarks,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listAttendance(
  organizationId: string,
  query: { dateFrom?: string; dateTo?: string; employeeId?: string; companyId?: string; status?: string },
) {
  const filter: Record<string, unknown> = { organization_id: organizationId };
  if (query.dateFrom) {
    validateDate(query.dateFrom);
    filter.record_date = { $gte: query.dateFrom };
  }
  if (query.dateTo) {
    validateDate(query.dateTo);
    filter.record_date = { ...(filter.record_date as object), $lte: query.dateTo };
  }
  if (query.employeeId) filter.employee_id = query.employeeId;
  if (query.companyId) filter.company_id = query.companyId;
  if (query.status) {
    validateStatus(query.status);
    filter.status = query.status;
  }
  const rows = await findMany<AttendanceRow>('attendance_records', filter, {
    sort: { record_date: -1, created_at: -1 },
    limit: 500,
  });
  const employees = await findMany<EmployeeRow>('employees', { organization_id: organizationId });
  const byId = new Map(employees.map((employee) => [employee._id, employee]));
  return rows.map((row) => toPublicRecord({
    ...row,
    employee_name: byId.get(row.employee_id)?.full_name,
    employee_code: byId.get(row.employee_id)?.employee_code,
  }));
}

export async function createAttendance(
  organizationId: string,
  input: { employeeId: string; date: string; checkIn?: string | null; checkOut?: string | null; status?: string; remarks?: string },
  actorId: string,
  actorRole: string,
) {
  validateDate(input.date);
  validateTime(input.checkIn, 'checkIn');
  validateTime(input.checkOut, 'checkOut');
  validateStatus(input.status);
  const employee = await assertEmployee(organizationId, input.employeeId);
  if (await findOne('attendance_records', {
    organization_id: organizationId,
    employee_id: employee._id,
    record_date: input.date,
  })) {
    throw new ConflictError('Attendance already exists for this employee and date. Request a correction instead.', 'ATTENDANCE_DUPLICATE');
  }

  const status = input.status ?? (input.checkIn && input.checkOut ? 'PRESENT' : 'ABSENT');
  const effectiveCompany = await companyForDate(organizationId, employee._id, input.date);
  const id = uuid();
  const timestamp = nowIso();
  await insertOne('attendance_records', {
    _id: id,
    organization_id: organizationId,
    company_id: effectiveCompany,
    employee_id: employee._id,
    record_date: input.date,
    check_in: input.checkIn || null,
    check_out: input.checkOut || null,
    status,
    hours: computeHours(input.checkIn ?? null, input.checkOut ?? null),
    remarks: input.remarks ?? null,
    source: 'MANUAL',
    created_by: actorId,
    updated_by: actorId,
    created_at: timestamp,
    updated_at: timestamp,
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'ATTENDANCE',
    action: 'ATTENDANCE_RECORDED',
    entityType: 'AttendanceRecord',
    entityId: id,
    newValues: { employeeId: employee._id, date: input.date, status, checkIn: input.checkIn, checkOut: input.checkOut },
  });
  return toPublicRecord(await getRecord(organizationId, id));
}

function toPublicCorrection(row: CorrectionRow) {
  return {
    id: row._id,
    recordId: row.record_id,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    employeeCode: row.employee_code,
    date: row.record_date,
    requestedBy: row.requested_by,
    reason: row.reason,
    changes: jsonParse<Changes>(row.changes, {}),
    previous: { checkIn: row.old_check_in, checkOut: row.old_check_out, status: row.old_status },
    status: row.status,
    decisionNote: row.decision_note,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
  };
}

async function decorateCorrection(row: CorrectionRow, organizationId: string): Promise<CorrectionRow> {
  const employee = await findOne<EmployeeRow>('employees', { _id: row.employee_id, organization_id: organizationId });
  const record = await findOne<AttendanceRow>('attendance_records', { _id: row.record_id, organization_id: organizationId });
  return {
    ...row,
    employee_name: employee?.full_name,
    employee_code: employee?.employee_code,
    record_date: record?.record_date,
    old_check_in: record?.check_in,
    old_check_out: record?.check_out,
    old_status: record?.status,
  };
}

async function getCorrection(organizationId: string, correctionId: string): Promise<CorrectionRow> {
  const row = await findOne<CorrectionRow>('attendance_corrections', { _id: correctionId, organization_id: organizationId });
  if (!row) throw new NotFoundError('Attendance correction');
  return decorateCorrection(row, organizationId);
}

export async function listCorrections(organizationId: string, status?: string) {
  const filter: Record<string, unknown> = { organization_id: organizationId };
  if (status) {
    if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) throw new BadRequestError('Invalid correction status', 'INVALID_STATUS');
    filter.status = status;
  }
  const rows = await findMany<CorrectionRow>('attendance_corrections', filter, { sort: { created_at: -1 }, limit: 500 });
  return Promise.all(rows.map(async (row) => toPublicCorrection(await decorateCorrection(row, organizationId))));
}

async function notifyApprovers(organizationId: string, requesterId: string, correction: CorrectionRow, record: AttendanceRow): Promise<void> {
  const approvers = await findMany<UserRow>('users', {
    organization_id: organizationId,
    status: 'ACTIVE',
    role: { $in: [ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR] },
    _id: { $ne: requesterId },
  });
  const recipients = approvers.length > 0
    ? approvers
    : await findMany<UserRow>('users', { _id: requesterId });
  const link = `${env.appBaseUrl}/app/attendance?review=${correction._id}`;
  await Promise.all(
    recipients.map(async (recipient) => {
      const mail = buildAttendanceCorrectionRequestEmail({
        approverName: recipient.name,
        employeeName: record.employee_name ?? correction.employee_name ?? 'Employee',
        employeeCode: record.employee_code ?? correction.employee_code ?? '',
        date: record.record_date,
        reason: correction.reason,
        link,
      });
      await sendEmail({
        to: recipient.email,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        template: EMAIL_TEMPLATES.ATTENDANCE_CORRECTION_REQUESTED,
        organizationId,
        metadata: { correctionId: correction._id, recordId: record._id, requestedBy: requesterId },
      });
    }),
  );
}

export async function requestCorrection(
  organizationId: string,
  recordId: string,
  input: { reason: string; changes: Changes },
  actorId: string,
  actorRole: string,
) {
  if (!input.reason || input.reason.trim().length < 3) {
    throw new BadRequestError('A reason of at least 3 characters is required', 'MISSING_REASON');
  }
  if (!input.changes || Object.keys(input.changes).length === 0) {
    throw new BadRequestError('At least one field must be changed', 'NO_CHANGES');
  }
  const record = await getRecord(organizationId, recordId);
  const changes: Changes = {};
  for (const key of EDITABLE_FIELDS) {
    if (input.changes[key] === undefined) continue;
    const value = input.changes[key];
    if (key === 'checkIn' || key === 'checkOut') validateTime(value as string | null, key);
    if (key === 'status') validateStatus(value as string | null);
    changes[key] = typeof value === 'string' ? value.trim() || null : null;
  }
  if (Object.keys(changes).length === 0) throw new BadRequestError('No valid fields to change', 'NO_CHANGES');

  const id = uuid();
  await insertOne('attendance_corrections', {
    _id: id,
    organization_id: organizationId,
    record_id: record._id,
    employee_id: record.employee_id,
    requested_by: actorId,
    reason: input.reason.trim(),
    changes,
    status: 'PENDING',
    decision_note: null,
    decided_by: null,
    decided_at: null,
    created_at: nowIso(),
  });
  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'ATTENDANCE',
    action: 'ATTENDANCE_CORRECTION_REQUESTED',
    entityType: 'AttendanceCorrection',
    entityId: id,
    newValues: { recordId: record._id, changes, reason: input.reason.trim() },
  });
  await notifyApprovers(organizationId, actorId, await getCorrection(organizationId, id), record);
  return toPublicCorrection(await getCorrection(organizationId, id));
}

export async function decideCorrection(
  organizationId: string,
  correctionId: string,
  decision: 'APPROVED' | 'REJECTED',
  note: string | undefined,
  actorId: string,
  actorRole: string,
) {
  const approverRoles: string[] = [ROLES.ORG_OWNER, ROLES.ORG_ADMIN, ROLES.ORG_HR];
  if (!approverRoles.includes(actorRole)) throw new ForbiddenError('Your role cannot approve attendance corrections');

  const correction = await getCorrection(organizationId, correctionId);
  if (correction.status !== 'PENDING') throw new ConflictError('This correction has already been decided', 'CORRECTION_ALREADY_DECIDED');
  const record = await getRecord(organizationId, correction.record_id);
  const timestamp = nowIso();

  if (decision === 'APPROVED') {
    const next = {
      checkIn: correction.changes.checkIn !== undefined ? correction.changes.checkIn : record.check_in,
      checkOut: correction.changes.checkOut !== undefined ? correction.changes.checkOut : record.check_out,
      status: correction.changes.status !== undefined ? correction.changes.status ?? record.status : record.status,
      remarks: correction.changes.remarks !== undefined ? correction.changes.remarks : record.remarks,
    };
    await updateOne('attendance_records', { _id: record._id, organization_id: organizationId }, {
      $set: {
        check_in: next.checkIn,
        check_out: next.checkOut,
        status: next.status,
        remarks: next.remarks,
        hours: computeHours(next.checkIn, next.checkOut),
        updated_by: actorId,
        updated_at: timestamp,
      },
    });
  }

  await updateOne('attendance_corrections', { _id: correction._id, organization_id: organizationId }, {
    $set: {
      status: decision,
      decision_note: note?.trim() || null,
      decided_by: actorId,
      decided_at: timestamp,
    },
  });

  await recordAudit({
    organizationId,
    actorId,
    actorRole,
    module: 'ATTENDANCE',
    action: decision === 'APPROVED' ? 'ATTENDANCE_CORRECTION_APPROVED' : 'ATTENDANCE_CORRECTION_REJECTED',
    entityType: 'AttendanceCorrection',
    entityId: correction._id,
    oldValues: { status: correction.status, applied: decision === 'APPROVED' },
    newValues: { status: decision, note, changes: decision === 'APPROVED' ? correction.changes : null },
    reason: note,
  });

  const requester = await findOne<UserRow>('users', { _id: correction.requested_by });
  if (requester) {
    const mail = buildAttendanceDecisionEmail({
      recipientName: requester.name,
      employeeName: record.employee_name ?? 'Employee',
      date: record.record_date,
      approved: decision === 'APPROVED',
      note,
      link: `${env.appBaseUrl}/app/attendance?review=${correction._id}`,
    });
    await sendEmail({
      to: requester.email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      template: EMAIL_TEMPLATES.ATTENDANCE_CORRECTION_DECIDED,
      organizationId,
      metadata: { correctionId: correction._id, decision },
    });
  }

  return {
    correction: toPublicCorrection(await getCorrection(organizationId, correction._id)),
    record: toPublicRecord(await getRecord(organizationId, record._id)),
  };
}
