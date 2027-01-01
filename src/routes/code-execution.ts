import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { reserveMaxCodeUsage, releaseMaxCodeUsage } from '../services/max-code-usage.service.js';
import { env } from '../config/env.js';
import { detectNodePackageManager, requiredNodeScript, selectNodeVerificationScripts, validatePythonProject } from '../services/code-execution-policy.js';
import { validateExecutionOutput, mimeTypeForExecutionPath } from '../services/code-execution-output.js';
import { createCloudStorageProvider } from '../services/cloud-storage.provider.js';
import { resolveMaxCodeSettings } from '../services/max-code-preferences.service.js';

const userRouter = Router();
userRouter.use(requireAuth);
const workerRouter = Router();
const uuid = z.string().uuid();
const workerIdSchema = z.string().trim().min(3).max(120).regex(/^[A-Za-z0-9._-]+$/);
const leaseTokenSchema = z.string().min(64).max(128).regex(/^[a-f0-9]+$/i);
const operations = ['INSTALL', 'BUILD', 'TEST', 'LINT', 'TYPECHECK', 'VERIFY'] as const;
const CODE_ARTIFACT_RETENTION_DAYS = 30;
const CODE_ARTIFACT_MIME = 'application/gzip';

function safeCodeArtifactName(value: string) {
  const clean = value.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 160);
  return (clean || 'max-code-build') + (clean.toLowerCase().endsWith('.tar.gz') ? '' : '.tar.gz');
}

