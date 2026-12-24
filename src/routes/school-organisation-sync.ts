import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';

const router = Router();
router.use(requireAuth);

function requireSchoolVerificationAdmin(req: AuthenticatedRequest) {
  if (!req.auth?.subject) throw new ApiError(401, 'AUTH_REQUIRED', 'A signed-in MAX account is required');
  const claims = req.auth.claims;
  const scopes = Array.isArray(claims.scopes) ? claims.scopes : [];
  const roles = Array.isArray(claims.roles) ? claims.roles : [];
  const platformRole = typeof claims.platform_role === 'string' ? claims.platform_role : '';
  const authUser = claims.user && typeof claims.user === 'object' ? claims.user as Record<string, unknown> : {};
  const allowed = authUser.isAdmin === true || scopes.includes('schools:verify') ||
    roles.some((role) => ['MAX_ADMIN', 'SUPER_ADMIN'].includes(String(role).toUpperCase())) ||
    ['MAX_ADMIN', 'SUPER_ADMIN'].includes(platformRole.toUpperCase());
  if (!allowed) throw new ApiError(403, 'SCHOOL_VERIFICATION_ADMIN_REQUIRED', 'A MAX platform administrator is required to synchronise school verification');
}

router.post('/:businessId/verification-sync', async (req: AuthenticatedRequest, res, next) => {
  try {
    requireSchoolVerificationAdmin(req);
    const businessId = z.string().uuid().parse(req.params.businessId);
    const input = z.object({ verificationStatus: z.enum(['VERIFIED', 'REJECTED']) }).parse(req.body);
    const principal = req.auth!;
    const pendingSchools = await prisma.school.findMany({
      where: { status: 'PENDING_REVIEW' },
      select: { id: true, settings: true }
    });
    const linkedSchoolIds = pendingSchools
      .filter((school) => {
        const settings = school.settings && typeof school.settings === 'object' && !Array.isArray(school.settings)
          ? school.settings as Record<string, unknown>
          : {};
        const organisation = settings.organisation && typeof settings.organisation === 'object' && !Array.isArray(settings.organisation)
          ? settings.organisation as Record<string, unknown>
          : {};
        return organisation.provider === 'MAX_AUTH' && organisation.businessId === businessId;
      })
      .map((school) => school.id);

    if (linkedSchoolIds.length === 0) {
      res.json({ data: { synchronised: 0, schoolIds: [], verificationStatus: input.verificationStatus } });
      return;
    }

    const updated = await prisma.school.updateMany({
      where: { id: { in: linkedSchoolIds }, status: 'PENDING_REVIEW' },
      data: {
        status: input.verificationStatus === 'VERIFIED' ? 'ACTIVE' : 'REJECTED',
        reviewNotes: input.verificationStatus === 'REJECTED' ? 'The linked MAX Auth organisation was rejected.' : null,
        reviewedAt: new Date(),
        reviewedBySubject: principal.subject
      }
    });

    res.json({
      data: {
        synchronised: updated.count,
        schoolIds: linkedSchoolIds,
        verificationStatus: input.verificationStatus
      }
    });
  } catch (error) { next(error); }
});

export const schoolOrganisationSyncRouter = router;
