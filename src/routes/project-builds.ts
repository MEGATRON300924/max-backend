import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { requireIntegrationEntitlement } from '../middleware/integrationEntitlements.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { reserveMaxCodeUsage, releaseMaxCodeUsage } from '../services/max-code-usage.service.js';
import { createCloudStorageProvider } from '../services/cloud-storage.provider.js';
import { env } from '../config/env.js';

const userRouter = Router();
userRouter.use(requireAuth, requireIntegrationEntitlement('build_services', 'EXECUTE'));
const workerRouter = Router();

const uuid = z.string().uuid();
const workerIdSchema = z.string().trim().min(3).max(120).regex(/^[A-Za-z0-9._-]+$/);
const leaseTokenSchema = z.string().min(64).max(128).regex(/^[a-f0-9]+$/i);
const MAX_LOG_ENTRIES = 300;
const ARTIFACT_RETENTION_DAYS = 30;
const artifactMime = {
  APK: 'application/vnd.android.package-archive',
  AAB: 'application/octet-stream'
} as const;

function safeArtifactName(value: string, format: 'APK' | 'AAB') {
  const clean = value.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 180);
  return clean.toLowerCase().endsWith('.' + format.toLowerCase())
    ? clean
    : (clean || 'max-android-build') + '.' + format.toLowerCase();
}

