import { env } from '../config/env.js';

export interface MailContent {
  subject: string;
  text: string;
  html: string;
  link?: string;
}

function linkFor(path: string, token: string): string {
  return `${env.appBaseUrl}${path}?token=${encodeURIComponent(token)}`;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Shared branded HTML shell. All dynamic values must be escaped before use. */
function htmlShell(title: string, paragraphs: string[], link?: string, cta?: string): string {
  const body = paragraphs.map((line) => `<p style="margin:0 0 14px;line-height:1.6;color:#334155;font-size:14px">${line}</p>`).join('');
  const action = link
    ? `<p style="margin:26px 0"><a href="${escapeHtml(link)}" style="background:#4f46e5;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">${escapeHtml(cta ?? 'Open link')}</a></p>
       <p style="font-size:12px;color:#94a3b8;line-height:1.6">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${escapeHtml(link)}</span></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;background:#f8fafc;padding:24px">
    <div style="max-width:560px;margin:auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden">
      <div style="background:#0f172a;padding:18px 28px;color:#ffffff;font-family:Inter,Arial,sans-serif">
        <strong style="font-size:16px;letter-spacing:-0.2px">HRMS Platform</strong>
        <span style="float:right;font-size:11px;color:#a5b4fc">${escapeHtml(env.appBaseUrl)}</span>
      </div>
      <div style="padding:28px;font-family:Inter,Arial,sans-serif">
        <h1 style="font-size:20px;color:#0f172a;margin:0 0 18px">${escapeHtml(title)}</h1>
        ${body}
        ${action}
      </div>
      <div style="border-top:1px solid #e2e8f0;padding:16px 28px;font-family:Inter,Arial,sans-serif;font-size:11px;color:#94a3b8">
        Automated message from your HRMS platform. Please do not reply to this email.
      </div>
    </div>
  </body></html>`;
}

export function buildRegistrationNotice(org: {
  name: string;
  code: string;
  adminName: string;
  adminEmail: string;
}): MailContent {
  const link = `${env.appBaseUrl}/platform/organizations`;
  const subject = `New organization awaiting approval: ${org.name}`;
  const text = [
    'A new organization has registered and is awaiting review.',
    '',
    `Organization: ${org.name} (${org.code})`,
    `Administrator: ${org.adminName} <${org.adminEmail}>`,
    '',
    `Review it in the platform console: ${link}`,
    '',
    'Automated message from your HRMS platform. Please do not reply.',
  ].join('\n');
  return {
    subject,
    text,
    link,
    html: htmlShell('New registration awaiting approval', [
      `Organization: <strong>${escapeHtml(org.name)}</strong> (${escapeHtml(org.code)})`,
      `Administrator: ${escapeHtml(org.adminName)} &lt;${escapeHtml(org.adminEmail)}&gt;`,
      'Sign in to the platform console to approve or reject this application.',
    ], link, 'Review registration'),
  };
}

export function buildApprovalEmail(
  org: { name: string; code: string },
  recipientName: string,
  token: string,
): MailContent {
  const link = linkFor('/accept-invite', token);
  const subject = `Your ${org.name} HRMS administrator account is ready`;
  const text = [
    `Hello ${recipientName},`,
    '',
    `Your organization "${org.name}" has been approved by the platform administrator.`,
    `Organization code: ${org.code}`,
    '',
    'Set your password using the single-use link below to activate your account:',
    '',
    link,
    '',
    `This link expires in ${env.inviteTokenTtlHours} hours and can only be used once.`,
    'If you did not expect this email, contact platform support.',
    '',
    'Automated message from your HRMS platform. Please do not reply.',
  ].join('\n');
  return {
    subject,
    text,
    link,
    html: htmlShell('Your organization is approved', [
      `Hello ${escapeHtml(recipientName)},`,
      `Your organization <strong>${escapeHtml(org.name)}</strong> has been approved.`,
      `Organization code: <strong>${escapeHtml(org.code)}</strong>`,
      `This link expires in ${env.inviteTokenTtlHours} hours and can only be used once.`,
    ], link, 'Set my password'),
  };
}

export function buildRejectionEmail(orgName: string, reason: string): MailContent {
  const link = `${env.appBaseUrl}/register`;
  const subject = `Update on your ${orgName} registration`;
  const text = [
    'Hello,',
    '',
    `The registration for ${orgName} was not approved.`,
    '',
    `Reason: ${reason}`,
    '',
    `You may correct the details and register again: ${link}`,
    '',
    'Automated message from your HRMS platform. Please do not reply.',
  ].join('\n');
  return {
    subject,
    text,
    link,
    html: htmlShell('Registration update', [
      `The registration for <strong>${escapeHtml(orgName)}</strong> was not approved.`,
      `Reason: ${escapeHtml(reason)}`,
      'You may correct the details and register again.',
    ], link, 'Register again'),
  };
}

export function buildSuspensionEmail(orgName: string, reason: string): MailContent {
  const link = `${env.appBaseUrl}/login`;
  const subject = `Your ${orgName} HRMS account has been suspended`;
  const text = [
    'Hello,',
    '',
    `The HRMS account for ${orgName} has been suspended.`,
    '',
    `Reason: ${reason}`,
    '',
    'Please contact platform support for assistance.',
    '',
    'Automated message from your HRMS platform. Please do not reply.',
  ].join('\n');
  return {
    subject,
    text,
    link,
    html: htmlShell('Account suspended', [
      `The HRMS account for <strong>${escapeHtml(orgName)}</strong> has been suspended.`,
      `Reason: ${escapeHtml(reason)}`,
      'Please contact platform support for assistance.',
    ], link, 'Open sign in'),
  };
}

export function buildAttendanceCorrectionRequestEmail(input: {
  approverName: string;
  employeeName: string;
  employeeCode: string;
  date: string;
  reason: string;
  link: string;
}): MailContent {
  const subject = `Attendance correction approval required — ${input.employeeName}`;
  const text = [
    `Hello ${input.approverName},`,
    '',
    `${input.employeeName} (${input.employeeCode}) requested a correction to attendance for ${input.date}.`,
    '',
    `Reason: ${input.reason}`,
    '',
    `Review and approve or reject the request: ${input.link}`,
    '',
    'This action is recorded in the audit log.',
    '',
    'Automated message from your HRMS platform. Please do not reply.',
  ].join('\n');
  return {
    subject,
    text,
    link: input.link,
    html: htmlShell('Attendance correction requested', [
      `Hello ${escapeHtml(input.approverName)},`,
      `<strong>${escapeHtml(input.employeeName)}</strong> (${escapeHtml(input.employeeCode)}) requested a correction for <strong>${escapeHtml(input.date)}</strong>.`,
      `Reason: ${escapeHtml(input.reason)}`,
      'This decision is recorded in the audit log.',
    ], input.link, 'Review request'),
  };
}

export function buildAttendanceDecisionEmail(input: {
  recipientName: string;
  employeeName: string;
  date: string;
  approved: boolean;
  note?: string;
  link: string;
}): MailContent {
  const decision = input.approved ? 'approved' : 'rejected';
  const subject = `Attendance correction ${decision} — ${input.date}`;
  const text = [
    `Hello ${input.recipientName},`,
    '',
    `The attendance correction for ${input.employeeName} on ${input.date} was ${decision}.`,
    ...(input.note ? [`Note: ${input.note}`] : []),
    '',
    `View the attendance record: ${input.link}`,
    '',
    'Automated message from your HRMS platform. Please do not reply.',
  ].join('\n');
  return {
    subject,
    text,
    link: input.link,
    html: htmlShell(`Correction ${decision}`, [
      `Hello ${escapeHtml(input.recipientName)},`,
      `The correction for <strong>${escapeHtml(input.employeeName)}</strong> on <strong>${escapeHtml(input.date)}</strong> was ${decision}.`,
      ...(input.note ? [`Note: ${escapeHtml(input.note)}`] : []),
    ], input.link, 'View attendance'),
  };
}

export function buildPasswordResetEmail(recipientName: string, token: string): MailContent {
  const link = linkFor('/reset-password', token);
  const subject = 'Reset your HRMS password';
  const text = [
    `Hello ${recipientName},`,
    '',
    'A password reset was requested for your HRMS account.',
    'Use the single-use link below to choose a new password:',
    '',
    link,
    '',
    `This link expires in ${env.passwordResetTtlMinutes} minutes and can only be used once.`,
    'If you did not request it, you can ignore this email.',
    '',
    'Automated message from your HRMS platform. Please do not reply.',
  ].join('\n');
  return {
    subject,
    text,
    link,
    html: htmlShell('Reset your password', [
      `Hello ${escapeHtml(recipientName)},`,
      'A password reset was requested for your HRMS account.',
      `This link expires in ${env.passwordResetTtlMinutes} minutes and can only be used once.`,
      'If you did not request it, you can safely ignore this email.',
    ], link, 'Reset password'),
  };
}
