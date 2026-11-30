import { Router } from 'express';
import { asyncHandler, ok, parseBody } from '../../common/http.js';
import { authRateLimit } from '../../middleware/rate-limit.js';
import { requireAuth } from '../../middleware/auth.js';
import {
  acceptInvite,
  forgotPassword,
  getMe,
  getOneTimeInfo,
  login,
  logout,
  refreshSession,
  resetPassword,
} from './auth.service.js';
import {
  acceptInviteSchema,
  forgotPasswordSchema,
  loginSchema,
  oneTimeInfoSchema,
  refreshSchema,
  registerOrganizationSchema,
  resetPasswordSchema,
} from './auth.validation.js';
import { registerOrganization } from '../organizations/organizations.service.js';

export const authRouter = Router();

authRouter.use(authRateLimit);

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const input = parseBody(registerOrganizationSchema, req.body);
    const organization = await registerOrganization(input);
    ok(res, { organization }, 201);
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const input = parseBody(loginSchema, req.body);
    ok(res, await login(input));
  }),
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const input = parseBody(refreshSchema, req.body);
    ok(res, await refreshSession(input.refreshToken));
  }),
);

authRouter.post(
  '/forgot-password',
  asyncHandler(async (req, res) => {
    const input = parseBody(forgotPasswordSchema, req.body);
    ok(res, await forgotPassword(input));
  }),
);

authRouter.get(
  '/one-time-info',
  asyncHandler(async (req, res) => {
    const input = parseBody(oneTimeInfoSchema, req.query);
    ok(res, await getOneTimeInfo(input.token, input.purpose));
  }),
);

authRouter.post(
  '/reset-password',
  asyncHandler(async (req, res) => {
    const input = parseBody(resetPasswordSchema, req.body);
    ok(res, await resetPassword(input.token, input.newPassword));
  }),
);

authRouter.post(
  '/accept-invite',
  asyncHandler(async (req, res) => {
    const input = parseBody(acceptInviteSchema, req.body);
    ok(res, await acceptInvite(input.token, input.newPassword, input.name));
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    ok(res, await getMe(req.auth!.userId));
  }),
);

authRouter.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    await logout(req.auth!.userId, typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined);
    ok(res, { message: 'Signed out' });
  }),
);
