import type { Request } from 'express';

export interface AuthPrincipal {
  subject: string;
  email?: string;
  username?: string;
  tier?: string;
  name?: string;
  picture?: string;
  claims: Record<string, unknown>;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthPrincipal;
  /** Validated bearer or first-party cookie token set by requireAuth. */
  accessToken?: string;
}
