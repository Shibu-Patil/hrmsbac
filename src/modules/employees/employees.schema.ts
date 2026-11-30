import { col } from '../database/database.js';

export interface EmployeeDoc {
  _id: string;
  organization_id: string;
  company_id: string | null;
  employee_code: string;
  full_name: string;
  email: string | null;
  department: string | null;
  designation: string | null;
  status: string;
  joining_date: string | null;
  created_at: string;
  updated_at: string;
}

export const employees = () => col<EmployeeDoc>('employees');
