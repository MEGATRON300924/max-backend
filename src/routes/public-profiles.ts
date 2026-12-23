import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { env } from '../config/env.js';

type PublicProfileRow = {
  id: string;
  userId: string;
  bio: string | null;
  socialLinks: Record<string, string>;
  visibility: Record<string, boolean>;
  isPublic: boolean;
  createdAt: Date;
  updatedAt: Date;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  authSubject: string;
  memberSince: Date;
};

const socialLinksSchema = z.object({
  website: z.string().url().max(500).optional().or(z.literal('')),
  github: z.string().url().max(500).optional().or(z.literal('')),
  linkedin: z.string().url().max(500).optional().or(z.literal('')),
  x: z.string().url().max(500).optional().or(z.literal('')),
  instagram: z.string().url().max(500).optional().or(z.literal('')),
  youtube: z.string().url().max(500).optional().or(z.literal(''))
}).strict();

const updateSchema = z.object({
  bio: z.string().trim().max(280).nullable().optional(),
  socialLinks: socialLinksSchema.optional(),
  visibility: z.object({
    membershipDuration: z.boolean().optional(),
    toolUsage: z.boolean().optional(),
    longestProject: z.boolean().optional(),
    organisations: z.boolean().optional(),
    schools: z.boolean().optional()
  }).strict().optional(),
  isPublic: z.boolean().optional()
}).strict();

export const publicProfilesRouter = Router();

async function getOrCreateProfile(userId: string): Promise<PublicProfileRow> {
  await prisma.$executeRaw`INSERT INTO "max_backend"."public_profiles" ("user_id") VALUES (${userId}::uuid) ON CONFLICT ("user_id") DO NOTHING`;
  const rows = await prisma.$queryRaw<PublicProfileRow[]>`
    SELECT p."id", p."user_id" AS "userId", p."bio",
      p."social_links" AS "socialLinks", p."visibility", p."is_public" AS "isPublic",
      p."created_at" AS "createdAt", p."updated_at" AS "updatedAt",
      u."username", u."display_name" AS "displayName", u."avatar_url" AS "avatarUrl",
      u."auth_subject" AS "authSubject", u."created_at" AS "memberSince"
    FROM "max_backend"."public_profiles" p
    INNER JOIN "max_backend"."ecosystem_users" u ON u."id" = p."user_id"
    WHERE p."user_id" = ${userId}::uuid
    LIMIT 1
  `;
  const profile = rows[0];
  if (!profile) {
    throw new Error('Unable to load the public profile for the authenticated ecosystem user.');
  }
  return profile;
}

function ownerProfileView(profile: PublicProfileRow) {
  return {
    bio: profile.bio,
    socialLinks: profile.socialLinks,
    visibility: profile.visibility,
    isPublic: profile.isPublic,
    username: profile.username,
    displayName: profile.displayName,
    avatarUrl: profile.avatarUrl,
    memberSince: profile.memberSince
  };
}

type OrganisationAffiliation = {
  id: string;
  name: string;
  type: string;
  logoUrl: string | null;
  role: string;
  joinedAt: string;
};

async function getAffiliations(authSubject: string) {
  const organisationsPromise = (async () => {
    if (!env.MAX_AUTH_SERVICE_TOKEN) return { items: [] as OrganisationAffiliation[], available: false };
    try {
      const response = await fetch(
        `${env.MAX_AUTH_INTERNAL_URL.replace(/\/$/, '')}/users/${encodeURIComponent(authSubject)}/organisations`,
        {
          headers: {
            Accept: 'application/json',
            'X-MAX-Auth-Service-Token': env.MAX_AUTH_SERVICE_TOKEN,
            'X-MAX-User-Id': authSubject
          },
          cache: 'no-store',
          signal: AbortSignal.timeout(8000)
        }
      );
      if (!response.ok) return { items: [] as OrganisationAffiliation[], available: false };
      const payload = await response.json() as { data?: { organisations?: unknown } };
      const values = Array.isArray(payload.data?.organisations) ? payload.data.organisations : [];
      const items = values.flatMap((value): OrganisationAffiliation[] => {
        if (!value || typeof value !== 'object') return [];
        const item = value as Record<string, unknown>;
        if (typeof item.id !== 'string' || typeof item.name !== 'string' ||
            typeof item.type !== 'string' || typeof item.role !== 'string' ||
            typeof item.joinedAt !== 'string') return [];
        return [{
          id: item.id,
          name: item.name,
          type: item.type,
          logoUrl: typeof item.logoUrl === 'string' && item.logoUrl.startsWith('https://') ? item.logoUrl : null,
          role: item.role,
          joinedAt: item.joinedAt
        }];
      });
      return { items, available: true };
    } catch {
      return { items: [] as OrganisationAffiliation[], available: false };
    }
  })();

  const schoolsPromise = prisma.schoolMembership.findMany({
    where: { authSubject, status: 'ACTIVE', school: { status: 'ACTIVE' } },
    orderBy: { createdAt: 'asc' },
    select: {
      role: true,
      createdAt: true,
      school: { select: { name: true, slug: true } }
    }
  });

  const [organisations, schoolMemberships] = await Promise.all([organisationsPromise, schoolsPromise]);
  return {
    organisations: organisations.items,
    schools: schoolMemberships.map(membership => ({
      id: membership.school.slug,
      name: membership.school.name,
      role: membership.role,
      joinedAt: membership.createdAt
    })),
    affiliationsAvailable: organisations.available
  };
}

publicProfilesRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const profile = await getOrCreateProfile(user.id);
    const affiliations = await getAffiliations(user.authSubject);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ data: { ...ownerProfileView(profile), ...affiliations } });
  } catch (error) { next(error); }
});

publicProfilesRouter.put('/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = updateSchema.parse(req.body);
    const user = await resolveEcosystemUser(req.auth!);
    const current = await getOrCreateProfile(user.id);
    const bio = input.bio === undefined ? current.bio : input.bio;
    const socialLinks = input.socialLinks === undefined ? current.socialLinks : Object.fromEntries(
      Object.entries(input.socialLinks).filter(([, value]) => Boolean(value))
    );
    const visibility = { ...current.visibility, ...input.visibility };
    const isPublic = input.isPublic === undefined ? current.isPublic : input.isPublic;
    if (isPublic && !current.username) {
      return res.status(400).json({ error: { code: 'PUBLIC_PROFILE_USERNAME_REQUIRED', message: 'Set a MAX username before publishing your profile.' } });
    }

    await prisma.$executeRaw`
      UPDATE "max_backend"."public_profiles"
      SET "bio" = ${bio},
          "social_links" = ${JSON.stringify(socialLinks)}::jsonb,
          "visibility" = ${JSON.stringify(visibility)}::jsonb,
          "is_public" = ${isPublic},
          "updated_at" = CURRENT_TIMESTAMP
      WHERE "user_id" = ${user.id}::uuid
    `;
    const updated = await getOrCreateProfile(user.id);
    const affiliations = await getAffiliations(user.authSubject);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ data: { ...ownerProfileView(updated), ...affiliations } });
  } catch (error) { next(error); }
});

publicProfilesRouter.get('/:username', async (req, res, next) => {
  try {
    const username = z.string().trim().min(1).max(32).regex(/^[a-zA-Z0-9_.-]+$/).parse(req.params.username);
    const rows = await prisma.$queryRaw<PublicProfileRow[]>`
      SELECT p."id", p."user_id" AS "userId", p."bio",
        p."social_links" AS "socialLinks", p."visibility", p."is_public" AS "isPublic",
        p."created_at" AS "createdAt", p."updated_at" AS "updatedAt",
        u."username", u."display_name" AS "displayName", u."avatar_url" AS "avatarUrl",
        u."auth_subject" AS "authSubject", u."created_at" AS "memberSince"
      FROM "max_backend"."public_profiles" p
      INNER JOIN "max_backend"."ecosystem_users" u ON u."id" = p."user_id"
      WHERE LOWER(u."username") = LOWER(${username}) AND p."is_public" = TRUE
        AND u."username" IS NOT NULL
      LIMIT 1
    `;
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (!rows[0]) return res.status(404).json({ error: { code: 'PUBLIC_PROFILE_NOT_FOUND', message: 'This public profile is unavailable.' } });
    const profile = rows[0];
    const showOrganisations = profile.visibility?.organisations === true;
    const showSchools = profile.visibility?.schools === true;
    const affiliations = showOrganisations || showSchools ? await getAffiliations(profile.authSubject) : null;
    res.json({ data: {
      username: profile.username,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      memberSince: profile.visibility?.membershipDuration === false ? null : profile.memberSince,
      bio: profile.bio,
      socialLinks: profile.socialLinks,
      visibility: profile.visibility,
      organisations: showOrganisations ? affiliations?.organisations ?? [] : [],
      schools: showSchools ? affiliations?.schools ?? [] : [],
      affiliationsAvailable: affiliations?.affiliationsAvailable ?? true
    }});
  } catch (error) { next(error); }
});
