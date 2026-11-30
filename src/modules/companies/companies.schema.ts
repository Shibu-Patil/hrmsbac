import { col } from '../database/database.js';

export interface CompanyDoc {
  _id: string;
  organization_id: string;
  code: string;
  name: string;
  status: string;
  settings: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export const companies = () => col<CompanyDoc>('companies');
