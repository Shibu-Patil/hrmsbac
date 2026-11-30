import { col } from '../database/database.js';

export interface AuditLogDoc {
  _id: string;
  organization_id: string | null;
  actor_id: string | null;
  actor_role: string | null;
  module: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  old_values: unknown;
  new_values: unknown;
  reason: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
}

/** Append-only: no update/delete helper is exported. */
export const auditLogs = () => col<AuditLogDoc>('audit_logs');
