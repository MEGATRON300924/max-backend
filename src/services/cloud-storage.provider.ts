import fs from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from '../middleware/errors.js';
import { env } from '../config/env.js';
import { maxAuthGoogleRequest } from './max-auth-google.service.js';

export type CloudUploadInput = {
  originalName: string;
  mimeType: string;
  content: Buffer;
  authSubject?: string;
};

export type CloudStoredFile = {
  storageKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
};

export interface CloudStorageProvider {
  upload(input: CloudUploadInput): Promise<CloudStoredFile>;
  download(storageKey: string, authSubject?: string): Promise<Buffer>;
  delete(storageKey: string, authSubject?: string): Promise<void>;
}

class LocalCloudProvider implements CloudStorageProvider {
  private root() {
    return path.resolve(env.MAX_CLOUD_STORAGE_PATH);
  }

  private safeStoragePath(storageKey: string) {
    const root = this.root();
    const resolved = path.resolve(root, storageKey);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new ApiError(400, 'CLOUD_PATH_INVALID', 'Invalid cloud storage path');
    }
    return resolved;
  }

  async upload(input: CloudUploadInput) {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const name = safeName(input.originalName);
    const storageKey = id + '-' + name;
    const target = this.safeStoragePath(storageKey);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, input.content, { flag: 'wx' });
    return { storageKey, originalName: name, mimeType: input.mimeType, sizeBytes: input.content.length };
  }

  async download(storageKey: string) {
    try {
      return await fs.readFile(this.safeStoragePath(storageKey));
    } catch {
      throw new ApiError(404, 'CLOUD_FILE_MISSING', 'Cloud file data is unavailable');
    }
  }

  async delete(storageKey: string) {
    await fs.rm(this.safeStoragePath(storageKey), { force: true });
  }
}

class MediaFireProvider implements CloudStorageProvider {
  private readonly baseUrl = env.MEDIAFIRE_API_URL.replace(/\/$/, '');
  private readonly sessionToken = env.MEDIAFIRE_SESSION_TOKEN!;

  private async json<T>(endpoint: string, init?: RequestInit): Promise<T> {
    const response = await fetch(this.baseUrl + endpoint, init);
    const text = await response.text();
    let body: any;
    try { body = JSON.parse(text); } catch { throw new ApiError(502, 'MEDIAFIRE_INVALID_RESPONSE', 'MediaFire returned an invalid response'); }
    const result = body?.response;
    if (!response.ok || result?.result === 'Error') {
      throw new ApiError(502, 'MEDIAFIRE_API_ERROR', result?.message || 'MediaFire API request failed');
    }
    return result as T;
  }

  async upload(input: CloudUploadInput) {
    const params = new URLSearchParams({
      session_token: this.sessionToken,
      response_format: 'json',
      action_on_duplicate: 'keep'
    });
    if (env.MEDIAFIRE_ROOT_FOLDER_KEY) params.set('folder_key', env.MEDIAFIRE_ROOT_FOLDER_KEY);

    const form = new FormData();
    form.append('fileUpload', new Blob([new Uint8Array(input.content)], { type: input.mimeType }), safeName(input.originalName));

    const result = await this.json<any>('/upload/simple.php?' + params.toString(), { method: 'POST', body: form });
    const quickKey = result?.doupload?.quickkey ?? result?.doupload?.quick_key ?? result?.doupload?.key;
    if (!quickKey) throw new ApiError(502, 'MEDIAFIRE_UPLOAD_FAILED', 'MediaFire did not return a file key');

    return {
      storageKey: String(quickKey),
      originalName: safeName(input.originalName),
      mimeType: input.mimeType || 'application/octet-stream',
      sizeBytes: input.content.length
    };
  }

  async download(storageKey: string) {
    const params = new URLSearchParams({
      session_token: this.sessionToken,
      quick_key: storageKey,
      link_type: 'direct_download',
      response_format: 'json'
    });
    const result = await this.json<any>('/file/get_links.php?' + params.toString());
    const directUrl = result?.links?.[0]?.direct_download;
    if (!directUrl) throw new ApiError(404, 'MEDIAFIRE_FILE_NOT_FOUND', 'MediaFire download link is unavailable');

    const response = await fetch(directUrl);
    if (!response.ok) throw new ApiError(404, 'MEDIAFIRE_FILE_NOT_FOUND', 'MediaFire file is unavailable');
    return Buffer.from(await response.arrayBuffer());
  }

  async delete(storageKey: string) {
    const params = new URLSearchParams({
      session_token: this.sessionToken,
      quick_key: storageKey,
      response_format: 'json'
    });
    await this.json('/file/delete.php?' + params.toString());
  }
}

class GoogleDriveProvider implements CloudStorageProvider {
  private async folder(authSubject: string): Promise<string> {
    const query = "name = 'MAX AI Files' and mimeType = 'application/vnd.google-apps.folder' and trashed = false";
    const listed = await maxAuthGoogleRequest<{ files?: Array<{ id?: string }> }>(authSubject, "/drive/files", { query: { q: query, pageSize: 10 } });
    const existing = listed.files?.find((file) => typeof file.id === "string" && file.id);
    if (existing?.id) return existing.id;
    const created = await maxAuthGoogleRequest<{ file?: { id?: string }; id?: string }>(authSubject, "/drive/files", {
      method: "POST",
      body: { name: "MAX AI Files", mimeType: "application/vnd.google-apps.folder" }
    });
    // MAX Auth's internal Drive controller wraps created Drive metadata as { file }.
    // Accept the direct shape too for compatibility with older/internal responses.
    const folderId = created.file?.id ?? created.id;
    if (!folderId) throw new ApiError(502, "GOOGLE_DRIVE_FOLDER_CREATE_FAILED", "MAX Auth did not return the MAX AI Files folder ID");
    return folderId;
  }