function workerAuthorized(req: express.Request) {
  const expected = env.MAX_CODE_BUILD_WORKER_TOKEN || '';
  const supplied = req.header('x-max-build-worker-token') || '';
  if (!expected || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

workerRouter.use((req, res, next) => {
  if (!workerAuthorized(req)) {
    res.status(401).json({ success: false, error: { code: 'BUILD_WORKER_UNAUTHORIZED', message: 'Build worker authentication failed.' } });
    return;
  }
  next();
});

async function getOwnedBuild(jobId: string, userId: string) {
  const job = await prisma.projectBuildJob.findFirst({ where: { id: jobId, userId } });
  if (!job) throw new ApiError(404, 'BUILD_JOB_NOT_FOUND', 'This build job was not found.');
  return job;
}

userRouter.post('/:projectId', async (req: AuthenticatedRequest, res, next) => {
  let reservation: Awaited<ReturnType<typeof reserveMaxCodeUsage>> | undefined;
  try {
    const input = z.object({ format: z.enum(['APK', 'AAB']) }).parse(req.body);
    const projectId = uuid.parse(req.params.projectId);
    const user = await resolveEcosystemUser(req.auth!);
    const workspace = await prisma.projectWorkspace.findFirst({
      where: { id: projectId, userId: user.id, expiresAt: { gt: new Date() } },
      select: { id: true, name: true }
    });
    if (!workspace) throw new ApiError(404, 'PROJECT_WORKSPACE_NOT_FOUND', 'This project workspace is unavailable or has expired.');
    const files = await prisma.projectFile.findMany({
      where: { workspaceId: projectId },
      orderBy: { path: 'asc' },
      select: { path: true, content: true, mimeType: true, sizeBytes: true }
    });
    if (!files.length) throw new ApiError(400, 'PROJECT_EMPTY', 'Add project files before starting an Android build.');
    const sourceBytes = files.reduce((total, file) => total + file.sizeBytes, 0);
    if (sourceBytes > env.MAX_CODE_BUILD_MAX_SOURCE_BYTES) {
      throw new ApiError(413, 'BUILD_SOURCE_TOO_LARGE', 'This project exceeds the Android build source-size limit.');
    }
    const hasFlutter = files.some(file => file.path === 'pubspec.yaml');
    const hasGradle = files.some(file => /(^|\/)(settings\.gradle(?:\.kts)?|build\.gradle(?:\.kts)?)$/i.test(file.path));
    const hasAndroidApp = files.some(file => /(^|\/)app\/build\.gradle(?:\.kts)?$/i.test(file.path) || /^android\/app\/build\.gradle(?:\.kts)?$/i.test(file.path));
    if (!hasFlutter && !(hasGradle && hasAndroidApp)) {
      throw new ApiError(422, 'ANDROID_PROJECT_NOT_DETECTED', 'This workspace does not contain a Flutter or native Android Gradle project yet. Ask MAX to create an Android app project first.');
    }
    const active = await prisma.projectBuildJob.count({
      where: { userId: user.id, status: { in: ['QUEUED', 'CLAIMED', 'RUNNING', 'CANCEL_REQUESTED'] } }
    });
    if (active >= env.MAX_CODE_BUILD_MAX_ACTIVE_PER_USER) {
      throw new ApiError(429, 'BUILD_QUEUE_LIMIT', 'You already have an Android build queued or running. Wait for it to finish before starting another.');
    }

    await prisma.projectWorkspace.update({
      where: { id: projectId },
      data: { lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) }
    });
    reservation = await reserveMaxCodeUsage(req.auth?.subject);
    const job = await prisma.projectBuildJob.create({
      data: {
        workspaceId: workspace.id,
        userId: user.id,
        authSubject: req.auth!.subject,
        format: input.format,
        sourceSnapshot: files.map(file => ({ path: file.path, content: file.content })),
        logs: [{ at: new Date().toISOString(), level: 'info', message: 'Build added to the MAX Code queue.' }],
        usageIdempotencyKey: reservation.idempotencyKey
      },
      select: { id: true, status: true, format: true, progress: true, stage: true, createdAt: true }
    });
    res.status(202).json({ data: job, message: 'Your Android build has been queued.' });
  } catch (error) {
    if (reservation) await releaseMaxCodeUsage(reservation);
    next(error);
  }
});

userRouter.get('/:projectId/history', async (req: AuthenticatedRequest, res, next) => {
  try {
    const projectId = uuid.parse(req.params.projectId);
    const user = await resolveEcosystemUser(req.auth!);
    const workspace = await prisma.projectWorkspace.findFirst({ where: { id: projectId, userId: user.id }, select: { id: true } });
    if (!workspace) throw new ApiError(404, 'PROJECT_WORKSPACE_NOT_FOUND', 'This project workspace was not found.');
    const jobs = await prisma.projectBuildJob.findMany({
      where: { workspaceId: projectId, userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, status: true, format: true, progress: true, stage: true, artifactName: true,
        artifactSizeBytes: true, errorCode: true, errorMessage: true, createdAt: true, startedAt: true, completedAt: true
      }
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: jobs.map(job => ({ ...job, artifactSizeBytes: job.artifactSizeBytes ? Number(job.artifactSizeBytes) : null })) });
  } catch (error) { next(error); }
});

userRouter.post('/jobs/:jobId/cancel', async (req: AuthenticatedRequest, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const user = await resolveEcosystemUser(req.auth!);
    const job = await getOwnedBuild(jobId, user.id);
    if (job.status === 'QUEUED') {
      const cancelled = await prisma.projectBuildJob.updateMany({
        where: { id: job.id, userId: user.id, status: 'QUEUED' },
        data: { status: 'CANCELLED', stage: 'Cancelled before execution', completedAt: new Date(), leaseToken: null, leaseExpiresAt: null }
      });
      if (cancelled.count === 1) {
        await releaseMaxCodeUsage({ authSubject: job.authSubject, idempotencyKey: job.usageIdempotencyKey });
        res.json({ data: { id: job.id, status: 'CANCELLED' } });
        return;
      }
    }
    const requested = await prisma.projectBuildJob.updateMany({
      where: { id: job.id, userId: user.id, status: { in: ['CLAIMED', 'RUNNING'] } },
      data: { status: 'CANCEL_REQUESTED', stage: 'Cancellation requested' }
    });
    if (requested.count === 1 || job.status === 'CANCEL_REQUESTED') {
      res.status(202).json({ data: { id: job.id, status: 'CANCEL_REQUESTED' }, message: 'Cancellation requested. The worker will stop the build and clean up its workspace.' });
      return;
    }
    const latest = await getOwnedBuild(job.id, user.id);
    res.json({ data: { id: latest.id, status: latest.status }, message: 'The build is already in a terminal state.' });
  } catch (error) { next(error); }
});

