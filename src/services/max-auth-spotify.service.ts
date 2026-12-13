import { maxAuthService } from './max-auth.service.js';

type RequestOptions = {
  method?: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

export async function maxAuthSpotifySavedTracks<T = unknown>(userId: string, query: Record<string, string | number | boolean | undefined> = {}) {
  return maxAuthSpotifyRequest<T>(userId, '/saved', { query });
}

export async function maxAuthSpotifyPlaylists<T = unknown>(userId: string, query: Record<string, string | number | boolean | undefined> = {}) {
  return maxAuthSpotifyRequest<T>(userId, '/playlists', { query });
}

export async function maxAuthSpotifyRequest<T = unknown>(userId: string, path: string, options: RequestOptions = {}): Promise<T> {
  return maxAuthService.provider<T>(userId, 'spotify', path, options);
}
