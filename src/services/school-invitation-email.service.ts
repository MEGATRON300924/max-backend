import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export type SchoolInvitationRole = 'ADMIN' | 'TEACHER' | 'STUDENT' | 'STAFF' | 'PARENT';

export interface SchoolInvitationEmailInput {
  invitationId: string;
  invitedBySubject: string;
  recipientEmail: string;
  schoolName: string;
  intendedRole: SchoolInvitationRole;
  token: string;
  expiresAt: Date;
}

export type SchoolInvitationEmailResult =
  | { status: 'sent' }
  | { status: 'not_configured'; error: string }
  | { status: 'failed'; error: string };

const roleDetails: Record<SchoolInvitationRole, { label: string; icon: string }> = {
  ADMIN: { label: 'School administrator', icon: '&#128737;' },
  TEACHER: { label: 'Teacher', icon: '&#127891;' },
  STUDENT: { label: 'Student', icon: '&#127979;' },
  STAFF: { label: 'School staff', icon: '&#128101;' },
  PARENT: { label: 'Parent or guardian', icon: '&#128106;' }
};

export function escapeSchoolInvitationHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character] ?? character);
}

export function buildSchoolInvitationUrl(token: string): string {
  return `https://schools.max-ai.name.ng/join/${encodeURIComponent(token)}?type=invitation`;
}

export function buildSchoolInvitationEmail(input: Pick<SchoolInvitationEmailInput, 'schoolName' | 'intendedRole' | 'token' | 'expiresAt'>) {
  const role = roleDetails[input.intendedRole];
  const schoolName = escapeSchoolInvitationHtml(input.schoolName);
  const inviteUrl = buildSchoolInvitationUrl(input.token);
  const safeUrl = escapeSchoolInvitationHtml(inviteUrl);
  const expiry = input.expiresAt.toUTCString();
  const subject = `You're invited to join ${input.schoolName} on MAX AI for Schools`;
  const text = [
    'You have been invited to join a school on MAX AI for Schools.',
    '',
    `School: ${input.schoolName}`,
    `Role: ${role.label}`,
    '',
    'Accept your invitation by opening this secure link:',
    inviteUrl,
    '',
    `This invitation expires on ${expiry}.`,
    'If you were not expecting this invitation, you can ignore this email.',
    '',
    'MAX AI for Schools'
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#172033;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f6fb;padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e5eaf2;border-radius:18px;overflow:hidden;">
        <tr><td style="padding:28px 32px 22px;border-bottom:1px solid #edf0f5;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td width="48" height="48" align="center" valign="middle" style="width:48px;height:48px;background:#1459d9;border-radius:13px;color:#ffffff;font-size:27px;font-weight:800;letter-spacing:-2px;"><img src="https://schools.max-ai.name.ng/building-icon.svg" alt="M" width="34" height="34" style="display:block;border:0;outline:none;color:#ffffff;font-weight:800;" /></td>
            <td style="padding-left:12px;"><div style="font-size:17px;font-weight:800;letter-spacing:.2px;color:#111827;">MAX AI</div><div style="font-size:11px;font-weight:700;letter-spacing:1.6px;color:#55708f;text-transform:uppercase;">FOR SCHOOLS</div></td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:34px 32px 12px;">
          <div style="display:inline-block;padding:9px 12px;background:#edf4ff;border-radius:999px;color:#1459d9;font-size:13px;font-weight:700;">${role.icon}&nbsp; ${escapeSchoolInvitationHtml(role.label)} invitation</div>
          <h1 style="margin:20px 0 12px;font-size:27px;line-height:1.2;letter-spacing:-.5px;color:#111827;">You're invited to join ${schoolName}</h1>
          <p style="margin:0 0 18px;font-size:15px;line-height:1.7;color:#526078;">A school administrator has invited you to join <strong style="color:#172033;">${schoolName}</strong> on MAX AI for Schools as a <strong style="color:#172033;">${escapeSchoolInvitationHtml(role.label.toLowerCase())}</strong>.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;background:#f7f9fc;border:1px solid #e8edf5;border-radius:12px;">
            <tr><td style="padding:16px 18px;"><div style="font-size:11px;font-weight:700;letter-spacing:1px;color:#738198;text-transform:uppercase;">Your school role</div><div style="padding-top:6px;font-size:16px;font-weight:700;color:#172033;">${role.icon}&nbsp; ${escapeSchoolInvitationHtml(role.label)}</div></td></tr>
          </table>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 20px;"><tr><td align="center" bgcolor="#1459d9" style="border-radius:10px;">
            <a href="${safeUrl}" target="_blank" style="display:inline-block;padding:15px 25px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:700;border-radius:10px;">Accept invitation&nbsp; &#8594;</a>
          </td></tr></table>
          <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#66748a;">This secure invitation link expires on <strong>${escapeSchoolInvitationHtml(expiry)}</strong>.</p>
          <p style="margin:0;font-size:13px;line-height:1.6;color:#66748a;">The link will ask you to sign in with your MAX Account before your school membership is activated.</p>
        </td></tr>
        <tr><td style="padding:22px 32px 28px;border-top:1px solid #edf0f5;">
          <p style="margin:0 0 8px;font-size:12px;line-height:1.6;color:#8792a5;">If the button does not work, copy and paste this link into your browser:</p>
          <p style="margin:0 0 18px;font-size:12px;line-height:1.6;word-break:break-all;"><a href="${safeUrl}" style="color:#1459d9;text-decoration:underline;">${safeUrl}</a></p>
          <p style="margin:0;font-size:12px;line-height:1.6;color:#8792a5;">&#128274; Sent securely by MAX AI for Schools. If you were not expecting this invitation, you can ignore this email.</p>
        </td></tr>
      </table>
      <p style="margin:16px 0 0;font-size:11px;color:#9aa4b4;">The MAX AI Ecosystem</p>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, text, html, inviteUrl };
}

