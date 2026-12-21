import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';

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
    longestProject: z.boolean().optional()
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
      u."username", u."display_name" AS "displayName", u."avatar_url" AS "avatarUrl"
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

publicProfilesRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const profile = await getOrCreateProfile(user.id);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ data: profile });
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
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ data: await getOrCreateProfile(user.id) });
  } catch (error) { next(error); }
});

publicProfilesRouter.get('/:username', async (req, res, next) => {
  try {
    const username = z.string().trim().min(1).max(32).regex(/^[a-zA-Z0-9_.-]+$/).parse(req.params.username);
    const rows = await prisma.$queryRaw<PublicProfileRow[]>`
      SELECT p."id", p."user_id" AS "userId", p."bio",
        p."social_links" AS "socialLinks", p."visibility", p."is_public" AS "isPublic",
        p."created_at" AS "createdAt", p."updated_at" AS "updatedAt",
        u."username", u."display_name" AS "displayName", u."avatar_url" AS "avatarUrl"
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
    res.json({ data: {
      username: profile.username,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      bio: profile.bio,
      socialLinks: profile.socialLinks,
      visibility: profile.visibility,
      createdAt: profile.createdAt
    }});
  } catch (error) { next(error); }
});