userRouter.get('/jobs/:jobId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const user = await resolveEcosystemUser(req.auth!);
    const job = await getOwnedBuild(jobId, user.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: {
      id: job.id, status: job.status, format: job.format, progress: job.progress, stage: job.stage,
      logs: job.logs, artifactName: job.artifactName,
      artifactSizeBytes: job.artifactSizeBytes ? Number(job.artifactSizeBytes) : null,
      errorCode: job.errorCode, errorMessage: job.errorMessage,
      createdAt: job.createdAt, startedAt: job.startedAt, completedAt: job.completedAt
    } });
  } catch (error) { next(error); }
});

userRouter.get('/jobs/:jobId/download', async (req: AuthenticatedRequest, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const user = await resolveEcosystemUser(req.auth!);
    const job = await getOwnedBuild(jobId, user.id);
    if (job.status !== 'SUCCEEDED' || !job.artifactCloudFileId) {
      throw new ApiError(404, 'BUILD_ARTIFACT_NOT_READY', 'The build artifact is not available yet.');
    }
    const file = await prisma.cloudFile.findFirst({ where: { id: job.artifactCloudFileId, userId: user.id } });
    if (!file) throw new ApiError(404, 'BUILD_ARTIFACT_NOT_FOUND', 'The build artifact is no longer available.');
    const provider = createCloudStorageProvider(file.storageProvider === 'legacy' ? env.MAX_CLOUD_LEGACY_PROVIDER : file.storageProvider);
    const bytes = await provider.download(file.storageKey, job.authSubject);
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    if (hash !== file.sha256 || hash !== job.artifactSha256) throw new ApiError(502, 'BUILD_ARTIFACT_INTEGRITY_ERROR', 'The build artifact failed its integrity check.');
    res.setHeader('Content-Type', job.artifactMimeType || file.mimeType);
    res.setHeader('Content-Length', String(bytes.length));
    res.setHeader('Content-Disposition', 'attachment; filename="' + safeArtifactName(job.artifactName || file.originalName, job.format) + '"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(bytes);
  } catch (error) { next(error); }
});

// Worker API: the VPS polls for one job at a time. The worker token is separate from user auth.
workerRouter.post('/claim', async (req, res, next) => {
  try {
    const input = z.object({ workerId: workerIdSchema }).parse(req.body);
    const now = new Date();
    const timedOutBefore = new Date(now.getTime() - env.MAX_CODE_BUILD_TIMEOUT_SECONDS * 1000);
    await prisma.projectBuildJob.updateMany({ where: { status: 'RUNNING', startedAt: { lt: timedOutBefore } }, data: { status: 'TIMED_OUT', stage: 'Build timed out', errorCode: 'BUILD_TIMEOUT', errorMessage: 'The build exceeded the maximum execution time.', completedAt: now } });
    await prisma.projectBuildJob.updateMany({
      where: { status: 'CANCEL_REQUESTED', leaseExpiresAt: { lt: now } },
      data: { status: 'CANCELLED', stage: 'Cancelled after worker lease expired', completedAt: now, workerId: null, leaseToken: null, leaseExpiresAt: null }
    });
    await prisma.projectBuildJob.updateMany({
      where: { status: 'TIMED_OUT', leaseExpiresAt: { lt: now } },
      data: { workerId: null, leaseToken: null, leaseExpiresAt: null }
    });
    await prisma.projectBuildJob.updateMany({
      where: { status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { lt: now } },
      data: { status: 'QUEUED', workerId: null, leaseToken: null, leaseExpiresAt: null, stage: 'Requeued after worker lease expired' }
    });
    const candidate = await prisma.projectBuildJob.findFirst({ where: { status: 'QUEUED' }, orderBy: { createdAt: 'asc' } });
    if (!candidate) { res.status(204).send(); return; }
    const leaseToken = crypto.randomBytes(32).toString('hex');
    const claimed = await prisma.projectBuildJob.updateMany({
      where: { id: candidate.id, status: 'QUEUED' },
      data: {
        status: 'CLAIMED', workerId: input.workerId, leaseToken,
        leaseExpiresAt: new Date(Date.now() + env.MAX_CODE_BUILD_LEASE_SECONDS * 1000),
        stage: 'Preparing isolated Android build'
      }
    });
    if (claimed.count !== 1) { res.status(204).send(); return; }
    const job = await prisma.projectBuildJob.findUnique({ where: { id: candidate.id }, select: { id: true, format: true, createdAt: true } });
    res.json({ data: { ...job, leaseToken } });
  } catch (error) { next(error); }
});