function workerAuthorized(req: express.Request) {
  const expected = env.MAX_CODE_EXECUTION_WORKER_TOKEN || '';
  const supplied = req.header('x-max-code-execution-worker-token') || '';
  if (!expected || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

function executionInfrastructureEnabled() {
  return env.MAX_CODE_EXECUTION_ENABLED && env.MAX_CODE_EXECUTION_EGRESS_RESTRICTED;
}

workerRouter.use((req, res, next) => {
  if (!workerAuthorized(req)) {
    res.status(401).json({ success: false, error: { code: 'CODE_EXECUTION_WORKER_UNAUTHORIZED', message: 'Execution worker authentication failed.' } });
    return;
  }
  if (!executionInfrastructureEnabled()) {
    res.status(503).json({ success: false, error: { code: 'CODE_EXECUTION_WORKER_DISABLED', message: 'Generic code execution is disabled until the isolated worker and restricted egress network are configured.' } });
    return;
  }
  next();
});

async function getOwnedJob(jobId: string, userId: string) {
  const job = await prisma.codeExecutionJob.findFirst({ where: { id: jobId, userId } });
  if (!job) throw new ApiError(404, 'CODE_EXECUTION_JOB_NOT_FOUND', 'This execution job was not found.');
  return job;
}


userRouter.post('/workspaces/:workspaceId/jobs', async (req: AuthenticatedRequest, res, next) => {
  let reservation: Awaited<ReturnType<typeof reserveMaxCodeUsage>> | undefined;
  try {
    if (!executionInfrastructureEnabled()) {
      throw new ApiError(503, 'CODE_EXECUTION_NOT_ENABLED', 'General-purpose execution is not enabled yet. Android builds continue to use the existing build service.');
    }
    const workspaceId = uuid.parse(req.params.workspaceId);
    const input = z.object({ runtime: z.enum(['NODE', 'PYTHON']).default('NODE'), operation: z.enum(operations), installDependencies: z.boolean().optional().default(false) }).parse(req.body);
    const requestKey = z.string().trim().min(8).max(120).regex(/^[A-Za-z0-9._:-]+$/).parse(req.header('idempotency-key'));
    const user = await resolveEcosystemUser(req.auth!);
    const idempotencyKey = user.id + ':' + requestKey;
    const existing = await prisma.codeExecutionJob.findUnique({ where: { idempotencyKey } });
    if (existing) {
      res.status(200).json({ data: { id: existing.id, status: existing.status, operation: existing.operation, runtime: existing.runtime }, idempotentReplay: true });
      return;
    }
    const workspace = await prisma.projectWorkspace.findFirst({
      where: { id: workspaceId, userId: user.id, expiresAt: { gt: new Date() } },
      select: { id: true, conversationId: true }
    });
    if (!workspace) throw new ApiError(404, 'PROJECT_WORKSPACE_NOT_FOUND', 'This project workspace is unavailable or has expired.');
    const codeSettings = await resolveMaxCodeSettings(user.id, workspace.conversationId || undefined, workspaceId);
    if (!codeSettings.allowTerminalCommands) throw new ApiError(403, 'MAX_CODE_TERMINAL_PERMISSION_REQUIRED', 'Enable Terminal commands in MAX Code Control Center before running project execution.');
    const files = await prisma.projectFile.findMany({
      where: { workspaceId }, orderBy: { path: 'asc' },
      select: { path: true, content: true, sizeBytes: true }
    });
    if (!files.length) throw new ApiError(400, 'PROJECT_EMPTY', 'Add project files before starting an execution job.');
    const sourceBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
    if (sourceBytes > env.MAX_CODE_BUILD_MAX_SOURCE_BYTES) throw new ApiError(413, 'CODE_EXECUTION_SOURCE_TOO_LARGE', 'This project exceeds the 5 MB execution source limit.');
    let packageManager = 'none';
    let installDependencies = input.operation === 'INSTALL' || input.installDependencies;
    if (input.runtime === 'NODE') {
      const packageFile = files.find(file => file.path === 'package.json');
      if (!packageFile) throw new ApiError(422, 'NODE_PROJECT_NOT_DETECTED', 'A root package.json is required for Node.js/TypeScript execution.');
      let packageJson: Record<string, unknown>;
      try {
        packageJson = JSON.parse(packageFile.content) as Record<string, unknown>;
      } catch {
        throw new ApiError(422, 'PACKAGE_JSON_INVALID', 'The project package.json is not valid JSON.');
      }
      try {
        packageManager = detectNodePackageManager(packageJson, new Set(files.map(file => file.path)));
      } catch (error) {
        throw new ApiError(422, 'CODE_EXECUTION_PACKAGE_MANAGER_INVALID', error instanceof Error ? error.message : 'The project package manager is invalid.');
      }
      const scripts = packageJson.scripts && typeof packageJson.scripts === 'object'
        ? packageJson.scripts as Record<string, unknown>
        : {};
      const scriptName = requiredNodeScript(input.operation);
      if (scriptName && (typeof scripts[scriptName] !== 'string' || !String(scripts[scriptName]).trim())) {
        throw new ApiError(422, 'PROJECT_SCRIPT_MISSING', 'The project package.json must define the "' + scriptName + '" script before this operation can run.');
      }
      if (input.operation === 'VERIFY' && !selectNodeVerificationScripts(scripts).length) {
        throw new ApiError(422, 'PROJECT_VERIFY_SCRIPTS_MISSING', 'Add at least one of the standard typecheck, lint, test or build scripts before requesting verification.');
      }
      const dependencyFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
      const hasDependencies = dependencyFields.some(field => {
        const value = packageJson[field];
        return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length > 0;
      });
      if (hasDependencies && !codeSettings.allowPackageInstallation) {
        throw new ApiError(403, 'MAX_CODE_PACKAGE_INSTALL_PERMISSION_REQUIRED', 'This project needs package installation. Enable Package installation in MAX Code Control Center before running it.');
      }
      installDependencies = input.operation === 'INSTALL' || hasDependencies;
    } else {
      if (input.operation === 'VERIFY') throw new ApiError(422, 'PYTHON_VERIFY_NOT_SUPPORTED', 'The combined VERIFY operation is currently supported for Node.js projects only.');
      try {
        validatePythonProject(files.map(file => file.path), input.operation);
      } catch (error) {
        throw new ApiError(422, 'PYTHON_PROJECT_INVALID', error instanceof Error ? error.message : 'The Python project is invalid.');
      }
      packageManager = 'pip';
      const hasPythonDependencies = files.some(file => file.path === 'requirements.txt' || file.path === 'pyproject.toml');
      if (hasPythonDependencies && !codeSettings.allowPackageInstallation) throw new ApiError(403, 'MAX_CODE_PACKAGE_INSTALL_PERMISSION_REQUIRED', 'This Python project needs package installation. Enable Package installation in MAX Code Control Center before running it.');
      installDependencies = hasPythonDependencies || input.operation === 'INSTALL';
    }
    if (installDependencies && !codeSettings.allowPackageInstallation) throw new ApiError(403, 'MAX_CODE_PACKAGE_INSTALL_PERMISSION_REQUIRED', 'Package installation is disabled in MAX Code Control Center.');
    const activeCount = await prisma.codeExecutionJob.count({
      where: { userId: user.id, status: { in: ['QUEUED', 'CLAIMED', 'RUNNING', 'CANCEL_REQUESTED'] } }
    });
    if (activeCount >= env.MAX_CODE_BUILD_MAX_ACTIVE_PER_USER) throw new ApiError(429, 'CODE_EXECUTION_QUEUE_LIMIT', 'You already have a MAX Code execution job queued or running.');
    reservation = await reserveMaxCodeUsage(req.auth?.subject);
    const job = await prisma.codeExecutionJob.create({
      data: {
        workspaceId, userId: user.id, authSubject: req.auth!.subject,
        runtime: input.runtime, operation: input.operation, packageManager, installDependencies,
        sourceSnapshot: files.map(file => ({ path: file.path, content: file.content })),
        idempotencyKey, usageIdempotencyKey: reservation.idempotencyKey,
        stage: input.runtime === 'PYTHON' ? 'Queued for isolated Python execution' : 'Queued for isolated Node.js execution'
      },
      select: { id: true, status: true, runtime: true, operation: true, packageManager: true, progress: true, stage: true, createdAt: true }
    });
    await prisma.codeExecutionEvent.create({
      data: { jobId: job.id, type: 'STAGE', stage: job.stage, progress: 0, message: 'Execution job accepted and queued.' }
    });
    res.status(202).json({ data: job });
  } catch (error) {
    if (reservation) await releaseMaxCodeUsage(reservation);
    next(error);
  }
});

userRouter.get('/jobs/:jobId/download', async (req: AuthenticatedRequest, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const user = await resolveEcosystemUser(req.auth!);
    const job = await getOwnedJob(jobId, user.id);
    if (job.status !== 'SUCCEEDED' || !job.artifactCloudFileId) {
      throw new ApiError(404, 'CODE_EXECUTION_ARTIFACT_NOT_READY', 'No downloadable build artifact is available for this job.');
    }
    const file = await prisma.cloudFile.findFirst({ where: { id: job.artifactCloudFileId, userId: user.id } });
    if (!file || (file.expiresAt && file.expiresAt <= new Date())) {
      throw new ApiError(404, 'CODE_EXECUTION_ARTIFACT_NOT_FOUND', 'This build artifact has expired or is no longer available.');
    }
    const provider = createCloudStorageProvider(file.storageProvider === 'legacy' ? env.MAX_CLOUD_LEGACY_PROVIDER : file.storageProvider);
    const bytes = await provider.download(file.storageKey, job.authSubject);
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    if (hash !== file.sha256 || hash !== job.artifactSha256) {
      throw new ApiError(502, 'CODE_EXECUTION_ARTIFACT_INTEGRITY_ERROR', 'The build artifact failed its integrity check.');
    }
    res.setHeader('Content-Type', job.artifactMimeType || file.mimeType || CODE_ARTIFACT_MIME);
    res.setHeader('Content-Length', String(bytes.length));
    res.setHeader('Content-Disposition', 'attachment; filename="' + safeCodeArtifactName(job.artifactName || file.originalName) + '"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(bytes);
  } catch (error) { next(error); }
});

userRouter.get('/jobs/:jobId', async (req: AuthenticatedRequest, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const user = await resolveEcosystemUser(req.auth!);
    const job = await getOwnedJob(jobId, user.id);
    const events = await prisma.codeExecutionEvent.findMany({
      where: { jobId }, orderBy: { createdAt: 'desc' }, take: 300
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: {
      id: job.id, runtime: job.runtime, operation: job.operation, status: job.status,
      packageManager: job.packageManager, attempt: job.attempt, progress: job.progress,
      stage: job.stage, exitCode: job.exitCode, result: job.result,
      artifact: job.artifactCloudFileId ? { name: job.artifactName, mimeType: job.artifactMimeType, sizeBytes: job.artifactSizeBytes ? Number(job.artifactSizeBytes) : null, downloadPath: env.API_PREFIX + '/code-execution/jobs/' + job.id + '/download' } : null,
      errorCode: job.errorCode, errorMessage: job.errorMessage,
      startedAt: job.startedAt, completedAt: job.completedAt,
      createdAt: job.createdAt, updatedAt: job.updatedAt,
      events: events.reverse()
    } });
  } catch (error) { next(error); }
});

userRouter.post('/jobs/:jobId/cancel', async (req: AuthenticatedRequest, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const user = await resolveEcosystemUser(req.auth!);
    const job = await getOwnedJob(jobId, user.id);
    if (job.status === 'QUEUED') {
      const result = await prisma.codeExecutionJob.updateMany({
        where: { id: jobId, userId: user.id, status: 'QUEUED' },
        data: { status: 'CANCELLED', stage: 'Cancelled before execution', completedAt: new Date(), leaseToken: null, leaseExpiresAt: null }
      });
      if (result.count === 1) {
        if (job.billable) await releaseMaxCodeUsage({ authSubject: job.authSubject, idempotencyKey: job.usageIdempotencyKey });
        res.json({ data: { id: jobId, status: 'CANCELLED' } });
        return;
      }
    }
    const requested = await prisma.codeExecutionJob.updateMany({
      where: { id: jobId, userId: user.id, status: { in: ['CLAIMED', 'RUNNING'] } },
      data: { status: 'CANCEL_REQUESTED', stage: 'Cancellation requested' }
    });
    const latest = await getOwnedJob(jobId, user.id);
    res.status(requested.count || latest.status === 'CANCEL_REQUESTED' ? 202 : 200)
      .json({ data: { id: jobId, status: requested.count ? 'CANCEL_REQUESTED' : latest.status } });
  } catch (error) { next(error); }
});

