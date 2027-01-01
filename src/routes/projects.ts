import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { reserveMaxCodeUsage, releaseMaxCodeUsage } from '../services/max-code-usage.service.js';
import { resolveMaxCodeSettings } from '../services/max-code-preferences.service.js';

const router = Router();
router.use(requireAuth);

const RETENTION_HOURS = 24;
const MAX_FILES = 100;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_PROJECT_BYTES = 5 * 1024 * 1024;
const projectIdSchema = z.string().uuid();
const fileIdSchema = z.string().uuid();

function expiryFromNow() {
  return new Date(Date.now() + RETENTION_HOURS * 60 * 60 * 1000);
}

export function normalizeProjectPath(value: string) {
  const path = value.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!path || path.length > 240 || path.startsWith('/') || /^[a-z]:/i.test(path)) {
    throw new ApiError(400, 'PROJECT_FILE_PATH_INVALID', 'Use a valid relative file path.');
  }
  const parts = path.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part.length > 100 || /[\u0000-\u001f<>:"|?*]/.test(part))) {
    throw new ApiError(400, 'PROJECT_FILE_PATH_INVALID', 'The file path contains an unsupported folder or filename.');
  }
  return parts.join('/');
}

export function mimeTypeForPath(path: string) {
  const extension = path.split('.').pop()?.toLowerCase();
  const types: Record<string, string> = {
    html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript',
    mjs: 'text/javascript', json: 'application/json', svg: 'image/svg+xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
    txt: 'text/plain', md: 'text/markdown', xml: 'application/xml'
  };
  return types[extension || ''] || 'text/plain';
}

async function getUser(req: AuthenticatedRequest) {
  return resolveEcosystemUser(req.auth!);
}

async function expireOldProjects(userId: string) {
  await prisma.projectWorkspace.deleteMany({
    where: { userId, expiresAt: { lte: new Date() } }
  });
}

async function getWorkspaceForUser(id: string, userId: string) {
  const workspace = await prisma.projectWorkspace.findFirst({
    where: { id, userId, expiresAt: { gt: new Date() } },
    include: { _count: { select: { files: true } } }
  });
  if (!workspace) throw new ApiError(404, 'PROJECT_WORKSPACE_NOT_FOUND', 'This project workspace is unavailable or has expired.');
  return workspace;
}

async function touchWorkspace(id: string) {
  const now = new Date();
  const hasBuildHistory = await prisma.projectBuildJob.count({ where: { workspaceId: id } });
  const retentionMs = hasBuildHistory ? 30 * 24 * 60 * 60 * 1000 : RETENTION_HOURS * 60 * 60 * 1000;
  return prisma.projectWorkspace.update({
    where: { id },
    data: { lastActivityAt: now, expiresAt: new Date(now.getTime() + retentionMs) }
  });
}

router.get('/', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    await expireOldProjects(user.id);
    const projects = await prisma.projectWorkspace.findMany({
      where: { userId: user.id },
      orderBy: { lastActivityAt: 'desc' },
      include: { _count: { select: { files: true } } }
    });
    res.json({ data: projects.map(({ _count, ...project }) => ({ ...project, fileCount: _count.files })) });
  } catch (error) { next(error); }
});

router.post('/', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({
      name: z.string().trim().min(1).max(100),
      conversationId: z.string().uuid().optional()
    }).parse(req.body);
    const user = await getUser(req);
    await expireOldProjects(user.id);
    if (input.conversationId) {
      const conversation = await prisma.conversation.findFirst({ where: { id: input.conversationId, userId: user.id }, select: { id: true } });
      if (!conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'The selected conversation was not found.');
    }
    const count = await prisma.projectWorkspace.count({ where: { userId: user.id } });
    if (count >= 20) throw new ApiError(429, 'PROJECT_WORKSPACE_LIMIT', 'You have reached the limit of 20 active project workspaces. Delete an older project before creating another.');
    const workspace = await prisma.projectWorkspace.create({
      data: { userId: user.id, conversationId: input.conversationId, name: input.name, expiresAt: expiryFromNow() },
      include: { files: { select: { id: true, path: true, mimeType: true, sizeBytes: true, updatedAt: true } } }
    });
    res.status(201).json({ data: workspace, retentionHours: RETENTION_HOURS });
  } catch (error) { next(error); }
});

router.get('/:projectId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    const workspace = await getWorkspaceForUser(projectId, user.id);
    await touchWorkspace(projectId);
    const files = await prisma.projectFile.findMany({
      where: { workspaceId: projectId },
      orderBy: { path: 'asc' },
      select: { id: true, path: true, mimeType: true, sizeBytes: true, createdAt: true, updatedAt: true }
    });
    res.json({ data: { ...workspace, files }, retentionHours: RETENTION_HOURS });
  } catch (error) { next(error); }
});