workerRouter.get('/:jobId/source', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-build-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-build-lease-token'));
    const job = await prisma.projectBuildJob.findFirst({ where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: new Date() } } });
    if (!job) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease is expired or no longer belongs to this worker.');
    res.json({ data: { id: job.id, format: job.format, source: job.sourceSnapshot } });
  } catch (error) { next(error); }
});

workerRouter.get('/:jobId/control', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-build-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-build-lease-token'));
    const now = new Date();
    const timedOutBefore = new Date(now.getTime() - env.MAX_CODE_BUILD_TIMEOUT_SECONDS * 1000);
    await prisma.projectBuildJob.updateMany({
      where: { id: jobId, workerId, leaseToken, status: 'RUNNING', startedAt: { lt: timedOutBefore } },
      data: { status: 'TIMED_OUT', stage: 'Build timed out', errorCode: 'BUILD_TIMEOUT', errorMessage: 'The build exceeded the maximum execution time.', completedAt: now }
    });
    const job = await prisma.projectBuildJob.findFirst({
      where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING', 'CANCEL_REQUESTED', 'TIMED_OUT'] }, OR: [{ status: 'TIMED_OUT' }, { leaseExpiresAt: { gt: now } }] },
      select: { status: true }
    });
    if (!job) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease is expired or no longer belongs to this worker.');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { cancelRequested: job.status === 'CANCEL_REQUESTED', timedOut: job.status === 'TIMED_OUT' } });
  } catch (error) { next(error); }
});

workerRouter.post('/:jobId/progress', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-build-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-build-lease-token'));
    const input = z.object({
      stage: z.string().trim().min(1).max(120),
      progress: z.number().int().min(0).max(99),
      level: z.enum(['info', 'warn', 'error']).default('info'),
      message: z.string().max(2000)
    }).parse(req.body);
    const job = await prisma.projectBuildJob.findFirst({ where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: new Date() } }, select: { id: true, logs: true } });
    if (!job) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease is expired or no longer belongs to this worker.');
    const previous = Array.isArray(job.logs) ? job.logs as Array<{ at: string; level: string; message: string }> : [];
    const logs = [...previous, { at: new Date().toISOString(), level: input.level, message: input.message }].slice(-MAX_LOG_ENTRIES);
    const updated = await prisma.projectBuildJob.updateMany({
      where: { id: job.id, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: new Date() } },
      data: {
        status: 'RUNNING', stage: input.stage, progress: input.progress, logs,
        startedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + env.MAX_CODE_BUILD_LEASE_SECONDS * 1000)
      }
    });
    if (updated.count !== 1) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease expired before the progress update was accepted.');
    res.json({ success: true });
  } catch (error) { next(error); }
});