// Internal worker API. All mutations are fenced by the current worker ID, lease token and expiry.
workerRouter.post('/claim', async (req, res, next) => {
  try {
    const input = z.object({ workerId: workerIdSchema, runtimes: z.array(z.enum(['NODE', 'PYTHON'])).min(1) }).parse(req.body);
    const now = new Date();
    const expired = await prisma.codeExecutionJob.findMany({
      where: { status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { lt: now } },
      select: { id: true, attempt: true, authSubject: true, usageIdempotencyKey: true, billable: true }
    });
    for (const item of expired) {
      if (item.attempt >= 3) {
        const failed = await prisma.codeExecutionJob.updateMany({
          where: { id: item.id, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { lt: now } },
          data: {
            status: 'FAILED', stage: 'Worker lease attempts exhausted',
            errorCode: 'CODE_EXECUTION_WORKER_LEASE_EXHAUSTED',
            errorMessage: 'The execution worker repeatedly lost its lease. No further automatic retry will be attempted.',
            completedAt: now, workerId: null, leaseToken: null, leaseExpiresAt: null
          }
        });
        if (failed.count === 1) {
          if (item.billable) await releaseMaxCodeUsage({ authSubject: item.authSubject, idempotencyKey: item.usageIdempotencyKey });
          await prisma.codeExecutionEvent.create({
            data: { jobId: item.id, type: 'DIAGNOSTIC', stage: 'Worker lease attempts exhausted', message: 'Execution stopped after three worker lease attempts.' }
          });
        }
      } else {
        await prisma.codeExecutionJob.updateMany({
          where: { id: item.id, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { lt: now } },
          data: { status: 'QUEUED', workerId: null, leaseToken: null, leaseExpiresAt: null, stage: 'Requeued after worker lease expiry' }
        });
      }
    }
    await prisma.codeExecutionJob.updateMany({
      where: { status: 'CANCEL_REQUESTED', leaseExpiresAt: { lt: now } },
      data: { status: 'CANCELLED', stage: 'Cancelled after worker lease expiry', completedAt: now, workerId: null, leaseToken: null, leaseExpiresAt: null }
    });
    await prisma.codeExecutionJob.updateMany({
      where: { status: 'TIMED_OUT', leaseExpiresAt: { lt: now } },
      data: { workerId: null, leaseToken: null, leaseExpiresAt: null }
    });
    const candidate = await prisma.codeExecutionJob.findFirst({
      where: { runtime: { in: input.runtimes }, status: 'QUEUED' },
      orderBy: { createdAt: 'asc' }
    });
    if (!candidate) { res.status(204).send(); return; }
    const leaseToken = crypto.randomBytes(32).toString('hex');
    const claimed = await prisma.codeExecutionJob.updateMany({
      where: { id: candidate.id, status: 'QUEUED' },
      data: {
        status: 'CLAIMED', workerId: input.workerId, leaseToken,
        leaseExpiresAt: new Date(Date.now() + env.MAX_CODE_BUILD_LEASE_SECONDS * 1000),
        stage: 'Worker claimed ' + candidate.runtime + ' execution job', attempt: { increment: 1 }
      }
    });
    if (claimed.count !== 1) { res.status(204).send(); return; }
    const job = await prisma.codeExecutionJob.findUnique({
      where: { id: candidate.id },
      select: { id: true, runtime: true, operation: true, packageManager: true, installDependencies: true, attempt: true, createdAt: true }
    });
    await prisma.codeExecutionEvent.create({
      data: { jobId: candidate.id, type: 'STAGE', stage: 'Worker claimed job', progress: 2, message: 'An isolated worker claimed this execution job.' }
    });
    res.json({ data: { ...job, leaseToken } });
  } catch (error) { next(error); }
});

