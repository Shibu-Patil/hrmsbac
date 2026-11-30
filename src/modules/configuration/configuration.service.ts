import { BadRequestError } from '../../common/errors.js';
import { findMany, findOne, insertOne, jsonParse, nowIso, updateOne, uuid } from '../database/database.js';
import { recordAudit } from '../audit/audit.service.js';
import type { ConfigurationValueDoc } from './configuration.schema.js';

/** Global platform defaults — the first layer of the inheritance engine. */
export const GLOBAL_DEFAULTS: Record<string, unknown> = {
  workingHoursStart: '09:00',
  workingHoursEnd: '18:00',
  weeklyOff: ['SATURDAY', 'SUNDAY'],
  annualLeaveDays: 18,
  employeeIdFormat: 'EMP-{YEAR}-{NUMBER}',
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  dateFormat: 'DD/MM/YYYY',
  financialYearStartMonth: 4,
  leaveApprovalRequired: true,
  probationMonths: 6,
};

type ValueRow = ConfigurationValueDoc;

export interface EffectiveSetting {
  key: string;
  value: unknown;
  source: 'GLOBAL' | 'ORGANIZATION' | 'COMPANY';
  sourceLabel: string;
  overridden: boolean;
  version: number | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

const scopeLabel: Record<string, string> = {
  GLOBAL: 'Platform default',
  ORGANIZATION: 'Organization default',
  COMPANY: 'Company override',
  BRANCH: 'Branch override',
  EMPLOYEE: 'Individual override',
};

async function lookup(organizationId: string, companyId: string | null): Promise<ValueRow[]> {
  if (companyId) {
    return findMany<ValueRow>('configuration_values', {
      organization_id: organizationId,
      $or: [
        { scope: 'ORGANIZATION', company_id: null },
        { scope: 'COMPANY', company_id: companyId },
      ],
    });
  }
  return findMany<ValueRow>('configuration_values', {
    organization_id: organizationId,
    scope: 'ORGANIZATION',
    company_id: null,
  });
}

export async function getEffectiveConfig(organizationId: string, companyId: string | null): Promise<EffectiveSetting[]> {
  const rows = await lookup(organizationId, companyId);
  const orgValues = new Map(rows.filter((row) => row.scope === 'ORGANIZATION').map((row) => [row.key, row]));
  const companyValues = new Map(rows.filter((row) => row.scope === 'COMPANY').map((row) => [row.key, row]));
  const keys = Array.from(new Set([...Object.keys(GLOBAL_DEFAULTS), ...rows.map((row) => row.key)])).sort();

  return keys.map((key) => {
    const orgRow = orgValues.get(key);
    const companyRow = companyId ? companyValues.get(key) : undefined;
    const chosen = companyRow ?? orgRow;
    const source: EffectiveSetting['source'] = companyRow ? 'COMPANY' : orgRow ? 'ORGANIZATION' : 'GLOBAL';
    return {
      key,
      value: chosen ? jsonParse(chosen.value, GLOBAL_DEFAULTS[key]) : GLOBAL_DEFAULTS[key],
      source,
      sourceLabel: scopeLabel[source] ?? source,
      overridden: Boolean(chosen),
      version: chosen?.version ?? null,
      updatedBy: chosen?.updated_by ?? null,
      updatedAt: chosen?.updated_at ?? null,
    };
  });
}

export async function getEffectiveValue(organizationId: string, companyId: string | null, key: string): Promise<unknown> {
  const setting = (await getEffectiveConfig(organizationId, companyId)).find((item) => item.key === key);
  return setting?.value ?? GLOBAL_DEFAULTS[key];
}

export interface UpsertOverrideInput {
  organizationId: string;
  companyId: string | null;
  scope: 'ORGANIZATION' | 'COMPANY';
  key: string;
  value: unknown;
  actorId: string;
  actorRole: string;
}

export async function upsertOverride(input: UpsertOverrideInput) {
  if (!['ORGANIZATION', 'COMPANY'].includes(input.scope)) throw new BadRequestError('Invalid configuration scope', 'INVALID_SCOPE');
  if (input.scope === 'COMPANY' && !input.companyId) {
    throw new BadRequestError('companyId is required for a company override', 'MISSING_COMPANY_ID');
  }
  if (!input.key.trim()) throw new BadRequestError('Configuration key is required', 'MISSING_KEY');

  const existing = await findOne<ValueRow>('configuration_values', {
    organization_id: input.organizationId,
    company_id: input.companyId,
    scope: input.scope,
    key: input.key,
  });
  const version = (existing?.version ?? 0) + 1;
  const timestamp = nowIso();
  const id = existing?._id ?? uuid();

  await updateOne('configuration_values', { _id: id }, {
    $set: {
      organization_id: input.organizationId,
      company_id: input.companyId,
      scope: input.scope,
      key: input.key,
      value: input.value,
      version,
      updated_by: input.actorId,
      created_at: existing?.created_at ?? timestamp,
      updated_at: timestamp,
    },
  }, { upsert: true });

  await insertOne('configuration_history', {
    _id: uuid(),
    organization_id: input.organizationId,
    company_id: input.companyId,
    scope: input.scope,
    key: input.key,
    old_value: existing?.value ?? null,
    new_value: input.value,
    version,
    changed_by: input.actorId,
    created_at: timestamp,
  });

  await recordAudit({
    organizationId: input.organizationId,
    actorId: input.actorId,
    actorRole: input.actorRole,
    module: 'CONFIGURATION',
    action: 'CONFIGURATION_OVERRIDDEN',
    entityType: 'ConfigurationValue',
    entityId: id,
    oldValues: existing ? { value: existing.value, version: existing.version } : null,
    newValues: { scope: input.scope, companyId: input.companyId, key: input.key, value: input.value, version },
  });

  return { id, key: input.key, scope: input.scope, value: input.value, version };
}

export async function getConfigurationHistory(organizationId: string, key?: string) {
  const rows = await findMany<Record<string, unknown>>(
    'configuration_history',
    key ? { organization_id: organizationId, key } : { organization_id: organizationId },
    { sort: { created_at: -1 }, limit: 100 },
  );
  return rows.map((row) => ({
    id: row._id,
    scope: row.scope,
    key: row.key,
    companyId: row.company_id,
    oldValue: jsonParse(row.old_value, null),
    newValue: jsonParse(row.new_value, null),
    version: row.version,
    changedBy: row.changed_by,
    createdAt: row.created_at,
  }));
}
