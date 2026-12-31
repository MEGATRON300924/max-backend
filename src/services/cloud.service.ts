import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';
import { env } from '../config/env.js';
import { createCloudStorageProvider } from './cloud-storage.provider.js';
import { extractDocumentText } from './document-intelligence.service.js';
import { logger } from '../config/logger.js';

const tierQuota: Record<string, number> = {
  FREE: 500 * 1024 ** 2,
  STUDENT: 20 * 1024 ** 3,
  PLUS: 10 * 1024 ** 3,
  PRO: 100 * 1024 ** 3,
  ULTRA: 500 * 1024 ** 3,
  ONE: 1024 ** 4
};


function safeName(name: string) {
  const base = name.replace(/[^a-zA-Z0-9._ -]/g, '_').trim();
  return (base || 'file').slice(0, 240);
}

function providerForStoredFile(providerName: string) {
  return createCloudStorageProvider(providerName === 'legacy' ? env.MAX_CLOUD_LEGACY_PROVIDER : providerName);
}

export function cloudQuotaForTier(tier?: string | null, isPlatformAdmin = false): number {
  if (isPlatformAdmin) return env.MAX_CLOUD_ADMIN_QUOTA_BYTES;
  const value = tierQuota[String(tier || 'FREE').toUpperCase()];
  return value ?? 500 * 1024 * 1024;
}

export async function cloudUsage(userId: string) {
  const now = new Date();
  const rows = await prisma.cloudFile.aggregate({
    where: { userId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    _sum: { sizeBytes: true },
    _count: { _all: true }
  });
  return { bytes: Number(rows._sum.sizeBytes ?? 0), files: rows._count._all, provider: env.MAX_CLOUD_PROVIDER };
}

export async function listCloudFiles(userId: string) {
  const files = await prisma.cloudFile.findMany({
    where: { userId, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    orderBy: { createdAt: 'desc' },
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true, sha256: true, expiresAt: true, createdAt: true, updatedAt: true }
  });
  return files.map((file) => ({ ...file, sizeBytes: Number(file.sizeBytes) }));
}

export async function saveCloudFile(userId: string, tier: string | null | undefined, authSubject: string, input: { originalName: string; mimeType: string; content: Buffer }, isPlatformAdmin = false) {
  if (!input.content.length) throw new ApiError(400, 'CLOUD_EMPTY_FILE', 'The uploaded file is empty');
  if (input.content.length > env.MAX_CLOUD_FILE_BYTES) throw new ApiError(413, 'CLOUD_FILE_TOO_LARGE', 'The uploaded file exceeds the MAX Cloud file limit');

  const usage = await cloudUsage(userId);
  const quota = cloudQuotaForTier(tier, isPlatformAdmin);
  if (usage.bytes + input.content.length > quota) throw new ApiError(413, 'CLOUD_QUOTA_EXCEEDED', 'Your MAX Cloud storage quota has been reached');

  const sha256 = crypto.createHash('sha256').update(input.content).digest('hex');
  const providerName = env.MAX_CLOUD_PROVIDER;
  if (providerName === 'google' && String(tier || 'FREE').toUpperCase() === 'FREE' && !isPlatformAdmin) {
    throw new ApiError(403, 'PAID_PLAN_REQUIRED', 'Persistent Google Drive file storage is available on paid MAX plans.');
  }
  const storageProvider = createCloudStorageProvider(providerName);
  let stage = 'document_extraction';
  let extractedText: string | null = null;
  let stored: Awaited<ReturnType<typeof storageProvider.upload>> | undefined;
  try {
    extractedText = /\.(docx|xlsx|pptx|zip|csv|tsv|txt|md|json|html|htm|xml|log)$/i.test(input.originalName)
      ? extractDocumentText(input.originalName, input.mimeType, input.content).text
      : null;

    stage = 'google_drive_upload';
    stored = await storageProvider.upload({ ...input, authSubject });
  } catch (error) {
    logger.error({
      event: 'cloud.file.upload.failed',
      stage,
      errorType: error instanceof Error ? error.name : typeof error,
      errorMessage: error instanceof TypeError ? error.message.slice(0, 180) : undefined
    }, 'MAX Cloud file upload failed');
    throw error;
  }

  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  try {
    const file = await prisma.cloudFile.create({
      data: {
        id,
        userId,
        originalName: safeName(stored!.originalName),
        storageKey: stored!.storageKey,
        storageProvider: providerName,
        mimeType: stored!.mimeType,
        sizeBytes: stored!.sizeBytes,
        sha256,
        extractedText,
        expiresAt
      },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, sha256: true, expiresAt: true, createdAt: true, updatedAt: true }
    });
    return { ...file, sizeBytes: Number(file.sizeBytes) };
  } catch (error) {
    await storageProvider.delete(stored!.storageKey, authSubject).catch(() => undefined);
    throw error;
  }
}

