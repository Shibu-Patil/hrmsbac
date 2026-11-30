import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, ok, parseBody } from '../../common/http.js';
import { requireAuth, requireSuperAdmin } from '../../middleware/auth.js';
import { listAudit, recordAudit } from '../audit/audit.service.js';
import { listEmailLogs } from '../../notifications/email.service.js';
import {
  approveOrganization,
  getOrganizationRow,
  listOrganizations,
  reactivateOrganization,
  rejectOrganization,
  resendOwnerInvite,
  suspendOrganization,
  toPublicOrganization,
  getPlatformOverview,
} from '../organizations/organizations.service.js';

export const platformRouter = Router();
platformRouter.use(requireAuth, requireSuperAdmin);

const reasonSchema = z.object({ reason: z.string().trim().min(3, 'A reason is required').max(500) });
const noteSchema = z.object({ note: z.string().trim().max(500).optional() });

function actor(req: Express.Request) {
  return { id: req.auth!.userId, role: req.auth!.role };
}

platformRouter.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    ok(res, await getPlatformOverview());
  }),
);

platformRouter.get(
  '/organizations',
  asyncHandler(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    ok(res, { organizations: await listOrganizations({ status, search }) });
  }),
);

platformRouter.get(
  '/organizations/:id',
  asyncHandler(async (req, res) => {
    ok(res, { organization: toPublicOrganization(await getOrganizationRow(req.params.id)) });
  }),
);

platformRouter.post(
  '/organizations/:id/approve',
  asyncHandler(async (req, res) => {
    const input = parseBody(noteSchema, req.body ?? {});
    ok(res, await approveOrganization(req.params.id, actor(req), input.note));
  }),
);

platformRouter.post(
  '/organizations/:id/reject',
  asyncHandler(async (req, res) => {
    const input = parseBody(reasonSchema, req.body);
    const organization = await rejectOrganization(req.params.id, input.reason, actor(req));
    ok(res, { organization });
  }),
);

platformRouter.post(
  '/organizations/:id/suspend',
  asyncHandler(async (req, res) => {
    const input = parseBody(reasonSchema, req.body);
    const organization = await suspendOrganization(req.params.id, input.reason, actor(req));
    ok(res, { organization });
  }),
);

platformRouter.post(
  '/organizations/:id/reactivate',
  asyncHandler(async (req, res) => {
    const input = parseBody(noteSchema, req.body ?? {});
    const organization = await reactivateOrganization(req.params.id, actor(req), input.note);
    ok(res, { organization });
  }),
);

platformRouter.post(
  '/organizations/:id/resend-invite',
  asyncHandler(async (req, res) => {
    ok(res, await resendOwnerInvite(req.params.id, actor(req)));
  }),
);

platformRouter.get(
  '/audit',
  asyncHandler(async (req, res) => {
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
    ok(res, { entries: await listAudit({ limit }) });
  }),
);

platformRouter.get(
  '/email-logs',
  asyncHandler(async (req, res) => {
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
    ok(res, { emails: await listEmailLogs(limit) });
  }),
);

platformRouter.post(
  '/audit/note',
  asyncHandler(async (req, res) => {
    // Demonstrates the privileged, explicitly-audited access path.
    const input = parseBody(z.object({ note: z.string().min(1).max(500) }), req.body);
    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      module: 'PLATFORM',
      action: 'PRIVILEGED_ACCESS_RECORDED',
      entityType: 'Platform',
      newValues: { note: input.note },
    });
    ok(res, { message: 'Access recorded' }, 201);
  }),
);
