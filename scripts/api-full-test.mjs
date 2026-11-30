/**
 * Full API coverage test — exercises every endpoint.
 * Usage: API_URL=https://hrmsbac.onrender.com/api/v1 node scripts/api-full-test.mjs
 * Needs EMAIL_PROVIDER=preview on the target so one-time links are returned.
 */
const BASE = process.env.API_URL ?? 'http://localhost:4100/api/v1';
const ROOT = BASE.replace(/\/api\/v1$/, '');
const stamp = Date.now().toString().slice(-6);
const adminEmail = `fulladmin${stamp}@example.com`;
const orgPassword = 'FullTestPass123!';
const newPassword = 'FullResetPass456!';

let failures = 0;
const tested = new Set();

async function call(path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${JSON.stringify(payload.error)}`);
  tested.add(`${method} ${path.split('?')[0]}`);
  return payload.data;
}

async function raw(path) {
  const response = await fetch(`${ROOT}${path}`, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`GET ${path} -> ${response.status}`);
  tested.add(`GET ${path}`);
  return response.json();
}

function check(label, condition) {
  if (condition) console.log(`  ✓ ${label}`);
  else { failures += 1; console.error(`  ✗ ${label}`); }
}

function finish() {
  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
  console.log(`Unique endpoints called: ${tested.size}`);
  console.log([...tested].sort().join('\n'));
  process.exit(failures === 0 ? 0 : 1);
}

async function expectFailure(label, fn) {
  try { await fn(); failures += 1; console.error(`  ✗ ${label} (expected failure)`); }
  catch { console.log(`  ✓ ${label}`); }
}

async function main() {
  console.log(`\nTarget: ${BASE}`);
  console.log('\n1. Platform health');
  const live = await raw('/health');
  check('GET /health', live.data.status === 'ok');
  const ready = await raw('/health/ready');
  check('GET /health/ready', ready.data.status === 'ready');
  const prefixed = await call('/health');
  check('GET /api/v1/health', prefixed.status === 'ok');

  console.log('\n2. Super Admin auth');
  const admin = await call('/auth/login', {
    method: 'POST',
    body: { email: process.env.SUPER_ADMIN_EMAIL ?? 'superadmin@hrms.local', password: process.env.SUPER_ADMIN_PASSWORD ?? 'Shubham@1' },
  });
  check('POST /auth/login', Boolean(admin.accessToken));
  const adminToken = admin.accessToken;
  const me = await call('/auth/me', { token: adminToken });
  check('GET /auth/me', me.role === 'SUPER_ADMIN');

  console.log('\n3. Registration and platform review endpoints');
  const registered = await call('/auth/register', {
    method: 'POST',
    body: { name: `Full Test ${stamp}`, email: `fullorg${stamp}@example.com`, phone: '+910000000000', adminName: 'Full Admin', adminEmail },
  });
  check('POST /auth/register', registered.organization.status === 'PENDING');
  const rejectOrg = await call('/auth/register', {
    method: 'POST',
    body: { name: `Reject Org ${stamp}`, email: `reject${stamp}@example.com`, phone: '+910000000000', adminName: 'Reject Admin', adminEmail: `rejectadmin${stamp}@example.com` },
  });
  const suspendOrg = await call('/auth/register', {
    method: 'POST',
    body: { name: `Suspend Org ${stamp}`, email: `suspend${stamp}@example.com`, phone: '+910000000000', adminName: 'Suspend Admin', adminEmail: `suspendadmin${stamp}@example.com` },
  });
  const overview = await call('/platform/overview', { token: adminToken });
  check('GET /platform/overview', overview.organizations.total > 0);
  const orgs = await call('/platform/organizations?status=PENDING', { token: adminToken });
  check('GET /platform/organizations', orgs.organizations.some((o) => o.id === registered.organization.id));
  const orgDetail = await call(`/platform/organizations/${registered.organization.id}`, { token: adminToken });
  check('GET /platform/organizations/:id', orgDetail.organization.code === registered.organization.code);

  const rejected = await call(`/platform/organizations/${rejectOrg.organization.id}/reject`, {
    method: 'POST', body: { reason: 'Full API test rejection' }, token: adminToken,
  });
  check('POST /platform/organizations/:id/reject', rejected.organization.status === 'REJECTED');
  const approvedSuspend = await call(`/platform/organizations/${suspendOrg.organization.id}/approve`, { method: 'POST', body: {}, token: adminToken });
  check('POST approve (suspend target)', approvedSuspend.organization.status === 'ACTIVE');
  const suspended = await call(`/platform/organizations/${suspendOrg.organization.id}/suspend`, {
    method: 'POST', body: { reason: 'Full API test suspension' }, token: adminToken,
  });
  check('POST /platform/organizations/:id/suspend', suspended.organization.status === 'SUSPENDED');
  await expectFailure('suspended org login blocked', () => call('/auth/login', {
    method: 'POST', body: { email: `suspendadmin${stamp}@example.com`, password: 'anything' },
  }));
  const reactivated = await call(`/platform/organizations/${suspendOrg.organization.id}/reactivate`, { method: 'POST', body: {}, token: adminToken });
  check('POST /platform/organizations/:id/reactivate', reactivated.organization.status === 'ACTIVE');
  const approved = await call(`/platform/organizations/${registered.organization.id}/approve`, { method: 'POST', body: {}, token: adminToken });
  check('POST /platform/organizations/:id/approve', approved.organization.status === 'ACTIVE');
  if (approved.previewLink) console.log('  ✓ approve returns preview invite link');
  else console.log('  ! no preview link — real email provider is active on this deployment');
  const resent = await call(`/platform/organizations/${registered.organization.id}/resend-invite`, { method: 'POST', body: {}, token: adminToken });
  check('POST /platform/organizations/:id/resend-invite', typeof resent.message === 'string');
  // resend-invite invalidates the previous token, so prefer its link.
  const previewLink = resent.previewLink ?? approved.previewLink;
  const inviteToken = previewLink
    ? new URL(previewLink).searchParams.get('token')
    : (process.env.TEST_INVITE_TOKEN ?? null);
  if (!inviteToken) {
    console.log('\n  ! Org-scoped endpoints skipped: no one-time token available.');
    console.log('    Set EMAIL_PROVIDER=preview to test them, or pass TEST_INVITE_TOKEN from the real invite email.');
    finish();
    return;
  }
  const platformAudit = await call('/platform/audit', { token: adminToken });
  check('GET /platform/audit', platformAudit.entries.some((e) => e.action === 'ORGANIZATION_APPROVED'));
  const emails = await call('/platform/email-logs', { token: adminToken });
  check('GET /platform/email-logs', emails.emails.some((e) => e.template === 'admin-invite'));
  await call('/platform/audit/note', { method: 'POST', body: { note: 'Full API test' }, token: adminToken });
  check('POST /platform/audit/note', true);

  console.log('\n4. Invite, refresh, logout');
  const inviteInfo = await call(`/auth/one-time-info?token=${inviteToken}&purpose=INVITE`);
  check('GET /auth/one-time-info', inviteInfo.email === adminEmail);
  await call('/auth/accept-invite', { method: 'POST', body: { token: inviteToken, newPassword: orgPassword, name: 'Full Admin' } });
  check('POST /auth/accept-invite', true);
  await expectFailure('invite token single-use', () => call(`/auth/one-time-info?token=${inviteToken}&purpose=INVITE`));
  const session = await call('/auth/login', {
    method: 'POST', body: { email: adminEmail, password: orgPassword, organizationCode: registered.organization.code },
  });
  check('POST /auth/login (org admin)', Boolean(session.accessToken));
  let orgToken = session.accessToken;
  const refreshed = await call('/auth/refresh', { method: 'POST', body: { refreshToken: session.refreshToken } });
  check('POST /auth/refresh', Boolean(refreshed.accessToken));
  await call('/auth/logout', { method: 'POST', body: { refreshToken: session.refreshToken }, token: orgToken });
  check('POST /auth/logout', true);
  orgToken = (await call('/auth/login', {
    method: 'POST', body: { email: adminEmail, password: orgPassword, organizationCode: registered.organization.code },
  })).accessToken;

  console.log('\n5. Organization + companies');
  const current = await call('/organizations/current', { token: orgToken });
  check('GET /organizations/current', current.organization.status === 'ACTIVE');
  const updated = await call('/organizations/current', {
    method: 'PATCH', body: { name: `Full Test Updated ${stamp}`, address: { city: 'Pune' } }, token: orgToken,
  });
  check('PATCH /organizations/current', updated.organization.address.city === 'Pune');
  const orgOverview = await call('/organizations/current/overview', { token: orgToken });
  check('GET /organizations/current/overview', typeof orgOverview.employees.total === 'number');
  const companies = await call('/organizations/current/companies', { token: orgToken });
  check('GET /organizations/current/companies', Array.isArray(companies.companies));
  const companyA = await call('/organizations/current/companies', {
    method: 'POST', body: { name: 'Full Co A', code: `FCA${stamp.slice(-3)}` }, token: orgToken,
  });
  const companyB = await call('/organizations/current/companies', {
    method: 'POST', body: { name: 'Full Co B', code: `FCB${stamp.slice(-3)}` }, token: orgToken,
  });
  check('POST /organizations/current/companies', Boolean(companyA.company.id && companyB.company.id));
  const deactivated = await call(`/organizations/current/companies/${companyB.company.id}`, {
    method: 'PATCH', body: { status: 'INACTIVE' }, token: orgToken,
  });
  check('PATCH /organizations/current/companies/:id', deactivated.company.status === 'INACTIVE');
  await call(`/organizations/current/companies/${companyB.company.id}`, { method: 'PATCH', body: { status: 'ACTIVE' }, token: orgToken });

  console.log('\n6. Employees + assignments');
  const employees = await call('/organizations/current/employees', { token: orgToken });
  check('GET /organizations/current/employees', Array.isArray(employees.employees));
  const employee = await call('/organizations/current/employees', {
    method: 'POST', body: { fullName: 'Full Test Employee', email: `emp${stamp}@example.com`, companyId: companyA.company.id, department: 'QA' }, token: orgToken,
  });
  check('POST /organizations/current/employees', Boolean(employee.employee.id));
  const employeeDetail = await call(`/organizations/current/employees/${employee.employee.id}`, { token: orgToken });
  check('GET /organizations/current/employees/:id', employeeDetail.employee.fullName === 'Full Test Employee');
  const employeeHistory = await call(`/organizations/current/employees/${employee.employee.id}/history`, { token: orgToken });
  check('GET /organizations/current/employees/:id/history', employeeHistory.history.some((h) => h.action === 'EMPLOYEE_CREATED'));
  const moved = await call(`/organizations/current/employees/${employee.employee.id}/transfer`, {
    method: 'POST', body: { companyId: companyB.company.id }, token: orgToken,
  });
  check('POST /organizations/current/employees/:id/transfer', moved.employee.companyId === companyB.company.id);
  const assignment = await call(`/organizations/current/employees/${employee.employee.id}/assignments`, {
    method: 'POST',
    body: { companyId: companyA.company.id, effectiveFrom: '2026-11-15', effectiveTo: '2026-11-15', reason: 'Full API one-day move' },
    token: orgToken,
  });
  check('POST /organizations/current/employees/:id/assignments', assignment.assignment.effectiveFrom === '2026-11-15');
  const assignments = await call(`/organizations/current/employees/${employee.employee.id}/assignments`, { token: orgToken });
  check('GET /organizations/current/employees/:id/assignments', assignments.assignments.length > 0);
  const inactive = await call(`/organizations/current/employees/${employee.employee.id}/status`, {
    method: 'PATCH', body: { status: 'ACTIVE' }, token: orgToken,
  });
  check('PATCH /organizations/current/employees/:id/status', inactive.employee.status === 'ACTIVE');

  console.log('\n7. Attendance workflow');
  const record = await call('/organizations/current/attendance', {
    method: 'POST', body: { employeeId: employee.employee.id, date: '2026-11-30', checkIn: '09:00', checkOut: '18:00' }, token: orgToken,
  });
  check('POST /organizations/current/attendance', record.record.status === 'PRESENT');
  const records = await call('/organizations/current/attendance?dateFrom=2026-11-01&dateTo=2026-11-30', { token: orgToken });
  check('GET /organizations/current/attendance', records.records.length > 0);
  const correction = await call(`/organizations/current/attendance/${record.record.id}/correction`, {
    method: 'POST', body: { reason: 'Full API correction', changes: { checkOut: '19:00' } }, token: orgToken,
  });
  check('POST /organizations/current/attendance/:id/correction', correction.correction.status === 'PENDING');
  const corrections = await call('/organizations/current/attendance/corrections?status=PENDING', { token: orgToken });
  check('GET /organizations/current/attendance/corrections', corrections.corrections.length > 0);
  const approvedCorrection = await call(`/organizations/current/attendance/corrections/${correction.correction.id}/approve`, {
    method: 'POST', body: { note: 'Approved in full API test' }, token: orgToken,
  });
  check('POST .../corrections/:id/approve', approvedCorrection.record.checkOut === '19:00');
  const correction2 = await call(`/organizations/current/attendance/${record.record.id}/correction`, {
    method: 'POST', body: { reason: 'Full API rejection', changes: { checkIn: '08:00' } }, token: orgToken,
  });
  const rejectedCorrection = await call(`/organizations/current/attendance/corrections/${correction2.correction.id}/reject`, {
    method: 'POST', body: { note: 'Rejected in full API test' }, token: orgToken,
  });
  check('POST .../corrections/:id/reject', rejectedCorrection.correction.status === 'REJECTED');

  console.log('\n8. Configuration engine');
  const defaults = await call('/organizations/current/configurations/defaults', { token: orgToken });
  check('GET .../configurations/defaults', defaults.defaults.annualLeaveDays === 18);
  const effectiveBefore = await call('/organizations/current/configurations', { token: orgToken });
  check('GET /organizations/current/configurations', effectiveBefore.settings.length > 0);
  await call('/organizations/current/configurations/overrides', {
    method: 'POST', body: { scope: 'ORGANIZATION', key: 'annualLeaveDays', value: 25 }, token: orgToken,
  });
  check('POST .../configurations/overrides (org)', true);
  await call('/organizations/current/configurations/overrides', {
    method: 'POST', body: { scope: 'COMPANY', companyId: companyA.company.id, key: 'annualLeaveDays', value: 30 }, token: orgToken,
  });
  const scoped = await call(`/organizations/current/configurations?companyId=${companyA.company.id}`, { token: orgToken });
  check('company override wins', scoped.settings.find((s) => s.key === 'annualLeaveDays').value === 30);
  const history = await call('/organizations/current/configurations/history', { token: orgToken });
  check('GET .../configurations/history', history.history.length >= 2);

  console.log('\n9. Payroll customization');
  await call('/organizations/current/payroll/settings', {
    method: 'POST',
    body: {
      companyId: companyB.company.id, effectiveFrom: '2026-11-01', payFrequency: 'FORTNIGHTLY', cutoffDays: [1, 20],
      currency: 'USD', workingDaysPerMonth: 22,
      components: [
        { code: 'basic', label: 'Basic', type: 'EARNING', calculation: 'FIXED', value: 1000 },
        { code: 'hra', label: 'HRA', type: 'EARNING', calculation: 'PERCENTAGE', value: 10, base: 'basic' },
        { code: 'special', label: 'Special', type: 'EARNING', calculation: 'FORMULA', value: 'basic + hra' },
      ],
      statutory: { pf: { enabled: true, percentage: 12, baseComponent: 'basic', ceiling: 100 } },
    }, token: orgToken,
  });
  check('POST /organizations/current/payroll/settings', true);
  const payrollSettings = await call('/organizations/current/payroll/settings', { token: orgToken });
  check('GET /organizations/current/payroll/settings', payrollSettings.settings.length > 0);
  const effectiveSettings = await call(`/organizations/current/payroll/settings/effective?companyId=${companyB.company.id}&date=2026-11-20`, { token: orgToken });
  check('GET .../payroll/settings/effective', effectiveSettings.settings.currency === 'USD');
  await call('/organizations/current/payroll/salaries', {
    method: 'POST', body: { employeeId: employee.employee.id, amounts: { basic: 10000 }, effectiveFrom: '2026-11-01', currency: 'USD' }, token: orgToken,
  });
  check('POST /organizations/current/payroll/salaries', true);
  const salaries = await call('/organizations/current/payroll/salaries', { token: orgToken });
  check('GET /organizations/current/payroll/salaries', salaries.salaries.length > 0);
  const payroll = await call('/organizations/current/payroll/preview', {
    method: 'POST', body: { companyId: companyB.company.id, periodStart: '2026-11-01', periodEnd: '2026-11-20' }, token: orgToken,
  });
  check('POST /organizations/current/payroll/preview', payroll.frequency === 'FORTNIGHTLY' && payroll.rows[0].netPay === 21900);

  console.log('\n10. Password reset + audit');
  const forgot = await call('/auth/forgot-password', {
    method: 'POST', body: { email: adminEmail, organizationCode: registered.organization.code },
  });
  check('POST /auth/forgot-password', forgot.message.startsWith('If the account exists'));
  const resetToken = new URL(forgot.previewLink).searchParams.get('token');
  await call('/auth/reset-password', { method: 'POST', body: { token: resetToken, newPassword } });
  check('POST /auth/reset-password', true);
  const finalSession = await call('/auth/login', {
    method: 'POST', body: { email: adminEmail, password: newPassword, organizationCode: registered.organization.code },
  });
  check('login with reset password', Boolean(finalSession.accessToken));
  const orgAudit = await call('/organizations/current/audit', { token: finalSession.accessToken });
  check('GET /organizations/current/audit', orgAudit.entries.some((e) => e.action === 'PAYROLL_PREVIEW_GENERATED'));
  await call('/organizations/current/audit/access-note', {
    method: 'POST', body: { note: 'Full API test access note' }, token: finalSession.accessToken,
  });
  check('POST /organizations/current/audit/access-note', true);

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
  console.log(`Unique endpoints called: ${tested.size}`);
  console.log([...tested].sort().join('\n'));
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('\nFATAL:', error.message);
  process.exit(1);
});