  async upload(input: CloudUploadInput): Promise<CloudStoredFile> {
    const authSubject = input.authSubject?.trim();
    if (!authSubject) throw new ApiError(401, "GOOGLE_DRIVE_ACCOUNT_REQUIRED", "The connected Google account could not be resolved");
    const parentId = await this.folder(authSubject);
    const query = new URLSearchParams({ name: safeName(input.originalName), mimeType: input.mimeType || "application/octet-stream", parentId });
    const url = env.MAX_AUTH_INTERNAL_URL.replace(/\/$/, "") + "/users/" + encodeURIComponent(authSubject) + "/google/drive/upload?" + query.toString();
    let response: Response;
    try {
      response = await fetch(url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-MAX-Auth-Service-Token": env.MAX_AUTH_SERVICE_TOKEN || "",
          "X-MAX-User-Id": authSubject,
          Accept: "application/json"
        },
        body: new Uint8Array(input.content),
        signal: AbortSignal.timeout(45000)
      });
    } catch {
      throw new ApiError(503, "GOOGLE_DRIVE_UPLOAD_UNAVAILABLE", "MAX Auth could not complete the Google Drive upload");
    }
    const payload = await response.json().catch(() => ({}));
    const file = payload?.data?.file ?? payload?.file;
    if (!response.ok || !file?.id) {
      throw new ApiError(response.status || 502, payload?.error?.code || "GOOGLE_DRIVE_UPLOAD_FAILED", payload?.error?.message || "Google Drive upload failed");
    }
    return {
      storageKey: "gdrive:" + String(file.id),
      originalName: safeName(file.name || input.originalName),
      mimeType: file.mimeType || input.mimeType || "application/octet-stream",
      sizeBytes: Number(file.size || input.content.length)
    };
  }

  async download(storageKey: string, authSubject?: string): Promise<Buffer> {
    const subject = authSubject?.trim();
    const fileId = storageKey.startsWith("gdrive:") ? storageKey.slice(7) : "";
    if (!subject || !fileId) throw new ApiError(404, "GOOGLE_DRIVE_FILE_NOT_FOUND", "The stored Google Drive file could not be resolved");
    const [folderId, result] = await Promise.all([
      this.folder(subject),
      maxAuthGoogleRequest<{ file?: { contentBase64?: string; parents?: string[] } }>(subject, "/drive/files/" + encodeURIComponent(fileId) + "/content")
    ]);
    if (!result.file?.parents?.includes(folderId)) throw new ApiError(403, "GOOGLE_DRIVE_FILE_OUTSIDE_MAX_FOLDER", "The requested file is not inside the MAX AI Files folder");
    const encoded = result.file.contentBase64;
    if (typeof encoded !== "string" || !encoded) throw new ApiError(502, "GOOGLE_DRIVE_DOWNLOAD_INVALID", "Google Drive returned no file content");
    return Buffer.from(encoded, "base64");
  }

  async delete(storageKey: string, authSubject?: string): Promise<void> {
    const subject = authSubject?.trim();
    const fileId = storageKey.startsWith("gdrive:") ? storageKey.slice(7) : "";
    if (!subject || !fileId) throw new ApiError(404, "GOOGLE_DRIVE_FILE_NOT_FOUND", "The stored Google Drive file could not be resolved");
    const folderId = await this.folder(subject);
    const metadata = await maxAuthGoogleRequest<{ file?: { parents?: string[] } }>(subject, "/drive/files/" + encodeURIComponent(fileId));
    if (!metadata.file?.parents?.includes(folderId)) throw new ApiError(403, "GOOGLE_DRIVE_FILE_OUTSIDE_MAX_FOLDER", "The requested file is not inside the MAX AI Files folder");
    await maxAuthGoogleRequest(subject, "/drive/files/" + encodeURIComponent(fileId), { method: "DELETE" });
  }
}

function safeName(name: string) {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._ -]/g, '_').trim();
  return (base || 'file').slice(0, 240);
}

class UnconfiguredCloudProvider implements CloudStorageProvider {
  private unavailable(): never {
    throw new ApiError(503, 'MEDIAFIRE_NOT_CONFIGURED', 'MAX Cloud storage is temporarily unavailable because its MediaFire session token is missing');
  }

  async upload(_input: CloudUploadInput): Promise<CloudStoredFile> { return this.unavailable(); }
  async download(_storageKey: string): Promise<Buffer> { return this.unavailable(); }
  async delete(_storageKey: string): Promise<void> { return this.unavailable(); }
}

export function createCloudStorageProvider(providerName: string = env.MAX_CLOUD_PROVIDER): CloudStorageProvider {
  if (providerName === 'google') return new GoogleDriveProvider();
  if (providerName === 'mediafire') {
    if (!env.MEDIAFIRE_SESSION_TOKEN) return new UnconfiguredCloudProvider();
    return new MediaFireProvider();
  }
  return new LocalCloudProvider();
}