router.put('/:projectId/files', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({
      path: z.string().min(1).max(240),
      content: z.string().max(MAX_FILE_BYTES),
      mimeType: z.string().trim().max(100).optional()
    }).parse(req.body);
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    await getWorkspaceForUser(projectId, user.id);
    const path = normalizeProjectPath(input.path);
    const sizeBytes = Buffer.byteLength(input.content, 'utf8');
    if (sizeBytes > MAX_FILE_BYTES) throw new ApiError(413, 'PROJECT_FILE_TOO_LARGE', 'Each project file must be 512 KB or smaller.');
    const existing = await prisma.projectFile.findUnique({ where: { workspaceId_path: { workspaceId: projectId, path } }, select: { id: true } });
    const fileCount = await prisma.projectFile.count({ where: { workspaceId: projectId } });
    if (!existing && fileCount >= MAX_FILES) throw new ApiError(413, 'PROJECT_FILE_LIMIT', 'A project can contain up to 100 files.');
    const current = await prisma.projectFile.aggregate({ where: { workspaceId: projectId }, _sum: { sizeBytes: true } });
    const previousSize = existing
      ? (await prisma.projectFile.findUnique({ where: { id: existing.id }, select: { sizeBytes: true } }))?.sizeBytes || 0
      : 0;
    if ((current._sum.sizeBytes || 0) - previousSize + sizeBytes > MAX_PROJECT_BYTES) {
      throw new ApiError(413, 'PROJECT_SIZE_LIMIT', 'A project can contain up to 5 MB of source files.');
    }
    const file = await prisma.projectFile.upsert({
      where: { workspaceId_path: { workspaceId: projectId, path } },
      create: { workspaceId: projectId, path, content: input.content, mimeType: input.mimeType || mimeTypeForPath(path), sizeBytes },
      update: { content: input.content, mimeType: input.mimeType || mimeTypeForPath(path), sizeBytes }
    });
    await touchWorkspace(projectId);
    res.json({ data: { id: file.id, path: file.path, mimeType: file.mimeType, sizeBytes: file.sizeBytes, updatedAt: file.updatedAt } });
  } catch (error) { next(error); }
});


router.get('/:projectId/export', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    const workspace = await getWorkspaceForUser(projectId, user.id);
    const files = await prisma.projectFile.findMany({
      where: { workspaceId: projectId },
      orderBy: { path: 'asc' },
      select: { path: true, content: true, mimeType: true, sizeBytes: true }
    });
    if (!files.length) throw new ApiError(404, 'PROJECT_EMPTY', 'There are no project files to export yet.');
    await touchWorkspace(projectId);
    res.json({ data: { id: workspace.id, name: workspace.name, files } });
  } catch (error) { next(error); }
});

router.get('/:projectId/files/:fileId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    const fileId = fileIdSchema.parse(req.params.fileId);
    await getWorkspaceForUser(projectId, user.id);
    const file = await prisma.projectFile.findFirst({
      where: { id: fileId, workspaceId: projectId },
      select: { id: true, path: true, content: true, mimeType: true, sizeBytes: true, updatedAt: true }
    });
    if (!file) throw new ApiError(404, 'PROJECT_FILE_NOT_FOUND', 'Project file not found.');
    await touchWorkspace(projectId);
    res.json({ data: file });
  } catch (error) { next(error); }
});

router.delete('/:projectId/files/:fileId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    const fileId = fileIdSchema.parse(req.params.fileId);
    await getWorkspaceForUser(projectId, user.id);
    const result = await prisma.projectFile.deleteMany({ where: { id: fileId, workspaceId: projectId } });
    if (!result.count) throw new ApiError(404, 'PROJECT_FILE_NOT_FOUND', 'Project file not found.');
    await touchWorkspace(projectId);
    res.status(204).send();
  } catch (error) { next(error); }
});


