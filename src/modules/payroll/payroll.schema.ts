import { col } from '../database/database.js';

export type PayFrequency = 'MONTHLY' | 'FORTNIGHTLY' | 'WEEKLY' | 'CUSTOM';

export interface SalaryComponentDef {
  code: string;
  label: string;
  type: 'EARNING' | 'DEDUCTION';
  calculation: 'FIXED' | 'PERCENTAGE' | 'FORMULA';
  /** Fixed amount, percentage, or expression when calculation=FORMULA. */
  value: number | string;
  /** Component code used as the percentage base when calculation=PERCENTAGE. */
  base?: string;
  effectiveFrom?: string;
  appliesToCompany?: string | null;
  statutory?: boolean;
}

export interface StatutoryRule {
  enabled: boolean;
  percentage?: number;
  baseComponent?: string;
  ceiling?: number;
  slabs?: Array<{ from: number; to: number | null; amount: number }>;
}

export interface PayrollSettingsDoc {
  _id: string;
  organization_id: string;
  company_id: string | null;
  effective_from: string;
  version: number;
  pay_frequency: PayFrequency;
  /** Inclusive cutoff days, e.g. [1, 20] for a 1–20 fortnight. */
  cutoff_days: number[];
  currency: string;
  working_days_per_month: number;
  /** When true, pay is prorated by paid attendance days. */
  prorate_by_attendance: boolean;
  components: SalaryComponentDef[];
  statutory: Record<string, StatutoryRule>;
  created_by: string;
  created_at: string;
}

export interface EmployeeSalaryDoc {
  _id: string;
  organization_id: string;
  employee_id: string;
  /** Component code -> amount, e.g. { basic: 50000, hra: 12000 }. */
  amounts: Record<string, number>;
  effective_from: string;
  effective_to: string | null;
  currency: string | null;
  created_by: string;
  created_at: string;
}

export const payrollSettings = () => col<PayrollSettingsDoc>('payroll_settings');
export const employeeSalaryAssignments = () => col<EmployeeSalaryDoc>('employee_salary_assignments');