workerRouter.get('/:jobId/source', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-code-execution-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-code-execution-lease-token'));
    const job = await prisma.codeExecutionJob.findFirst({
      where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: new Date() } },
      select: { id: true, runtime: true, operation: true, packageManager: true, installDependencies: true, sourceSnapshot: true }
    });
    if (!job) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The worker lease is expired or no longer valid.');
    res.json({ data: job });
  } catch (error) { next(error); }
});

workerRouter.get('/:jobId/control', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-code-execution-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-code-execution-lease-token'));
    const job = await prisma.codeExecutionJob.findFirst({
      where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING', 'CANCEL_REQUESTED'] } },
      select: { status: true, leaseExpiresAt: true, startedAt: true }
    });
    if (!job || !job.leaseExpiresAt || job.leaseExpiresAt <= new Date()) {
      throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The worker lease is expired or no longer valid.');
    }
    const timedOut = Boolean(job.startedAt && Date.now() - job.startedAt.getTime() > env.MAX_CODE_BUILD_TIMEOUT_SECONDS * 1000);
    if (timedOut) {
      await prisma.codeExecutionJob.updateMany({
        where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] } },
        data: { status: 'TIMED_OUT', stage: 'Execution timed out', errorCode: 'CODE_EXECUTION_TIMEOUT', completedAt: new Date() }
      });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { cancelRequested: job.status === 'CANCEL_REQUESTED', timedOut: timedOut || job.status === 'TIMED_OUT' } });
  } catch (error) { next(error); }
});

