import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';

export const maxCodeRouter = Router();
maxCodeRouter.use(requireAuth);

const defaults = {
  thinkingLevel: 'medium' as const,
  autonomyMode: 'balanced' as const,
  deepAnalysis: true,
  dependencyAnalysis: true,
  testBeforeCompletion: true,
  selfCorrection: true,
  securityReview: true,
  documentationUpdates: false,
  allowTerminalCommands: false,
  allowFileModifications: true,
  allowPackageInstallation: false,
  allowNetworkAccess: false,
  requireApprovalForDestructiveActions: true,
  planBeforeEdit: true
};

const settingsSchema = z.object({
  thinkingLevel: z.enum(['low', 'medium', 'high']).default(defaults.thinkingLevel),
  autonomyMode: z.enum(['supervised', 'balanced', 'autonomous']).default(defaults.autonomyMode),
  deepAnalysis: z.boolean().default(defaults.deepAnalysis),
  dependencyAnalysis: z.boolean().default(defaults.dependencyAnalysis),
  testBeforeCompletion: z.boolean().default(defaults.testBeforeCompletion),
  selfCorrection: z.boolean().default(defaults.selfCorrection),
  securityReview: z.boolean().default(defaults.securityReview),
  documentationUpdates: z.boolean().default(defaults.documentationUpdates),
  allowTerminalCommands: z.boolean().default(defaults.allowTerminalCommands),
  allowFileModifications: z.boolean().default(defaults.allowFileModifications),
  allowPackageInstallation: z.boolean().default(defaults.allowPackageInstallation),
  allowNetworkAccess: z.boolean().default(defaults.allowNetworkAccess),
  requireApprovalForDestructiveActions: z.literal(true).default(true),
  planBeforeEdit: z.boolean().default(defaults.planBeforeEdit)
});

function scopeKey(conversationId?: string, projectId?: string) {
  if (projectId) return 'project:' + projectId;
  if (conversationId) return 'conversation:' + conversationId;
  return 'default';
}

async function resolveScope(userId: string, conversationId?: string, projectId?: string) {
  if (projectId) {
    const project = await prisma.projectWorkspace.findFirst({ where: { id: projectId, userId }, select: { id: true } });
    if (!project) throw new ApiError(404, 'PROJECT_WORKSPACE_NOT_FOUND', 'This project workspace is unavailable.');
  }
  if (conversationId) {
    const conversation = await prisma.conversation.findFirst({ where: { id: conversationId, userId }, select: { id: true } });
    if (!conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'This conversation is unavailable.');
  }
  return scopeKey(conversationId, projectId);
}

maxCodeRouter.get('/preferences', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const query = z.object({ conversationId: z.string().uuid().optional(), projectId: z.string().uuid().optional() }).parse(req.query);
    const key = await resolveScope(user.id, query.conversationId, query.projectId);
    const saved = await prisma.maxCodePreference.findUnique({ where: { userId_scopeKey: { userId: user.id, scopeKey: key } } });
    const settings = settingsSchema.parse({ ...defaults, ...(saved?.settings && typeof saved.settings === 'object' ? saved.settings as Record<string, unknown> : {}) });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { scopeKey: key, settings } });
  } catch (error) { next(error); }
});

maxCodeRouter.get('/mode', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const query = z.object({ conversationId: z.string().uuid() }).parse(req.query);
    const conversation = await prisma.conversation.findFirst({ where: { id: query.conversationId, userId: user.id }, select: { id: true } });
    if (!conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'This conversation is unavailable.');
    const saved = await prisma.maxCodePreference.findUnique({
      where: { userId_scopeKey: { userId: user.id, scopeKey: 'conversation:' + conversation.id } },
      select: { settings: true }
    });
    const settings = saved?.settings && typeof saved.settings === 'object' && !Array.isArray(saved.settings)
      ? saved.settings as Record<string, unknown>
      : {};
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { configured: typeof settings.codeModeEnabled === 'boolean', enabled: settings.codeModeEnabled === true } });
  } catch (error) { next(error); }
});

maxCodeRouter.put('/mode', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const input = z.object({ conversationId: z.string().uuid(), enabled: z.boolean() }).parse(req.body);
    const conversation = await prisma.conversation.findFirst({ where: { id: input.conversationId, userId: user.id }, select: { id: true } });
    if (!conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'This conversation is unavailable.');
    const scopeKey = 'conversation:' + conversation.id;
    const existing = await prisma.maxCodePreference.findUnique({
      where: { userId_scopeKey: { userId: user.id, scopeKey } },
      select: { settings: true }
    });
    const current = existing?.settings && typeof existing.settings === 'object' && !Array.isArray(existing.settings)
      ? existing.settings as Record<string, unknown>
      : {};
    await prisma.maxCodePreference.upsert({
      where: { userId_scopeKey: { userId: user.id, scopeKey } },
      create: { userId: user.id, scopeKey, settings: { codeModeEnabled: input.enabled } },
      update: { settings: { ...current, codeModeEnabled: input.enabled } }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { configured: true, enabled: input.enabled } });
  } catch (error) { next(error); }
});

maxCodeRouter.get('/activity', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const query = z.object({
      conversationId: z.string().uuid(),
      limit: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(req.query);
    const conversation = await prisma.conversation.findFirst({
      where: { id: query.conversationId, userId: user.id },
      select: { id: true }
    });
    if (!conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'This conversation is unavailable.');
    const activities = await prisma.maxCodeActivity.findMany({
      where: { userId: user.id, conversationId: conversation.id },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      select: { id: true, kind: true, label: true, toolName: true, query: true, url: true, createdAt: true }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: activities });
  } catch (error) { next(error); }
});

maxCodeRouter.put('/preferences', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const input = z.object({
      conversationId: z.string().uuid().optional(),
      projectId: z.string().uuid().optional(),
      settings: settingsSchema
    }).parse(req.body);
    const key = await resolveScope(user.id, input.conversationId, input.projectId);
    const saved = await prisma.maxCodePreference.upsert({
      where: { userId_scopeKey: { userId: user.id, scopeKey: key } },
      create: { userId: user.id, scopeKey: key, settings: input.settings },
      update: { settings: input.settings }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { scopeKey: key, settings: settingsSchema.parse(saved.settings) } });
  } catch (error) { next(error); }
});
