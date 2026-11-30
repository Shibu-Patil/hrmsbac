/** Renders every email template to .email-previews/ for review (no sending). */
import fs from 'node:fs';
import {
  buildRegistrationNotice,
  buildApprovalEmail,
  buildRejectionEmail,
  buildSuspensionEmail,
  buildPasswordResetEmail,
  buildAttendanceCorrectionRequestEmail,
  buildAttendanceDecisionEmail,
} from '../dist/notifications/templates.js';

const dir = new URL('../.email-previews/', import.meta.url);
fs.mkdirSync(dir, { recursive: true });

const samples = {
  '01-registration': buildRegistrationNotice({
    name: 'Acme Technologies Pvt Ltd',
    code: 'ACMETE-A1B2C3',
    adminName: 'Jane Doe',
    adminEmail: 'jane@acme.example.com',
  }),
  '02-approval-invite': buildApprovalEmail(
    { name: 'Acme Technologies Pvt Ltd', code: 'ACMETE-A1B2C3' },
    'Jane Doe',
    'sample-one-time-invite-token',
  ),
  '03-password-reset': buildPasswordResetEmail('Jane Doe', 'sample-one-time-reset-token'),
  '04-attendance-request': buildAttendanceCorrectionRequestEmail({
    approverName: 'Ravi Kumar',
    employeeName: 'Riya Sharma',
    employeeCode: 'EMP-2026-0001',
    date: '2026-11-30',
    reason: 'Forgot to log late departure',
    link: 'http://localhost:5175/app/attendance?review=sample',
  }),
  '05-attendance-decision': buildAttendanceDecisionEmail({
    recipientName: 'Riya Sharma',
    employeeName: 'Riya Sharma',
    date: '2026-11-30',
    approved: true,
    note: 'Verified with manager',
    link: 'http://localhost:5175/app/attendance?review=sample',
  }),
  '06-rejection': buildRejectionEmail('Acme Technologies Pvt Ltd', 'Incomplete registration details'),
  '07-suspension': buildSuspensionEmail('Acme Technologies Pvt Ltd', 'Subscription expired'),
};

for (const [name, mail] of Object.entries(samples)) {
  fs.writeFileSync(new URL(`${name}.html`, dir), mail.html);
  fs.writeFileSync(new URL(`${name}.txt`, dir), `${mail.subject}\n\n${mail.text}`);
  console.log(`${name}: ${mail.subject}`);
}
console.log(`\nPreviews written to ${dir.pathname}`);
