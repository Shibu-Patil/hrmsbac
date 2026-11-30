import type { Request } from 'express';
import { findMany, insertOne, jsonParse, nowIso, uuid } from '../database/database.js';
import type { AuditLogDoc } from './audit.schema.js';

export interface AuditInput {
  req?: Request;
  organizationId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  module: string;
  action: string;
  entityType?: string;
  entityId?: string;
  oldValues?: unknown;
  newValues?: unknown;
  reason?: string;
}

/** Append-only: there is intentionally no update or delete path. */
export async function recordAudit(input: AuditInput): Promise<void> {
  await insertOne('audit_logs', {
    _id: uuid(),
    organization_id: input.organizationId ?? null,
    actor_id: input.actorId ?? null,
    actor_role: input.actorRole ?? null,
    module: input.module,
    action: input.action,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    old_values: input.oldValues ?? null,
    new_values: input.newValues ?? null,
    reason: input.reason ?? null,
    ip: input.req?.ip ?? null,
    user_agent: input.req?.get('user-agent') ?? null,
    created_at: nowIso(),
  });
}

export async function listAudit(query: { organizationId?: string | null; limit?: number }) {
  const limit = Math.min(Math.max(query.limit ?? 100, 1), 500);
  const rows = await findMany<AuditLogDoc>(
    'audit_logs',
    query.organizationId ? { organization_id: query.organizationId } : {},
    { sort: { created_at: -1 }, limit },
  );
  return rows.map((row) => ({
    id: row._id,
    organizationId: row.organization_id,
    actorId: row.actor_id,
    actorRole: row.actor_role,
    module: row.module,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    oldValues: jsonParse(row.old_values, null),
    newValues: jsonParse(row.new_values, null),
    reason: row.reason,
    ip: row.ip,
    createdAt: row.created_at,
  }));
}
