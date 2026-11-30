/**
 * End-to-end smoke test for the HRMS foundation.
 * Run with the API on http://localhost:4100:
 *   node scripts/smoke.mjs
 *
 * Requires server/.env with EMAIL_PROVIDER=preview (default) so one-time links
 * are returned in API responses. No real inbox is needed.
 */
const BASE = process.env.API_URL ?? 'http://localhost:4100/api/v1';
let failures = 0;

async function call(path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${JSON.stringify(payload.error)}`);
  return payload.data;
}

async function expectFailure(label, fn) {
  try {
    await fn();
    failures += 1;
    console.error(`  ✗ ${label} (expected an error)`);
  } catch {
    console.log(`  ✓ ${label}`);
  }
}

function check(label, condition) {
  if (condition) console.log(`  ✓ ${label}`);
  else {
    failures += 1;
    console.error(`  ✗ ${label}`);
  }
}

async function main() {
  const stamp = Date.now().toString().slice(-6);
  console.log('\n1. Super Admin login');
  const admin = await call('/auth/login', {
    method: 'POST',
    body: {
      email: process.env.SUPER_ADMIN_EMAIL ?? 'superadmin@hrms.local',
      password: process.env.SUPER_ADMIN_PASSWORD ?? 'Shubham@1',
    },
  });
  check('super admin token issued', Boolean(admin.accessToken));
  const adminToken = admin.accessToken;

  console.log('\n2. Organization registration');
  const adminEmail = `admin${stamp}@example.com`;
  const registered = await call('/auth/register', {
    method: 'POST',
    body: {
      name: `Smoke Org ${stamp}`,
      email: `org${stamp}@example.com`,
      phone: '+910000000000',
      adminName: 'Smoke Administrator',
      adminEmail,
    },
  });
  check('organization is PENDING', registered.organization.status === 'PENDING');
  check('organization code generated', Boolean(registered.organization.code));

  console.log('\n3. Super Admin approves organization');
  const approval = await call(`/platform/organizations/${registered.organization.id}/approve`, {
    method: 'POST',
    body: { note: 'Smoke test approval' },
    token: adminToken,
  });
  check('organization is ACTIVE', approval.organization.status === 'ACTIVE');
  check('invite link returned in preview mode', Boolean(approval.previewLink));
  const inviteLogs = await call('/platform/email-logs?limit=50', { token: adminToken });
  const orgInvites = inviteLogs.emails.filter(
    (mail) => mail.template === 'admin-invite' && mail.metadata?.organizationId === registered.organization.id,
  );
  check('invite email goes to both administrator and organization emails',
    orgInvites.length === 2
      && orgInvites.some((mail) => mail.to === adminEmail)
      && orgInvites.some((mail) => mail.to === registered.organization.email));

  const inviteToken = new URL(approval.previewLink).searchParams.get('token');

  console.log('\n4. Administrator sets password from emailed link');
  const inviteInfo = await call(`/auth/one-time-info?token=${inviteToken}&purpose=INVITE`);
  check('invite info resolves without consuming token', inviteInfo.email === adminEmail);
  await call('/auth/accept-invite', {
    method: 'POST',
    body: { token: inviteToken, newPassword: 'SecurePass123!' },
  });
  let inviteReuseFailed = false;
  try {
    await call(`/auth/one-time-info?token=${inviteToken}&purpose=INVITE`);
  } catch {
    inviteReuseFailed = true;
  }
  check('invite token is single-use', inviteReuseFailed);

  console.log('\n5. Organization administrator signs in');
  const session = await call('/auth/login', {
    method: 'POST',
    body: { email: adminEmail, password: 'SecurePass123!', organizationCode: registered.organization.code },
  });
  check('organization token issued', Boolean(session.accessToken));
  check('organization context resolved', session.user.organization?.id === registered.organization.id);
  const orgToken = session.accessToken;

  console.log('\n6. Companies and employees');
  const company = await call('/organizations/current/companies', {
    method: 'POST',
    body: { name: 'Smoke Technologies', code: `SMK-${stamp.slice(-3)}` },
    token: orgToken,
  });
  check('company created', Boolean(company.company.id));
  const employee = await call('/organizations/current/employees', {
    method: 'POST',
    body: {
      fullName: 'Smoke Employee',
      email: `employee${stamp}@example.com`,
      companyId: company.company.id,
      department: 'Engineering',
    },
    token: orgToken,
  });
  check('employee code follows configured format', /^EMP-\d{4}-\d{4}$/.test(employee.employee.employeeCode));

  console.log('\n7. Attendance records + approval workflow');
  const today = new Date().toISOString().slice(0, 10);
  const attendance = await call('/organizations/current/attendance', {
    method: 'POST',
    body: { employeeId: employee.employee.id, date: today, checkIn: '09:00', checkOut: '18:00' },
    token: orgToken,
  });
  check('attendance record created with derived status', attendance.record.status === 'PRESENT');
  check('hours computed from check-in/out', attendance.record.hours === 9);

  const correction = await call(`/organizations/current/attendance/${attendance.record.id}/correction`, {
    method: 'POST',
    body: { reason: 'Forgot to log late departure', changes: { checkOut: '19:30' } },
    token: orgToken,
  });
  check('correction is PENDING', correction.correction.status === 'PENDING');
  const pending = await call('/organizations/current/attendance/corrections?status=PENDING', { token: orgToken });
  check('pending correction is listed', pending.corrections.some((item) => item.id === correction.correction.id));

  const emails = await call('/platform/email-logs', { token: adminToken });
  check('approver notification email logged', emails.emails.some((mail) => mail.template === 'attendance-correction-requested' && mail.to === adminEmail));
  check('email log contains no sensitive body', emails.emails.every((mail) => !('body' in mail) && !('text' in mail)));

  const approved = await call(`/organizations/current/attendance/corrections/${correction.correction.id}/approve`, {
    method: 'POST',
    body: { note: 'Verified with manager' },
    token: orgToken,
  });
  check('approved correction applied to record', approved.record.checkOut === '19:30');
  check('hours recalculated after approval', approved.record.hours === 10.5);
  check('correction marked APPROVED', approved.correction.status === 'APPROVED');
  const decidedEmails = await call('/platform/email-logs', { token: adminToken });
  check('decision email sent to requester', decidedEmails.emails.some((mail) => mail.template === 'attendance-correction-decided' && mail.to === adminEmail));

  const secondCorrection = await call(`/organizations/current/attendance/${attendance.record.id}/correction`, {
    method: 'POST',
    body: { reason: 'Wrong status recorded', changes: { status: 'HALF_DAY' } },
    token: orgToken,
  });
  const rejected = await call(`/organizations/current/attendance/corrections/${secondCorrection.correction.id}/reject`, {
    method: 'POST',
    body: { note: 'Timesheet confirms full day' },
    token: orgToken,
  });
  check('rejected correction does not change record', rejected.record.status === 'PRESENT');
  check('correction marked REJECTED', rejected.correction.status === 'REJECTED');

  console.log('\n8. Configuration inheritance');
  await call('/organizations/current/configurations/overrides', {
    method: 'POST',
    body: { scope: 'ORGANIZATION', key: 'annualLeaveDays', value: 24 },
    token: orgToken,
  });
  const inherited = await call('/organizations/current/configurations', { token: orgToken });
  check('organization override is effective', inherited.settings.find((s) => s.key === 'annualLeaveDays')?.value === 24);
  await call('/organizations/current/configurations/overrides', {
    method: 'POST',
    body: { scope: 'COMPANY', companyId: company.company.id, key: 'annualLeaveDays', value: 30 },
    token: orgToken,
  });
  const scoped = await call(`/organizations/current/configurations?companyId=${company.company.id}`, { token: orgToken });
  check('company override wins over organization default', scoped.settings.find((s) => s.key === 'annualLeaveDays')?.value === 30);
  const unscoped = await call('/organizations/current/configurations', { token: orgToken });
  check('other companies remain unaffected', unscoped.settings.find((s) => s.key === 'annualLeaveDays')?.value === 24);

  console.log('\n9. Company assignments + configurable payroll');
  const secondCompany = await call('/organizations/current/companies', {
    method: 'POST',
    body: { name: 'Smoke Consulting', code: `CON-${stamp.slice(-3)}` },
    token: orgToken,
  });
  const periodStart = '2026-11-01';
  const periodEnd = '2026-11-20';
  const moveDate = '2026-11-15';

  const assignment = await call(`/organizations/current/employees/${employee.employee.id}/assignments`, {
    method: 'POST',
    body: {
      companyId: secondCompany.company.id,
      effectiveFrom: moveDate,
      effectiveTo: moveDate,
      reason: 'One-day project support',
    },
    token: orgToken,
  });
  check('one-day company assignment created', assignment.assignment.effectiveFrom === moveDate && assignment.assignment.effectiveTo === moveDate);
  const assignments = await call(`/organizations/current/employees/${employee.employee.id}/assignments`, { token: orgToken });
  check('assignment history is listed', assignments.assignments.some((item) => item.reason === 'One-day project support'));

  const onMoveDate = await call(`/organizations/current/employees/${employee.employee.id}/company?date=${moveDate}`, { token: orgToken });
  check('company resolves to override on the move date', onMoveDate.companyId === secondCompany.company.id);
  const afterMove = await call(`/organizations/current/employees/${employee.employee.id}/company?date=2026-11-16`, { token: orgToken });
  check('one-day move reverts to home company afterwards', afterMove.companyId === company.company.id && afterMove.homeCompanyId === company.company.id);

  const movedAttendance = await call('/organizations/current/attendance', {
    method: 'POST',
    body: { employeeId: employee.employee.id, date: moveDate, checkIn: '10:00', checkOut: '18:00' },
    token: orgToken,
  });
  check('attendance uses company effective on that date', movedAttendance.record.companyId === secondCompany.company.id);

  await call('/organizations/current/payroll/settings', {
    method: 'POST',
    body: {
      companyId: company.company.id,
      effectiveFrom: periodStart,
      payFrequency: 'FORTNIGHTLY',
      cutoffDays: [1, 20],
      currency: 'USD',
      workingDaysPerMonth: 22,
      prorateByAttendance: false,
      components: [
        { code: 'basic', label: 'Basic', type: 'EARNING', calculation: 'FIXED', value: 1000 },
        { code: 'hra', label: 'HRA', type: 'EARNING', calculation: 'PERCENTAGE', value: 10, base: 'basic' },
        { code: 'special', label: 'Special', type: 'EARNING', calculation: 'FORMULA', value: 'basic + hra' },
      ],
      statutory: { pf: { enabled: true, percentage: 12, baseComponent: 'basic', ceiling: 100 } },
    },
    token: orgToken,
  });
  const effectiveSettings = await call(`/organizations/current/payroll/settings/effective?companyId=${company.company.id}&date=${periodEnd}`, { token: orgToken });
  check('company payroll settings override organization defaults', effectiveSettings.source === 'COMPANY' && effectiveSettings.settings.payFrequency === 'FORTNIGHTLY');
  check('custom cutoff days are stored', JSON.stringify(effectiveSettings.settings.cutoffDays) === '[1,20]');

  await expectFailure('unsafe formula is rejected', () => call('/organizations/current/payroll/settings', {
    method: 'POST',
    body: { companyId: company.company.id, effectiveFrom: periodEnd, components: [{ code: 'x', label: 'X', type: 'EARNING', calculation: 'FORMULA', value: 'process.exit(1)' }] },
    token: orgToken,
  }));

  await call('/organizations/current/payroll/salaries', {
    method: 'POST',
    body: { employeeId: employee.employee.id, amounts: { basic: 10000 }, effectiveFrom: periodStart, currency: 'USD' },
    token: orgToken,
  });

  const payroll = await call('/organizations/current/payroll/preview', {
    method: 'POST',
    body: { companyId: company.company.id, periodStart, periodEnd },
    token: orgToken,
  });
  check('payroll uses configured fortnight and currency', payroll.frequency === 'FORTNIGHTLY' && payroll.rows[0].currency === 'USD');
  check('fixed + percentage + formula components calculated', payroll.rows[0].grossEarnings === 22000);
  check('custom statutory ceiling applied', payroll.rows[0].totalDeductions === 100);
  check('net pay is gross minus deductions', payroll.rows[0].netPay === 21900);
  check('one-day move appears in company-day split', payroll.rows[0].companyDays[secondCompany.company.id] === 1);
  check('dominant company settings applied', payroll.rows[0].settingsSource === 'COMPANY');

  console.log('\n10. Attendance-based proration');
  for (const day of ['2026-11-02', '2026-11-03', '2026-11-04']) {
    await call('/organizations/current/attendance', {
      method: 'POST',
      body: { employeeId: employee.employee.id, date: day, checkIn: '09:00', checkOut: '18:00' },
      token: orgToken,
    });
  }
  await call('/organizations/current/payroll/settings', {
    method: 'POST',
    body: {
      companyId: company.company.id,
      effectiveFrom: '2026-11-02',
      payFrequency: 'FORTNIGHTLY',
      cutoffDays: [1, 20],
      currency: 'INR',
      workingDaysPerMonth: 26,
      prorateByAttendance: true,
      components: [{ code: 'basic', label: 'Basic', type: 'EARNING', calculation: 'FIXED', value: 20000 }],
      statutory: { pf: { enabled: true, percentage: 12, baseComponent: 'basic', ceiling: 100 } },
    },
    token: orgToken,
  });
  await call('/organizations/current/payroll/salaries', {
    method: 'POST',
    body: { employeeId: employee.employee.id, amounts: { basic: 20000 }, effectiveFrom: '2026-11-02', currency: 'INR' },
    token: orgToken,
  });
  const prorated = await call('/organizations/current/payroll/preview', {
    method: 'POST',
    body: { companyId: company.company.id, periodStart, periodEnd },
    token: orgToken,
  });
  check('paid days counted from attendance', prorated.rows[0].paidDays === 4);
  check('salary prorated by attendance', prorated.rows[0].grossEarnings === 3076.92);
  check('statutory computed on prorated base', prorated.rows[0].totalDeductions === 100);
  check('net pay follows proration', prorated.rows[0].netPay === 2976.92);

  console.log('\n11. Forgot / reset password');
  const forgot = await call('/auth/forgot-password', {
    method: 'POST',
    body: { email: adminEmail, organizationCode: registered.organization.code },
  });
  check('generic response returned', forgot.message.startsWith('If the account exists'));
  check('reset link returned in preview mode', Boolean(forgot.previewLink));
  const resetToken = new URL(forgot.previewLink).searchParams.get('token');
  await call('/auth/reset-password', {
    method: 'POST',
    body: { token: resetToken, newPassword: 'NewSecure456!' },
  });
  const relogin = await call('/auth/login', {
    method: 'POST',
    body: { email: adminEmail, password: 'NewSecure456!', organizationCode: registered.organization.code },
  });
  check('login with new password succeeds', Boolean(relogin.accessToken));

  console.log('\n12. Audit trail');
  const audit = await call('/organizations/current/audit', { token: relogin.accessToken });
  check('configuration and employee actions audited', audit.entries.some((e) => e.action === 'CONFIGURATION_OVERRIDDEN'));
  check('attendance approval audited', audit.entries.some((e) => e.action === 'ATTENDANCE_CORRECTION_APPROVED'));
  check('attendance rejection audited', audit.entries.some((e) => e.action === 'ATTENDANCE_CORRECTION_REJECTED'));
  check('company assignment audited', audit.entries.some((e) => e.action === 'EMPLOYEE_COMPANY_ASSIGNED'));
  check('payroll settings audited', audit.entries.some((e) => e.action === 'PAYROLL_SETTINGS_SAVED'));
  const platformAudit = await call('/platform/audit', { token: adminToken });
  check('super admin approval audited', platformAudit.entries.some((e) => e.action === 'ORGANIZATION_APPROVED'));

  console.log(failures === 0 ? '\nAll smoke checks passed.\n' : `\n${failures} check(s) failed.\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('\nSmoke test error:', error.message);
  process.exit(1);
});
