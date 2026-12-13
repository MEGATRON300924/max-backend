import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';
import type { GeminiModelProfile } from './ai.service.js';

export type ModelRoutingPrincipal = {
  authSubject?: string;
  tier?: string | null;
};

export async function resolveModelProfile(
  principal: ModelRoutingPrincipal,
  selectedSchoolId?: string | null,
  codingMode = false
): Promise<GeminiModelProfile> {
  // Code mode is selected explicitly, but its caller must separately complete
  // the MAX Auth subscription and usage check before invoking the model.
  if (codingMode) return 'code';

  if (String(principal.tier || '').toUpperCase() === 'STUDENT') return 'student';

  if (!selectedSchoolId || !principal.authSubject) return 'general';
  const parsedSchoolId = z.string().uuid().safeParse(selectedSchoolId);
  if (!parsedSchoolId.success) {
    throw new ApiError(400, 'INVALID_SCHOOL_CONTEXT', 'The selected school context is invalid.');
  }

  const membership = await prisma.schoolMembership.findFirst({
    where: {
      schoolId: parsedSchoolId.data,
      authSubject: principal.authSubject,
      status: 'ACTIVE',
      role: 'STUDENT',
      school: { status: 'ACTIVE' }
    },
    select: { id: true }
  });

  return membership ? 'student' : 'general';
}