export async function sendSchoolInvitationEmail(input: SchoolInvitationEmailInput): Promise<SchoolInvitationEmailResult> {
  if (!env.MAX_AUTH_SERVICE_TOKEN) {
    logger.warn({ invitationId: input.invitationId }, 'School invitation created but MAX Auth email service integration is not configured');
    return { status: 'not_configured', error: 'MAX_AUTH_SERVICE_NOT_CONFIGURED' };
  }

  const email = buildSchoolInvitationEmail(input);
  const endpoint = `${env.MAX_AUTH_INTERNAL_URL.replace(/\/+$/, '')}/users/${encodeURIComponent(input.invitedBySubject)}/email/send`;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-MAX-Auth-Service-Token': env.MAX_AUTH_SERVICE_TOKEN,
        'X-MAX-User-Id': input.invitedBySubject
      },
      body: JSON.stringify({
        to: input.recipientEmail,
        subject: email.subject,
        text: email.text,
        html: email.html
      }),
      signal: AbortSignal.timeout(12_000)
    });

    if (response.ok) return { status: 'sent' };

    const payload = await response.json().catch(() => ({})) as { error?: { code?: string } };
    const error = payload.error?.code || (response.status === 503 ? 'EMAIL_DELIVERY_NOT_CONFIGURED' : 'EMAIL_DELIVERY_FAILED');
    logger.error({ invitationId: input.invitationId, statusCode: response.status, code: error }, 'MAX Auth school invitation email delivery failed');
    return {
      status: response.status === 503 && error === 'EMAIL_DELIVERY_NOT_CONFIGURED' ? 'not_configured' : 'failed',
      error
    };
  } catch (error) {
    logger.error({ err: error, invitationId: input.invitationId }, 'Unable to contact MAX Auth for school invitation email');
    return { status: 'failed', error: 'MAX_AUTH_EMAIL_SERVICE_UNAVAILABLE' };
  }
}
