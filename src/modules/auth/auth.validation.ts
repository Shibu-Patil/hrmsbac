import { z } from 'zod';

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password is too long')
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a number');

export const emailSchema = z.string().trim().email('Enter a valid email address').max(254);

export const registerOrganizationSchema = z.object({
  name: z.string().trim().min(2, 'Organization name is required').max(120),
  legalName: z.string().trim().max(160).optional(),
  email: emailSchema,
  phone: z.string().trim().min(5, 'Contact number is required').max(30),
  address: z.record(z.string()).optional(),
  adminName: z.string().trim().min(2, 'Administrator name is required').max(120),
  adminEmail: emailSchema,
  adminPhone: z.string().trim().max(30).optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required'),
  organizationCode: z.string().trim().max(30).optional(),
});

export const refreshSchema = z.object({ refreshToken: z.string().min(1) });

export const forgotPasswordSchema = z.object({
  email: emailSchema,
  organizationCode: z.string().trim().max(30).optional(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  newPassword: passwordSchema,
});

export const acceptInviteSchema = z.object({
  token: z.string().min(1, 'Invitation token is required'),
  newPassword: passwordSchema,
  name: z.string().trim().min(2).max(120).optional(),
});

export const oneTimeInfoSchema = z.object({
  token: z.string().min(1),
  purpose: z.enum(['INVITE', 'RESET']),
});
