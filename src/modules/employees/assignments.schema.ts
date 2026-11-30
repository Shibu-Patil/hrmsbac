import { col } from '../database/database.js';

/** Effective-dated company assignment. null company_id = direct to organization. */
export interface EmployeeCompanyAssignmentDoc {
  _id: string;
  organization_id: string;
  employee_id: string;
  company_id: string | null;
  effective_from: string;
  effective_to: string | null;
  reason: string | null;
  created_by: string;
  created_at: string;
}

export const employeeCompanyAssignments = () => col<EmployeeCompanyAssignmentDoc>('employee_company_assignments');