export async function readCloudFile(userId: string, id: string) {
  const file = await prisma.cloudFile.findFirst({ where: { id, userId } });
  if (!file) throw new ApiError(404, 'CLOUD_FILE_NOT_FOUND', 'Cloud file not found');
  if (file.expiresAt && file.expiresAt.getTime() <= Date.now()) throw new ApiError(410, 'CLOUD_FILE_EXPIRED', 'This file has expired and is being removed.');
  const owner = await prisma.ecosystemUser.findUnique({ where: { id: userId }, select: { authSubject: true } });
  if (!owner?.authSubject) throw new ApiError(401, 'CLOUD_ACCOUNT_UNAVAILABLE', 'The MAX account could not be resolved.');
  const storageProvider = providerForStoredFile(file.storageProvider);
  const content = await storageProvider.download(file.storageKey, owner.authSubject);
  const actualHash = crypto.createHash('sha256').update(content).digest('hex');
  if (actualHash !== file.sha256) throw new ApiError(502, 'CLOUD_INTEGRITY_ERROR', 'Cloud file integrity verification failed');
  return { file, content };
}

export async function readSchoolAssignmentAttachmentFile(schoolId: string, assignmentId: string, attachmentId: string) {
  const attachment = await prisma.schoolAssignmentAttachment.findFirst({
    where: { id: attachmentId, assignmentId, assignment: { schoolId } },
    include: { cloudFile: { include: { user: { select: { authSubject: true } } } } }
  });
  if (!attachment) throw new ApiError(404, 'ASSIGNMENT_ATTACHMENT_NOT_FOUND', 'This assignment attachment was not found');
  const file = attachment.cloudFile;
  if (file.expiresAt && file.expiresAt.getTime() <= Date.now()) {
    throw new ApiError(410, 'ASSIGNMENT_ATTACHMENT_EXPIRED', 'This assignment attachment is no longer available');
  }
  const storageProvider = providerForStoredFile(file.storageProvider);
  const content = await storageProvider.download(file.storageKey, file.user.authSubject);
  const actualHash = crypto.createHash('sha256').update(content).digest('hex');
  if (actualHash !== file.sha256) throw new ApiError(502, 'CLOUD_INTEGRITY_ERROR', 'Assignment attachment integrity verification failed');
  return { file, content };
}

export async function deleteCloudFile(userId: string, id: string) {
  const file = await prisma.cloudFile.findFirst({ where: { id, userId } });
  if (!file) throw new ApiError(404, 'CLOUD_FILE_NOT_FOUND', 'Cloud file not found');
  const attached = await prisma.schoolAssignmentAttachment.findUnique({ where: { cloudFileId: id }, select: { id: true } });
  if (attached) throw new ApiError(409, 'CLOUD_FILE_ATTACHED_TO_ASSIGNMENT', 'This file is attached to a school assignment and cannot be deleted from personal cloud storage.');

  const owner = await prisma.ecosystemUser.findUnique({ where: { id: userId }, select: { authSubject: true } });
  if (!owner?.authSubject) throw new ApiError(401, 'CLOUD_ACCOUNT_UNAVAILABLE', 'The MAX account could not be resolved.');
  const storageProvider = createCloudStorageProvider(file.storageProvider === 'legacy' ? env.MAX_CLOUD_PROVIDER : file.storageProvider);
  await storageProvider.delete(file.storageKey, owner.authSubject);
  await prisma.cloudFile.delete({ where: { id: file.id } });
}


export async function removeExpiredCloudFiles() {
  const expired = await prisma.cloudFile.findMany({
    where: { expiresAt: { lte: new Date() } },
    include: { user: { select: { authSubject: true } } },
    orderBy: { expiresAt: 'asc' },
    take: 100
  });
  let deleted = 0;
  for (const file of expired) {
    try {
      const storageProvider = createCloudStorageProvider(file.storageProvider === 'legacy' ? env.MAX_CLOUD_PROVIDER : file.storageProvider);
      await storageProvider.delete(file.storageKey, file.user.authSubject);
      await prisma.cloudFile.delete({ where: { id: file.id } });
      deleted += 1;
    } catch {
      // Keep the metadata row so a later cleanup pass can retry the external deletion.
    }
  }
  return deleted;
}
