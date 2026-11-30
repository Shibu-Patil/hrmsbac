import { col } from '../database/database.js';

export interface ConfigurationValueDoc {
  _id: string;
  organization_id: string;
  company_id: string | null;
  scope: 'ORGANIZATION' | 'COMPANY' | 'BRANCH' | 'EMPLOYEE';
  key: string;
  value: unknown;
  version: number;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface ConfigurationHistoryDoc {
  _id: string;
  organization_id: string;
  company_id: string | null;
  scope: string;
  key: string;
  old_value: unknown;
  new_value: unknown;
  version: number;
  changed_by: string;
  created_at: string;
}

export const configurationValues = () => col<ConfigurationValueDoc>('configuration_values');
export const configurationHistory = () => col<ConfigurationHistoryDoc>('configuration_history');