workerRouter.post('/:jobId/heartbeat', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-code-execution-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-code-execution-lease-token'));
    const input = z.object({ stage: z.string().trim().min(1).max(120), progress: z.number().int().min(0).max(99), message: z.string().max(2000) }).parse(req.body);
    const now = new Date();
    const current = await prisma.codeExecutionJob.findFirst({
      where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: now } },
      select: { startedAt: true }
    });
    if (!current) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The worker lease expired or was replaced.');
    const leaseExpiresAt = new Date(now.getTime() + env.MAX_CODE_BUILD_LEASE_SECONDS * 1000);
    await prisma.$transaction(async tx => {
      const updated = await tx.codeExecutionJob.updateMany({
        where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: now } },
        data: { status: 'RUNNING', stage: input.stage, progress: input.progress, startedAt: current.startedAt || now, leaseExpiresAt }
      });
      if (updated.count !== 1) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The worker lease expired or was replaced.');
      await tx.codeExecutionEvent.create({
        data: { jobId, type: 'STAGE', stage: input.stage, progress: input.progress, message: input.message }
      });
    });
    res.json({ success: true, data: { leaseExpiresAt } });
  } catch (error) { next(error); }
});

workerRouter.post('/:jobId/events', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-code-execution-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-code-execution-lease-token'));
    const input = z.object({
      type: z.enum(['STAGE', 'LOG', 'DIAGNOSTIC']),
      stage: z.string().max(120).optional(),
      progress: z.number().int().min(0).max(99).optional(),
      message: z.string().trim().min(1).max(2000),
      metadata: z.record(z.unknown()).optional()
    }).parse(req.body);
    await prisma.$transaction(async tx => {
      const valid = await tx.codeExecutionJob.updateMany({
        where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: new Date() } },
        data: { updatedAt: new Date() }
      });
      if (!valid.count) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The worker lease expired or was replaced.');
      await tx.codeExecutionEvent.create({
        data: { jobId, type: input.type, stage: input.stage, progress: input.progress, message: input.message, metadata: input.metadata as object | undefined }
      });
    });
    res.status(201).json({ success: true });
  } catch (error) { next(error); }
});

