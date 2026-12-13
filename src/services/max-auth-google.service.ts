import { ApiError } from '../middleware/errors.js';
import { maxAuthService } from './max-auth.service.js';

export function resolveMaxAuthGoogleUserId(context: { userId: string; authSubject?: string }): string {
  const authUserId = context.authSubject?.trim();
  if (!authUserId) {
    throw new ApiError(401, 'MAX_AUTH_SUBJECT_REQUIRED', 'The authenticated MAX Auth account could not be resolved for Google access');
  }
  return authUserId;
}

type RequestOptions = {
  method?: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

export async function maxAuthGoogleRequest<T = unknown>(userId: string, path: string, options: RequestOptions = {}): Promise<T> {
  return maxAuthService.provider<T>(userId, 'google', path, options);
}
