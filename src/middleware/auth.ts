import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { env } from '../config/env.js';
import { verifyJwt } from '../common/crypto.js';
import { ForbiddenError, UnauthorizedError } from '../common/errors.js';
import { findOne } from '../modules/database/database.js';

interface UserRow {
  _id: string;
  organization_id: string | null;
  email: string;
  name: string;
  role: string;
  status: string;
  token_version: number;
}

interface OrgRow {
  status: string;
}

export const ROLES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ORG_OWNER: 'ORG_OWNER',
  ORG_ADMIN: 'ORG_ADMIN',
  ORG_HR: 'ORG_HR',
  ORG_FINANCE: 'ORG_FINANCE',
  ORG_AUDITOR: 'ORG_AUDITOR',
  EMPLOYEE: 'EMPLOYEE',
} as const;

async function authenticate(req: Request): Promise<void> {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new UnauthorizedError();

  const payload = verifyJwt(token, env.jwtSecret);
  if (!payload || payload.type !== 'access' || !payload.sub) throw new UnauthorizedError('Invalid or expired token');

  const user = await findOne<UserRow>('users', { _id: payload.sub });
  if (!user || user.status !== 'ACTIVE') throw new UnauthorizedError('Account is not active');
  if (user.token_version !== payload.ver) throw new UnauthorizedError('Session has been revoked');

  if (user.organization_id) {
    const org = await findOne<OrgRow>('organizations', { _id: user.organization_id });
    if (!org || org.status !== 'ACTIVE') {
      throw new ForbiddenError('Organization account is not active', 'ORGANIZATION_NOT_ACTIVE');
    }
  }

  req.auth = {
    userId: user._id,
    organizationId: user.organization_id,
    email: user.email,
    name: user.name,
    role: user.role,
    tokenVersion: user.token_version,
  };
}

export const requireAuth: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  authenticate(req).then(() => next()).catch(next);
};

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) return next(new UnauthorizedError());
  if (req.auth.role !== ROLES.SUPER_ADMIN) return next(new ForbiddenError('Platform administrator access required'));
  next();
}

export function requireOrgRole(...roles: string[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(new UnauthorizedError());
    if (req.auth.role === ROLES.SUPER_ADMIN || !req.auth.organizationId) {
      return next(new ForbiddenError('Organization access required'));
    }
    if (roles.length > 0 && !roles.includes(req.auth.role)) {
      return next(new ForbiddenError('Your role does not permit this action'));
    }
    next();
  };
}

/** Employee self-service can read some endpoints, but never other tenants. */
export function requireOrgMember(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth || !req.auth.organizationId || req.auth.role === ROLES.SUPER_ADMIN) {
    return next(new ForbiddenError('Organization access required'));
  }
  next();
}