workerRouter.put('/:jobId/artifact', express.raw({ type: 'application/octet-stream', limit: env.MAX_CODE_BUILD_ARTIFACT_MAX_BYTES }), async (req, res, next) => {
  let stored: Awaited<ReturnType<ReturnType<typeof createCloudStorageProvider>['upload']>> | undefined;
  let fileId: string | undefined;
  let storageProvider: ReturnType<typeof createCloudStorageProvider> | undefined;
  let artifactAuthSubject: string | undefined;
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-code-execution-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-code-execution-lease-token'));
    const job = await prisma.codeExecutionJob.findFirst({
      where: { id: jobId, workerId, leaseToken, status: 'RUNNING', leaseExpiresAt: { gt: new Date() } }
    });
    if (!job) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The execution lease is expired or no longer belongs to this worker.');
    if (job.operation !== 'BUILD') throw new ApiError(409, 'CODE_EXECUTION_ARTIFACT_OPERATION_INVALID', 'Only BUILD operations can upload build artifacts.');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ApiError(400, 'CODE_EXECUTION_ARTIFACT_EMPTY', 'The build worker did not upload an artifact.');
    const sha256 = crypto.createHash('sha256').update(req.body).digest('hex');
    const fileName = safeCodeArtifactName(req.header('x-max-code-artifact-name') || 'max-code-build');
    const providerName = env.MAX_CLOUD_PROVIDER;
    storageProvider = createCloudStorageProvider(providerName);
    artifactAuthSubject = job.authSubject;
    if (job.artifactCloudFileId) throw new ApiError(409, 'CODE_EXECUTION_ARTIFACT_ALREADY_UPLOADED', 'A build artifact has already been attached to this execution job.');
    stored = await storageProvider.upload({ originalName: fileName, mimeType: CODE_ARTIFACT_MIME, content: req.body, authSubject: job.authSubject });
    const file = await prisma.cloudFile.create({
      data: {
        userId: job.userId, originalName: stored.originalName, storageKey: stored.storageKey,
        storageProvider: providerName, mimeType: stored.mimeType, sizeBytes: stored.sizeBytes,
        sha256, expiresAt: new Date(Date.now() + CODE_ARTIFACT_RETENTION_DAYS * 24 * 60 * 60 * 1000)
      }
    });
    fileId = file.id;
    const attached = await prisma.codeExecutionJob.updateMany({
      where: { id: job.id, workerId, leaseToken, status: 'RUNNING', leaseExpiresAt: { gt: new Date() } },
      data: {
        artifactCloudFileId: file.id, artifactName: file.originalName,
        artifactMimeType: CODE_ARTIFACT_MIME, artifactSizeBytes: BigInt(req.body.length), artifactSha256: sha256
      }
    });
    if (attached.count !== 1) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The execution lease expired before the artifact could be attached.');
    res.status(201).json({ success: true, data: { artifactName: file.originalName, sizeBytes: req.body.length, sha256 } });
  } catch (error) {
    if (fileId) await prisma.cloudFile.delete({ where: { id: fileId } }).catch(() => undefined);
    if (stored && storageProvider) await storageProvider.delete(stored.storageKey, artifactAuthSubject).catch(() => undefined);
    next(error);
  }
});

