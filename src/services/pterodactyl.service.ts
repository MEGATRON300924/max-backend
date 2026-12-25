import { ApiError } from '../middleware/errors.js';

export type PterodactylServer = {
  identifier: string;
  uuid?: string;
  name: string;
  description?: string;
  status?: string | null;
  [key: string]: unknown;
};

export type PterodactylResourceUsage = {
  current_state?: string;
  is_suspended?: boolean;
  resources?: {
    memory_bytes?: number;
    cpu_absolute?: number;
    disk_bytes?: number;
    network_rx_bytes?: number;
    network_tx_bytes?: number;
    uptime?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

type PterodactylEnvelope<T> = {
  object?: string;
  attributes?: T;
  data?: Array<{ attributes?: T }> | { attributes?: T };
  errors?: Array<{ code?: string; detail?: string }>;
  meta?: unknown;
};

type FetchLike = typeof fetch;

const VYRANIUM_PANEL_ORIGIN = 'https://panel.vyranium.cc.cd';
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_TEXT_FILE_BYTES = 256 * 1024;
const SERVER_IDENTIFIER = /^[a-zA-Z0-9]{1,64}$/;

function normalizePanelOrigin(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ApiError(400, 'PTERODACTYL_PANEL_URL_INVALID', 'The configured Pterodactyl panel URL is invalid.');
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'panel.vyranium.cc.cd' ||
      url.username || url.password || url.search || url.hash ||
      (url.pathname !== '/' && url.pathname !== '')) {
    throw new ApiError(403, 'PTERODACTYL_PANEL_ORIGIN_REJECTED', 'Only the verified Vyranium Cloud panel origin is currently supported.');
  }
  return VYRANIUM_PANEL_ORIGIN;
}

function assertServerIdentifier(identifier: string) {
  if (!SERVER_IDENTIFIER.test(identifier)) {
    throw new ApiError(400, 'PTERODACTYL_SERVER_ID_INVALID', 'The selected server identifier is invalid.');
  }
  return identifier;
}

function assertSafeFilePath(filePath: string) {
  const normalized = filePath.replace(/\\/g, '/').trim();
  const segments = normalized.split('/').filter(Boolean);
  if (!normalized || normalized.includes('\0') || segments.includes('..') ||
      /(?:^|\/)(?:\.env(?:\..*)?|\.ssh|id_rsa|id_ed25519|[^/]*\.(?:pem|key|p12|pfx)|credentials?|secrets?)(?:\/|$)/i.test(normalized)) {
    throw new ApiError(403, 'PTERODACTYL_FILE_PATH_REJECTED', 'This file path is not permitted for MAX to access.');
  }
  return normalized.startsWith('/') ? normalized : '/' + normalized;
}

async function readBoundedText(response: Response, maxBytes: number) {
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new ApiError(413, 'PTERODACTYL_RESPONSE_TOO_LARGE', 'The panel response exceeded the permitted size.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(413, 'PTERODACTYL_RESPONSE_TOO_LARGE', 'The panel response exceeded the permitted size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export class PterodactylClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: FetchLike;

  constructor(options: { panelUrl: string; apiKey: string; fetcher?: FetchLike }) {
    this.baseUrl = normalizePanelOrigin(options.panelUrl);
    if (typeof options.apiKey !== 'string' || !options.apiKey.trim() || options.apiKey.length > 512) {
      throw new ApiError(400, 'PTERODACTYL_CREDENTIAL_INVALID', 'A valid customer Client API key is required.');
    }
    this.apiKey = options.apiKey.trim();
    this.fetcher = options.fetcher ?? fetch;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      const headers = new Headers(init.headers);
      headers.set('Accept', 'application/json');
      headers.set('Authorization', 'Bearer ' + this.apiKey);
      if (init.body) headers.set('Content-Type', 'application/json');
      response = await this.fetcher(this.baseUrl + '/api/client' + path, {
        ...init,
        headers,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(12000)
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new ApiError(502, timedOut ? 'PTERODACTYL_TIMEOUT' : 'PTERODACTYL_UNREACHABLE',
        timedOut ? 'The Pterodactyl panel did not respond in time.' : 'The Pterodactyl panel could not be reached.');
    }

    const raw = await readBoundedText(response, MAX_RESPONSE_BYTES);
    if (!response.ok) {
      const status = response.status === 401 || response.status === 403 || response.status === 404 ||
        response.status === 409 || response.status === 429 ? response.status : 502;
      const code = response.status === 401 ? 'PTERODACTYL_UNAUTHORIZED'
        : response.status === 403 ? 'PTERODACTYL_FORBIDDEN'
        : response.status === 404 ? 'PTERODACTYL_RESOURCE_NOT_FOUND'
        : response.status === 429 ? 'PTERODACTYL_RATE_LIMITED'
        : 'PTERODACTYL_REQUEST_FAILED';
      throw new ApiError(status, code, 'The Pterodactyl panel could not complete the requested operation.');
    }

    if (!raw) return {} as T;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new ApiError(502, 'PTERODACTYL_RESPONSE_INVALID', 'The Pterodactyl panel returned an invalid response.');
    }
  }

  async listServers(): Promise<PterodactylServer[]> {
    const payload = await this.request<PterodactylEnvelope<PterodactylServer>>('');
    const rows = Array.isArray(payload.data) ? payload.data : [];
    return rows.flatMap((row) => row.attributes ? [row.attributes] : []);
  }

  async getServer(identifier: string): Promise<PterodactylServer> {
    const id = assertServerIdentifier(identifier);
    const payload = await this.request<PterodactylEnvelope<PterodactylServer>>('/servers/' + encodeURIComponent(id));
    if (!payload.attributes) throw new ApiError(502, 'PTERODACTYL_RESPONSE_INVALID', 'The panel omitted the server details.');
    return payload.attributes;
  }

  async getResources(identifier: string): Promise<PterodactylResourceUsage> {
    const id = assertServerIdentifier(identifier);
    const payload = await this.request<PterodactylEnvelope<PterodactylResourceUsage>>('/servers/' + encodeURIComponent(id) + '/resources');
    if (!payload.attributes) throw new ApiError(502, 'PTERODACTYL_RESPONSE_INVALID', 'The panel omitted server resource usage.');
    return payload.attributes;
  }

  async power(identifier: string, signal: 'start' | 'stop' | 'restart'): Promise<void> {
    const id = assertServerIdentifier(identifier);
    await this.request('/servers/' + encodeURIComponent(id) + '/power', {
      method: 'POST',
      body: JSON.stringify({ signal })
    });
  }

  async listFiles(identifier: string, directory = '/'): Promise<unknown[]> {
    const id = assertServerIdentifier(identifier);
    const path = assertSafeFilePath(directory);
    const payload = await this.request<PterodactylEnvelope<unknown>>('/servers/' + encodeURIComponent(id) +
      '/files/list?directory=' + encodeURIComponent(path));
    return Array.isArray(payload.data) ? payload.data : [];
  }

  async readFile(identifier: string, filePath: string): Promise<string> {
    const id = assertServerIdentifier(identifier);
    const path = assertSafeFilePath(filePath);
    let response: Response;
    try {
      response = await this.fetcher(this.baseUrl + '/api/client/servers/' + encodeURIComponent(id) +
        '/files/contents?file=' + encodeURIComponent(path), {
        method: 'GET',
        headers: { Accept: 'text/plain', Authorization: 'Bearer ' + this.apiKey },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(12000)
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new ApiError(502, timedOut ? 'PTERODACTYL_TIMEOUT' : 'PTERODACTYL_UNREACHABLE',
        timedOut ? 'The Pterodactyl panel did not respond in time.' : 'The Pterodactyl panel could not be reached.');
    }
    if (!response.ok) {
      const status = response.status === 401 || response.status === 403 || response.status === 404 ? response.status : 502;
      const code = response.status === 401 ? 'PTERODACTYL_UNAUTHORIZED'
        : response.status === 403 ? 'PTERODACTYL_FORBIDDEN'
        : response.status === 404 ? 'PTERODACTYL_RESOURCE_NOT_FOUND'
        : 'PTERODACTYL_REQUEST_FAILED';
      throw new ApiError(status, code, 'The Pterodactyl panel could not read the requested file.');
    }
    return readBoundedText(response, MAX_TEXT_FILE_BYTES);
  }
}
