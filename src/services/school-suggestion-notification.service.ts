import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export interface SchoolSuggestionNotification {
  suggestionId: string;
  schoolName: string;
  address?: string;
  phone?: string;
  schoolEmail?: string;
  website?: string;
  explanation?: string;
  requesterName?: string;
  requesterEmail?: string;
  requesterSubject: string;
  submittedAt: Date;
}

export type SchoolSuggestionNotificationResult =
  | { status: 'sent' }
  | { status: 'not_configured'; error: string }
  | { status: 'failed'; error: string };

export function buildSchoolRequestNotificationPayload(input: SchoolSuggestionNotification) {
  return {
    suggestionId: input.suggestionId,
    schoolName: input.schoolName,
    address: input.address,
    phone: input.phone,
    schoolEmail: input.schoolEmail,
    website: input.website,
    explanation: input.explanation,
    requesterName: input.requesterName,
    requesterEmail: input.requesterEmail,
    requesterSubject: input.requesterSubject,
    submittedAt: input.submittedAt.toISOString()
  };
}

export async function notifySchoolSuggestionAdmins(input: SchoolSuggestionNotification): Promise<SchoolSuggestionNotificationResult> {
  if (!env.MAX_AUTH_SERVICE_TOKEN) {
    logger.warn({ suggestionId: input.suggestionId }, 'School suggestion saved; MAX Auth service notification is not configured');
    return { status: 'not_configured', error: 'MAX Auth service integration is not configured' };
  }

  try {
    const response = await fetch(env.MAX_AUTH_INTERNAL_URL.replace(/\\/$/, '') + '/school-requests/notify', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-MAX-Auth-Service-Token': env.MAX_AUTH_SERVICE_TOKEN
      },
      body: JSON.stringify(buildSchoolRequestNotificationPayload(input)),
      signal: AbortSignal.timeout(12_000)
    });
    if (response.ok) return { status: 'sent' };

    const body = await response.json().catch(() => ({})) as { error?: { code?: string } };
    const code = body.error?.code;
    const status = response.status === 503 && (code === 'EMAIL_DELIVERY_NOT_CONFIGURED' || code === 'SCHOOL_REQUEST_RECIPIENTS_NOT_CONFIGURED')
      ? 'not_configured' as const : 'failed' as const;
    const error = code || 'MAX_AUTH_EMAIL_DELIVERY_FAILED';
    logger.error({ suggestionId: input.suggestionId, statusCode: response.status, code }, 'MAX Auth school suggestion email notification failed');
    return { status, error };
  } catch (error) {
    logger.error({ err: error, suggestionId: input.suggestionId }, 'Unable to contact MAX Auth for school suggestion notification');
    return { status: 'failed', error: 'MAX_AUTH_NOTIFICATION_UNAVAILABLE' };
  }
}
