import { col } from '../database/database.js';

export interface AttendanceRecordDoc {
  _id: string;
  organization_id: string;
  company_id: string | null;
  employee_id: string;
  record_date: string;
  check_in: string | null;
  check_out: string | null;
  status: string;
  hours: number;
  remarks: string | null;
  source: string;
  created_by?: string;
  updated_by?: string;
  created_at: string;
  updated_at: string;
}

export interface AttendanceCorrectionDoc {
  _id: string;
  organization_id: string;
  record_id: string;
  employee_id: string;
  requested_by: string;
  reason: string;
  changes: Partial<Record<'checkIn' | 'checkOut' | 'status' | 'remarks', string | null>>;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  decision_note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

export const attendanceRecords = () => col<AttendanceRecordDoc>('attendance_records');
export const attendanceCorrections = () => col<AttendanceCorrectionDoc>('attendance_corrections');
