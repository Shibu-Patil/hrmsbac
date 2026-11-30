import { col } from '../modules/database/database.js';

export interface EmailLogDoc {
  _id: string;
  organization_id: string | null;
  to_addr: string;
  subject: string;
  template: string;
  /** Always null for sensitive templates (invite/reset links). */
  body_text: string | null;
  status: 'QUEUED' | 'SENT' | 'FAILED';
  provider: string | null;
  provider_message_id: string | null;
  sent_at: string | null;
  error: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export const emailLogs = () => col<EmailLogDoc>('email_logs');