router.post('/:projectId/generate', async (req: AuthenticatedRequest, res, next) => {
  let maxCodeReservation: Awaited<ReturnType<typeof reserveMaxCodeUsage>> | null = null;
  try {
    const input = z.object({
      prompt: z.string().trim().min(1).max(8000),
      codingMode: z.boolean().optional().default(false)
    }).parse(req.body);
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    const workspace = await getWorkspaceForUser(projectId, user.id);

    const activeProjectJobs = await prisma.projectGenerationJob.count({
      where: { workspaceId: projectId, userId: user.id, status: { in: ['QUEUED', 'RUNNING'] } }
    });
    if (activeProjectJobs > 0) {
      throw new ApiError(409, 'PROJECT_GENERATION_ALREADY_RUNNING', 'A task is already running in this project. You can continue chatting in another conversation while it finishes.');
    }
    const activeJobs = await prisma.projectGenerationJob.count({
      where: { userId: user.id, status: { in: ['QUEUED', 'RUNNING'] } }
    });
    if (activeJobs >= 3) {
      throw new ApiError(429, 'PROJECT_GENERATION_QUEUE_LIMIT', 'You already have three project-generation tasks queued or running. Wait for one to finish before starting another.');
    }

    const existingFiles = await prisma.projectFile.findMany({
      where: { workspaceId: projectId },
      orderBy: { path: 'asc' },
      select: { path: true, content: true, sizeBytes: true }
    });
    const existingContextLength = existingFiles.reduce((sum, file) => sum + file.content.length + file.path.length + 40, 0);
    if (existingContextLength > 100000) {
      throw new ApiError(413, 'PROJECT_CONTEXT_TOO_LARGE', 'This project is too large to send as context in one generation request. Ask MAX to work on a smaller set of files.');
    }

    const maxCodeSettings = input.codingMode ? await resolveMaxCodeSettings(user.id, workspace.conversationId || undefined, projectId) : undefined;
    if (input.codingMode && maxCodeSettings && !maxCodeSettings.allowFileModifications) {
      throw new ApiError(403, 'MAX_CODE_FILE_MODIFICATIONS_DISABLED', 'File modifications are disabled in MAX Code Control Center. Enable them before asking MAX to change this project.');
    }
    if (input.codingMode) {
      maxCodeReservation = await reserveMaxCodeUsage(user.authSubject);
      if (workspace.conversationId) {
        await prisma.maxCodePreference.upsert({
          where: { userId_scopeKey: { userId: user.id, scopeKey: 'conversation:' + workspace.conversationId } },
          create: { userId: user.id, scopeKey: 'conversation:' + workspace.conversationId, settings: {}, codeModeEnabled: true },
          update: { codeModeEnabled: true }
        });
      }
    }
    await touchWorkspace(projectId);
    const job = await prisma.projectGenerationJob.create({
      data: {
        workspaceId: projectId,
        userId: user.id,
        authSubject: user.authSubject,
        prompt: input.prompt,
        codingMode: input.codingMode,
        thinkingLevel: maxCodeSettings?.thinkingLevel || 'medium',
        ...(maxCodeSettings ? { executionSettings: maxCodeSettings } : {}),
        sourceSnapshot: existingFiles,
        usageIdempotencyKey: maxCodeReservation?.idempotencyKey || 'standard:' + crypto.randomUUID(),
        stage: 'Queued for background generation'
      },
      select: { id: true, workspaceId: true, status: true, codingMode: true, thinkingLevel: true, progress: true, stage: true, createdAt: true }
    });
    res.status(202).json({ data: job, message: 'Your project task is running in the background.' });
  } catch (error) {
    if (maxCodeReservation) await releaseMaxCodeUsage(maxCodeReservation);
    next(error);
  }
});

router.get('/:projectId/generation-jobs', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    await getWorkspaceForUser(projectId, user.id);
    const jobs = await prisma.projectGenerationJob.findMany({
      where: { workspaceId: projectId, userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, status: true, codingMode: true, progress: true, stage: true, summary: true, qualityScore: true, qualityReport: true, errorCode: true, errorMessage: true, createdAt: true, startedAt: true, completedAt: true }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: jobs });
  } catch (error) { next(error); }
});

router.get('/:projectId/generation-jobs/:jobId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    const jobId = projectIdSchema.parse(req.params.jobId);
    await getWorkspaceForUser(projectId, user.id);
    const job = await prisma.projectGenerationJob.findFirst({
      where: { id: jobId, workspaceId: projectId, userId: user.id },
      select: { id: true, status: true, codingMode: true, progress: true, stage: true, summary: true, qualityScore: true, qualityReport: true, errorCode: true, errorMessage: true, createdAt: true, startedAt: true, completedAt: true }
    });
    if (!job) throw new ApiError(404, 'PROJECT_GENERATION_JOB_NOT_FOUND', 'This project task could not be found.');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: job });
  } catch (error) { next(error); }
});

router.delete('/:projectId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await getUser(req);
    const projectId = projectIdSchema.parse(req.params.projectId);
    await getWorkspaceForUser(projectId, user.id);
    await prisma.projectWorkspace.delete({ where: { id: projectId } });
    res.status(204).send();
  } catch (error) { next(error); }
});

export const projectsRouter = router;
