import { col } from '../database/database.js';

/** Users, refresh tokens and one-time links owned by the auth domain. */
export interface UserDoc {
  _id: string;
  organization_id: string | null;
  email: string;
  name: string;
  password_hash: string;
  role: string;
  status: string;
  phone?: string | null;
  must_change_password: number;
  token_version: number;
  failed_attempts: number;
  lock_until: string | null;
  last_login_at: string | null;
  invited_by?: string | null;
  invited_at?: string | null;
  activated_at?: string | null;
  password_changed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface RefreshTokenDoc {
  _id: string;
  user_id: string;
  organization_id: string | null;
  token_hash: string;
  family_id: string;
  expires_at: string;
  revoked_at: string | null;
  revoke_reason?: string | null;
  created_at: string;
}

export interface OneTimeTokenDoc {
  _id: string;
  user_id: string;
  organization_id: string | null;
  purpose: 'INVITE' | 'RESET';
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  requested_by?: string | null;
  created_at: string;
}

export const users = () => col<UserDoc>('users');
export const refreshTokens = () => col<RefreshTokenDoc>('refresh_tokens');
export const oneTimeTokens = () => col<OneTimeTokenDoc>('one_time_tokens');
