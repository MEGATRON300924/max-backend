import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

const ADMIN_RECIPIENTS = [
  'zopaaje8@gmail.com',
  'admin@thetronforge.name.ng',
  'thetronforge@gmail.com'
] as const;

export interface SchoolSuggestionNotification {
  suggestionId: string;
  schoolName: string;
  location: string;
  website?: string;
  officialEmail?: string;
  contactPhone?: string;
  explanation?: string;
  requestOutreach: boolean;
  submittedAt: Date;
}

export function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>\"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character] ?? character);
}

export async function notifySchoolSuggestionAdmins(input: SchoolSuggestionNotification): Promise<'sent' | 'not_configured' | 'failed'> {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    logger.warn({ suggestionId: input.suggestionId }, 'School suggestion stored; email notification is not configured');
    return 'not_configured';
  }

  const rows: Array<[string, string]> = [
    ['School', input.schoolName],
    ['Address / location', input.location],
    ['School phone', input.contactPhone || 'Not provided'],
    ['School email', input.officialEmail || 'Not provided'],
    ['Website', input.website || 'Not provided'],
    ['Student requested school outreach', input.requestOutreach ? 'Yes' : 'No'],
    ['Additional information', input.explanation || 'None'],
    ['Suggestion ID', input.suggestionId],
    ['Submitted', input.submittedAt.toISOString()]
  ];
  const textBody = [
    'A student submitted a school suggestion for MAX AI for Schools.',
    '',
    ...rows.map(([label, value]) => label + ': ' + value)
  ].join('\n');
  const htmlBody = '<h2>New school suggestion</h2><p>A student submitted a school suggestion for MAX AI for Schools.</p><table>' +
    rows.map(([label, value]) => '<tr><th align="left" style="padding:6px 12px 6px 0">' + escapeEmailHtml(label) +
      '</th><td style="padding:6px 0">' + escapeEmailHtml(value) + '</td></tr>').join('') +
    '</table>';

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: env.RESEND_FROM_EMAIL,
        to: [...ADMIN_RECIPIENTS],
        subject: 'New MAX AI for Schools request: ' + input.schoolName,
        text: textBody,
        html: htmlBody
      }),
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) {
      logger.error({ suggestionId: input.suggestionId, status: response.status }, 'Resend rejected school suggestion notification');
      return 'failed';
    }
    return 'sent';
  } catch (error) {
    logger.error({ err: error, suggestionId: input.suggestionId }, 'Unable to send school suggestion notification');
    return 'failed';
  }
}
