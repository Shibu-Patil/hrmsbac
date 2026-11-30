import { randomUUID } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';

export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
  template: string;
  metadata?: Record<string, unknown>;
}

export interface EmailSendResult {
  messageId: string;
  provider: string;
}

export interface EmailProvider {
  readonly name: string;
  send(payload: EmailPayload): Promise<EmailSendResult>;
}

/** Safe local default: delivery metadata only; one-time links are never stored. */
class ConsoleEmailProvider implements EmailProvider {
  readonly name = 'console';

  async send(payload: EmailPayload): Promise<EmailSendResult> {
    const messageId = `console-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    console.info(`[mail:${payload.template}] -> ${payload.to} | ${payload.subject}`);
    if (!env.isProduction && typeof payload.metadata?.devLink === 'string') {
      console.info(`[mail:dev-preview] ${String(payload.metadata.devLink)}`);
    }
    return { messageId, provider: this.name };
  }
}

class NoopEmailProvider implements EmailProvider {
  readonly name = 'noop';
  async send(): Promise<EmailSendResult> {
    return { messageId: `noop-${Date.now()}`, provider: this.name };
  }
}

/** Dev-only: signals to the API layer that one-time links may be returned. */
class PreviewEmailProvider implements EmailProvider {
  readonly name = 'preview';
  async send(payload: EmailPayload): Promise<EmailSendResult> {
    const messageId = `preview-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    console.info(`[mail:preview] -> ${payload.to} | ${payload.subject}`);
    if (!env.isProduction && typeof payload.metadata?.devLink === 'string') {
      console.info(`[mail:dev-preview] ${String(payload.metadata.devLink)}`);
    }
    return { messageId, provider: this.name };
  }
}

/** Real inbox delivery through SMTP (e.g. Gmail SMTP with an App Password). */
class SmtpEmailProvider implements EmailProvider {
  readonly name = 'smtp';
  private transporter: Transporter | undefined;

  private getTransporter(): Transporter {
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        host: env.smtpHost,
        port: env.smtpPort,
        secure: env.smtpSecure,
        auth: { user: env.smtpUser, pass: env.smtpPass },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
    }
    return this.transporter;
  }

  async send(payload: EmailPayload): Promise<EmailSendResult> {
    const result = await this.getTransporter().sendMail({
      from: env.emailFrom,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      ...(payload.html ? { html: payload.html } : {}),
    });
    return { messageId: result.messageId, provider: this.name };
  }
}

/** Gmail API over HTTPS, for hosts that block outbound SMTP ports. */
class GmailApiEmailProvider implements EmailProvider {
  readonly name = 'gmail';
  private accessToken: string | undefined;
  private tokenExpiresAt = 0;

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60_000) return this.accessToken;
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.gmailClientId,
        client_secret: env.gmailClientSecret,
        refresh_token: env.gmailRefreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (!response.ok) throw new Error(`Gmail OAuth token refresh failed (${response.status})`);
    const data = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new Error('Gmail OAuth response contained no access token');
    this.accessToken = data.access_token;
    this.tokenExpiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;
    return this.accessToken;
  }

  private buildRawMessage(payload: EmailPayload): string {
    const subject = `=?UTF-8?B?${Buffer.from(payload.subject, 'utf8').toString('base64')}?=`;
    const headers = [
      `From: ${env.gmailSender || env.emailFrom}`,
      `To: ${payload.to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
    ];
    const boundary = `----hrms-${randomUUID()}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const body = [
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(payload.text, 'utf8').toString('base64'),
      `--${boundary}--`,
    ].join('\r\n');
    return Buffer.from([...headers, '', body].join('\r\n'), 'utf8').toString('base64url');
  }

  private async sendWithToken(token: string, raw: string): Promise<Response> {
    return fetch(
      `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(env.gmailUserId)}/messages/send`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw }),
      },
    );
  }

  async send(payload: EmailPayload): Promise<EmailSendResult> {
    const raw = this.buildRawMessage(payload);
    let response = await this.sendWithToken(await this.getAccessToken(), raw);
    if (response.status === 401) {
      this.accessToken = undefined;
      this.tokenExpiresAt = 0;
      response = await this.sendWithToken(await this.getAccessToken(), raw);
    }
    if (!response.ok) throw new Error(`Gmail API send failed (${response.status})`);
    const result = (await response.json()) as { id?: string };
    return { messageId: result.id ?? `gmail-${Date.now()}`, provider: this.name };
  }
}

/** Generic HTTPS mail webhook (e.g. Google Apps Script) with a shared secret. */
class WebhookEmailProvider implements EmailProvider {
  readonly name = 'webhook';

  async send(payload: EmailPayload): Promise<EmailSendResult> {
    if (!env.mailWebhookUrl || !env.mailWebhookSecret) {
      throw new Error('MAIL_WEBHOOK_URL and MAIL_WEBHOOK_SECRET are required');
    }
    const response = await fetch(env.mailWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: env.mailWebhookSecret,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        template: payload.template,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Mail webhook failed (${response.status})`);
    let result: { ok?: boolean; error?: string };
    try {
      result = (await response.json()) as { ok?: boolean; error?: string };
    } catch {
      throw new Error('Mail webhook returned a non-JSON response');
    }
    if (result.ok !== true) {
      throw new Error(`Mail webhook did not confirm delivery: ${result.error ?? JSON.stringify(result)}`);
    }
    return { messageId: `webhook-${Date.now()}`, provider: this.name };
  }
}

export function createEmailProvider(name: string): EmailProvider {
  if (name === 'noop') return new NoopEmailProvider();
  if (name === 'preview') return new PreviewEmailProvider();
  if (name === 'smtp') return new SmtpEmailProvider();
  if (name === 'gmail') return new GmailApiEmailProvider();
  if (name === 'webhook') return new WebhookEmailProvider();
  return new ConsoleEmailProvider();
}

let provider: EmailProvider = createEmailProvider(env.emailProvider);

export const getEmailProvider = (): EmailProvider => provider;
export const setEmailProvider = (next: EmailProvider): void => {
  provider = next;
};
