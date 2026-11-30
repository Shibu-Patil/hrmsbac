import { env } from '../config/env.js';
import { findMany, insertOne, jsonParse, nowIso, updateOne, uuid } from '../modules/database/database.js';
import { getEmailProvider, type EmailPayload } from './email.provider.js';
import type { EmailLogDoc } from './email.schema.js';

export const EMAIL_TEMPLATES = {
  ORGANIZATION_REGISTERED: 'organization-registered',
  ORGANIZATION_APPROVED: 'organization-approved',
  ORGANIZATION_REJECTED: 'organization-rejected',
  ORGANIZATION_SUSPENDED: 'organization-suspended',
  ADMIN_INVITE: 'admin-invite',
  PASSWORD_RESET: 'password-reset',
  ATTENDANCE_CORRECTION_REQUESTED: 'attendance-correction-requested',
  ATTENDANCE_CORRECTION_DECIDED: 'attendance-correction-decided',
  ACCOUNT_INVITE: 'account-invite',
} as const;

export interface SendEmailInput {
  to: string;
  subject: string;
  template: string;
  text: string;
  html?: string;
  organizationId?: string | null;
  /** One-time links must never be persisted in plaintext. */
  sensitive?: boolean;
  /** Dev-only link surfaced in the console / API preview response. */
  devLink?: string;
  metadata?: Record<string, unknown>;
}

export interface SendEmailResult {
  provider: string;
  status: 'SENT' | 'FAILED';
  /** Only populated for the dev `preview` provider. */
  previewLink?: string;
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const id = uuid();
  await insertOne('email_logs', {
    _id: id,
    organization_id: input.organizationId ?? null,
    to_addr: input.to.toLowerCase(),
    subject: input.subject,
    template: input.template,
    // Reset/invite links contain one-time secrets. Never store them.
    body_text: input.sensitive ? null : input.text,
    status: 'QUEUED',
    metadata: input.metadata ?? {},
    created_at: nowIso(),
    sent_at: null,
    error: null,
  });

  const payload: EmailPayload = {
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
    template: input.template,
    metadata: {
      ...(input.metadata ?? {}),
      ...(!env.isProduction && input.devLink ? { devLink: input.devLink } : {}),
    },
  };

  try {
    const result = await getEmailProvider().send(payload);
    await updateOne('email_logs', { _id: id }, {
      $set: {
        status: 'SENT',
        provider: result.provider,
        provider_message_id: result.messageId,
        sent_at: nowIso(),
      },
    });
    return {
      provider: result.provider,
      status: 'SENT',
      ...(env.emailProvider === 'preview' && !env.isProduction && input.devLink
        ? { previewLink: input.devLink }
        : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown email provider error';
    await updateOne('email_logs', { _id: id }, { $set: { status: 'FAILED', error: message.slice(0, 1000) } });
    console.error(`[mail] delivery failed for ${input.template}: ${message}`);
    return { provider: getEmailProvider().name, status: 'FAILED' };
  }
}

/** Metadata-only view for platform troubleshooting. Never exposes email bodies. */
export async function listEmailLogs(limit = 100) {
  const rows = await findMany<EmailLogDoc>(
    'email_logs',
    {},
    { sort: { created_at: -1 }, limit: Math.min(Math.max(limit, 1), 500) },
  );
  return rows.map((row) => ({
    id: row._id,
    organizationId: row.organization_id,
    to: row.to_addr,
    subject: row.subject,
    template: row.template,
    status: row.status,
    provider: row.provider,
    error: row.error,
    metadata: jsonParse<Record<string, unknown>>(row.metadata, {}),
    createdAt: row.created_at,
  }));
}
