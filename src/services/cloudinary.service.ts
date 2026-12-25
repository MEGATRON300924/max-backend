import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';

function credentials() {
  const cloudName = env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) throw new ApiError(503, 'CLOUDINARY_NOT_CONFIGURED', 'MAX image storage is not configured yet. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET to the MAX Backend service.');
  return { cloudName, apiKey, apiSecret };
}

function signatureFor(params: Record<string, string | number>, secret: string) {
  const canonical = Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + '=' + String(value)).join('&');
  return crypto.createHash('sha1').update(canonical + secret).digest('hex');
}

export function createChatImageUploadSignature(userId: string, conversationId: string, attachmentId: string) {
  const { cloudName, apiKey, apiSecret } = credentials();
  const publicId = 'max-ai/chat/' + userId + '/' + conversationId + '/' + attachmentId;
  const timestamp = Math.floor(Date.now() / 1000);
  const type = 'authenticated';
  const signature = signatureFor({ public_id: publicId, timestamp, type }, apiSecret);
  return { cloudName, apiKey, timestamp, signature, publicId, type };
}

export function verifyChatImageUpload(input: { userId: string; conversationId: string; attachmentId: string; publicId: string; version: number; signature: string }) {
  const { apiSecret } = credentials();
  const expectedPublicId = 'max-ai/chat/' + input.userId + '/' + input.conversationId + '/' + input.attachmentId;
  if (input.publicId !== expectedPublicId || !Number.isSafeInteger(input.version) || input.version < 1) throw new ApiError(400, 'CLOUDINARY_ASSET_MISMATCH', 'The uploaded image does not match its signed MAX attachment.');
  const expected = signatureFor({ public_id: input.publicId, version: input.version }, apiSecret);
  const actualBuffer = Buffer.from(input.signature, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) throw new ApiError(400, 'CLOUDINARY_SIGNATURE_INVALID', 'Cloudinary could not verify the uploaded image signature.');
}

export function createSchoolLogoUploadSignature(schoolId: string) {
  const { cloudName, apiKey, apiSecret } = credentials();
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = 'max-ai/schools/' + schoolId + '/logo';
  const type = 'authenticated';
  const overwrite = 'true';
  const signature = signatureFor({ public_id: publicId, timestamp, type, overwrite }, apiSecret);
  return {
    cloudName, apiKey, timestamp, signature, publicId, type, overwrite,
    uploadUrl: 'https://api.cloudinary.com/v1_1/' + encodeURIComponent(cloudName) + '/image/upload',
    maxBytes: 5 * 1024 * 1024,
    allowedFormats: ['jpg', 'jpeg', 'png', 'webp', 'avif']
  };
}

export async function verifySchoolLogoUpload(input: { schoolId: string; publicId: string; version: number; signature: string }) {
  const { apiSecret } = credentials();
  const expectedPublicId = 'max-ai/schools/' + input.schoolId + '/logo';
  if (input.publicId !== expectedPublicId || !Number.isSafeInteger(input.version) || input.version < 1) {
    throw new ApiError(400, 'CLOUDINARY_ASSET_MISMATCH', 'The uploaded image does not match this school logo upload.');
  }
  const expected = signatureFor({ public_id: input.publicId, version: input.version }, apiSecret);
  const actualBuffer = Buffer.from(input.signature, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) {
    throw new ApiError(400, 'CLOUDINARY_SIGNATURE_INVALID', 'Cloudinary could not verify the uploaded school logo.');
  }
  const details = await getCloudinaryImageDetails(input.publicId);
  if (details.bytes > 5 * 1024 * 1024 || !['jpg', 'jpeg', 'png', 'webp', 'avif'].includes(details.format)) {
    throw new ApiError(400, 'SCHOOL_LOGO_INVALID', 'School logos must be JPG, PNG, WebP or AVIF images under 5 MB.');
  }
  if ((details.width ?? 0) < 64 || (details.height ?? 0) < 64 || (details.width ?? 0) > 5000 || (details.height ?? 0) > 5000) {
    throw new ApiError(400, 'SCHOOL_LOGO_DIMENSIONS_INVALID', 'School logos must be between 64 and 5,000 pixels in each dimension.');
  }
  return details;
}

export function cloudinaryImageUrl(publicId: string, version: number, format: string) {
  const { cloudName, apiSecret } = credentials();
  const encodedId = publicId.split('/').map(encodeURIComponent).join('/');
  const deliveryPath = 'v' + version + '/' + publicId + '.' + format;
  const digest = crypto.createHash('sha1').update(deliveryPath + apiSecret).digest();
  const urlSignature = digest.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '').slice(0, 8);
  return 'https://res.cloudinary.com/' + encodeURIComponent(cloudName) + '/image/authenticated/s--' + urlSignature + '--/v' + version + '/' + encodedId + '.' + encodeURIComponent(format);
}

export async function getCloudinaryImageDetails(publicId: string) {
  const { cloudName, apiKey, apiSecret } = credentials();
  const encodedId = publicId.split('/').map(encodeURIComponent).join('/');
  const response = await fetch('https://api.cloudinary.com/v1_1/' + encodeURIComponent(cloudName) + '/resources/image/authenticated/' + encodedId, {
    headers: { Authorization: 'Basic ' + Buffer.from(apiKey + ':' + apiSecret).toString('base64'), Accept: 'application/json' },
    signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json().catch(() => ({})) as { public_id?: string; version?: number; format?: string; bytes?: number; width?: number; height?: number; error?: { message?: string } };
  if (!response.ok || payload.public_id !== publicId || !payload.version || !payload.format || !payload.bytes) {
    throw new ApiError(502, 'CLOUDINARY_ASSET_LOOKUP_FAILED', payload.error?.message || 'Cloudinary could not verify the uploaded image.');
  }
  return { version: Number(payload.version), format: String(payload.format).toLowerCase(), bytes: Number(payload.bytes), width: payload.width ? Number(payload.width) : undefined, height: payload.height ? Number(payload.height) : undefined };
}

export async function deleteCloudinaryImage(publicId: string) {
  const { cloudName, apiKey, apiSecret } = credentials();
  const timestamp = Math.floor(Date.now() / 1000);
  const invalidate = 'true';
  const type = 'authenticated';
  const signature = signatureFor({ invalidate, public_id: publicId, timestamp, type }, apiSecret);
  const body = new URLSearchParams({ public_id: publicId, timestamp: String(timestamp), invalidate, type, api_key: apiKey, signature });
  const response = await fetch('https://api.cloudinary.com/v1_1/' + encodeURIComponent(cloudName) + '/image/destroy', {
    method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(apiKey + ':' + apiSecret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body, signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json().catch(() => ({})) as { result?: string; error?: { message?: string } };
  if (!response.ok || (payload.result !== 'ok' && payload.result !== 'not found')) throw new ApiError(502, 'CLOUDINARY_DELETE_FAILED', payload.error?.message || 'Cloudinary could not delete the image.');
}