workerRouter.post('/:jobId/complete', async (req, res, next) => {
  try {
    const jobId = uuid.parse(req.params.jobId);
    const workerId = workerIdSchema.parse(req.header('x-max-code-execution-worker-id'));
    const leaseToken = leaseTokenSchema.parse(req.header('x-max-code-execution-lease-token'));
    const input = z.object({
      exitCode: z.number().int().min(-1).max(255),
      summary: z.string().max(500).optional(),
      result: z.record(z.unknown()).optional(),
      sourceChanges: z.array(z.object({
        path: z.string().min(1).max(240),
        content: z.string().max(512 * 1024)
      })).max(50).optional(),
      deletedPaths: z.array(z.string().min(1).max(240)).max(50).optional()
    }).parse(req.body);
    const output = validateExecutionOutput(input.sourceChanges || [], input.deletedPaths || []);
    const job = await prisma.codeExecutionJob.findFirst({
      where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING', 'CANCEL_REQUESTED', 'TIMED_OUT'] }, OR: [{ status: 'TIMED_OUT' }, { leaseExpiresAt: { gt: new Date() } }] }
    });
    if (!job) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The worker lease expired or was replaced.');
    if (job.status === 'CANCEL_REQUESTED' || job.status === 'TIMED_OUT') {
      const status = job.status === 'TIMED_OUT' ? 'TIMED_OUT' : 'CANCELLED';
      await prisma.codeExecutionJob.updateMany({
        where: { id: jobId, workerId, leaseToken, status: job.status },
        data: { status, stage: status === 'CANCELLED' ? 'Execution cancelled' : 'Execution timed out', completedAt: new Date(), workerId: null, leaseToken: null, leaseExpiresAt: null }
      });
      res.json({ success: true, data: { status } });
      return;
    }
    const success = input.exitCode === 0;
    await prisma.$transaction(async tx => {
      let outputSaved = output.sourceChanges.length === 0 && output.deletedPaths.length === 0;
      if (input.exitCode !== -1 && (output.sourceChanges.length || output.deletedPaths.length)) {
        const existingFiles = await tx.projectFile.findMany({
          where: { workspaceId: job.workspaceId }, select: { path: true, sizeBytes: true }
        });
        const finalSizes = new Map(existingFiles.map(file => [file.path, file.sizeBytes]));
        for (const deletedPath of output.deletedPaths) finalSizes.delete(deletedPath);
        for (const file of output.sourceChanges) finalSizes.set(file.path, Buffer.byteLength(file.content, 'utf8'));
        const finalTotalBytes = [...finalSizes.values()].reduce((sum, size) => sum + size, 0);
        outputSaved = finalSizes.size <= 100 && finalTotalBytes <= 5 * 1024 * 1024;
        if (outputSaved) {
          for (const file of output.sourceChanges) {
            await tx.projectFile.upsert({
              where: { workspaceId_path: { workspaceId: job.workspaceId, path: file.path } },
              create: {
                workspaceId: job.workspaceId, path: file.path, content: file.content,
                mimeType: mimeTypeForExecutionPath(file.path), sizeBytes: Buffer.byteLength(file.content, 'utf8')
              },
              update: {
                content: file.content, mimeType: mimeTypeForExecutionPath(file.path),
                sizeBytes: Buffer.byteLength(file.content, 'utf8')
              }
            });
          }
          if (output.deletedPaths.length) {
            await tx.projectFile.deleteMany({
              where: { workspaceId: job.workspaceId, path: { in: output.deletedPaths } }
            });
          }
        }
      }
      const updated = await tx.codeExecutionJob.updateMany({
        where: { id: jobId, workerId, leaseToken, status: { in: ['CLAIMED', 'RUNNING'] }, leaseExpiresAt: { gt: new Date() } },
        data: {
          status: success ? 'SUCCEEDED' : 'FAILED', exitCode: input.exitCode,
          progress: success ? 100 : job.progress,
          stage: success ? 'Execution completed' : 'Execution failed',
          result: {
            ...(input.result || {}),
            sourceChangesSaved: outputSaved,
            sourceChangesSkippedReason: outputSaved ? null : 'Workspace file-count or 5 MB project-size limit would be exceeded.'
          } as object,
          errorCode: success ? null : (input.exitCode === -1 ? 'CODE_EXECUTION_WORKER_FAILURE' : 'CODE_EXECUTION_COMMAND_FAILED'),
          errorMessage: success ? null : (input.summary || 'The requested project operation failed.'),
          completedAt: new Date(), workerId: null, leaseToken: null, leaseExpiresAt: null
        }
      });
      if (updated.count !== 1) throw new ApiError(409, 'CODE_EXECUTION_LEASE_INVALID', 'The worker lease expired before completion was recorded.');
      const outputMessage = outputSaved
        ? ' Source changes saved: ' + output.sourceChanges.length + ' file(s) updated and ' + output.deletedPaths.length + ' deleted.'
        : ' Source changes were not saved because the workspace file-count or 5 MB project-size limit would be exceeded.';
      await tx.codeExecutionEvent.create({
        data: {
          jobId, type: 'STAGE',
          stage: success ? 'Execution completed' : 'Execution failed',
          progress: success ? 100 : job.progress,
          message: (input.summary || (success ? 'Operation completed successfully.' : 'Operation failed.')) +
            (input.exitCode !== -1 ? outputMessage : '')
        }
      });
    });
    
    if (!success && input.exitCode === -1 && job.billable) {
      await releaseMaxCodeUsage({ authSubject: job.authSubject, idempotencyKey: job.usageIdempotencyKey });
    }
    res.json({ success: true, data: { status: success ? 'SUCCEEDED' : 'FAILED' } });
  } catch (error) { next(error); }
});

export const codeExecutionUserRouter = userRouter;
export const codeExecutionWorkerRouter = workerRouter;
