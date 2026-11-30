import { col } from '../database/database.js';

export type OrgStatus = 'PENDING' | 'APPROVED' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' | 'ARCHIVED';

export interface StatusEntry {
  status: OrgStatus;
  changedBy: string | null;
  changedAt: string;
  reason?: string;
}

export interface OrganizationDoc {
  _id: string;
  code: string;
  name: string;
  legal_name: string | null;
  email: string;
  phone: string | null;
  address: Record<string, string>;
  admin_name: string;
  admin_email: string;
  admin_phone: string | null;
  status: OrgStatus;
  status_history: StatusEntry[];
  rejection_reason: string | null;
  approved_by: string | null;
  approved_at: string | null;
  admin_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export const organizations = () => col<OrganizationDoc>('organizations');