workerRouter.put('/:jobId/artifact', express.raw({ type: 'application/octet-stream', limit: env.MAX_CODE_BUILD_ARTIFACT_MAX_BYTES }), async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-build-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-build-lease-token'));
    const job = await prisma.projectBuildJob.findFirst({ where: { id: jobId, workerId, leaseToken, status: 'RUNNING', leaseExpiresAt: { gt: new Date() } } });
    if (!job) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease is expired or no longer belongs to this worker.');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ApiError(400, 'BUILD_ARTIFACT_EMPTY', 'The build worker did not upload an artifact.');
    const sha256 = crypto.createHash('sha256').update(req.body).digest('hex');
    const fileName = safeArtifactName(req.header('x-max-build-artifact-name') || 'max-android-build', job.format);
    const mimeType = artifactMime[job.format];
    const providerName = env.MAX_CLOUD_PROVIDER;
    const provider = createCloudStorageProvider(providerName);
    const stored = await provider.upload({ originalName: fileName, mimeType, content: req.body, authSubject: job.authSubject });
    const file = await prisma.cloudFile.create({
      data: {
        userId: job.userId, originalName: stored.originalName, storageKey: stored.storageKey,
        storageProvider: providerName, mimeType: stored.mimeType, sizeBytes: stored.sizeBytes,
        sha256, expiresAt: new Date(Date.now() + ARTIFACT_RETENTION_DAYS * 24 * 60 * 60 * 1000)
      }
    });
    const attached = await prisma.projectBuildJob.updateMany({
      where: { id: job.id, workerId, leaseToken, status: 'RUNNING', leaseExpiresAt: { gt: new Date() } },
      data: {
        artifactCloudFileId: file.id, artifactName: file.originalName, artifactMimeType: mimeType,
        artifactSizeBytes: BigInt(req.body.length), artifactSha256: sha256
      }
    });
    if (attached.count !== 1) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease expired before the artifact could be attached.');
    res.status(201).json({ success: true, data: { artifactName: file.originalName, sizeBytes: req.body.length } });
  } catch (error) { next(error); }
});

workerRouter.post('/:jobId/complete', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-build-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-build-lease-token'));
    const input = z.object({
      success: z.boolean(),
      errorCode: z.string().max(80).optional(),
      errorMessage: z.string().max(500).optional()
    }).parse(req.body);
    const job = await prisma.projectBuildJob.findFirst({ where: { id: jobId, workerId, leaseToken, status: { in: ['RUNNING', 'CANCEL_REQUESTED', 'TIMED_OUT'] }, OR: [{ status: 'TIMED_OUT' }, { leaseExpiresAt: { gt: new Date() } }] } });
    if (!job) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease is expired or no longer belongs to this worker.');
    if (job.status === 'TIMED_OUT') {
      await prisma.projectBuildJob.updateMany({ where: { id: job.id, workerId, leaseToken, status: 'TIMED_OUT' }, data: { workerId: null, leaseToken: null, leaseExpiresAt: null } });
      res.json({ success: true, data: { status: 'TIMED_OUT' } });
      return;
    }
    if (job.status === 'CANCEL_REQUESTED') {
      await prisma.projectBuildJob.updateMany({ where: { id: job.id, workerId, leaseToken, status: 'CANCEL_REQUESTED' }, data: { status: 'CANCELLED', stage: 'Build cancelled', completedAt: new Date(), workerId: null, leaseToken: null, leaseExpiresAt: null } });
      res.json({ success: true, data: { status: 'CANCELLED' } });
      return;
    }
    if (input.success && !job.artifactCloudFileId) throw new ApiError(409, 'BUILD_ARTIFACT_MISSING', 'Upload the APK or AAB before completing the build.');
    const completed = await prisma.projectBuildJob.updateMany({
      where: { id: job.id, workerId, leaseToken, status: 'RUNNING', leaseExpiresAt: { gt: new Date() } },
      data: {
        status: input.success ? 'SUCCEEDED' : 'FAILED',
        progress: input.success ? 100 : job.progress,
        stage: input.success ? 'Build completed' : 'Build failed',
        errorCode: input.success ? null : (input.errorCode || 'ANDROID_BUILD_FAILED'),
        errorMessage: input.success ? null : (input.errorMessage || 'The Android build did not complete.'),
        completedAt: new Date(), leaseExpiresAt: null
      }
    });
    if (completed.count !== 1) throw new ApiError(409, 'BUILD_JOB_LEASE_INVALID', 'The worker lease expired before completion was recorded.');
    if (!input.success && input.errorCode === 'BUILD_WORKER_INFRASTRUCTURE_ERROR') {
      await releaseMaxCodeUsage({ authSubject: job.authSubject, idempotencyKey: job.usageIdempotencyKey });
    }
    res.json({ success: true });
  } catch (error) { next(error); }
});

export const projectBuildsRouter = userRouter;
export const projectBuildWorkerRouter = workerRouter;
