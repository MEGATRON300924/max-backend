import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/env.js', () => ({
  env: {
    MAX_AUTH_SERVICE_TOKEN: 'test-service-token',
    MAX_AUTH_INTERNAL_URL: 'https://auth.max-ai.name.ng/api/v1/internal'
  }
}));
vi.mock('../config/logger.js', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import {
  buildSchoolInvitationEmail,
  buildSchoolInvitationUrl,
  escapeSchoolInvitationHtml,
  sendSchoolInvitationEmail
} from './school-invitation-email.service.js';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('school invitation email template', () => {
  const input = {
    schoolName: 'The Tron Forge <Academy> & Friends',
    intendedRole: 'TEACHER' as const,
    token: 'safe-test-token_123',
    expiresAt: new Date('2027-01-01T12:00:00.000Z')
  };

  it('escapes user-controlled school names in HTML', () => {
    const email = buildSchoolInvitationEmail(input);
    expect(email.html).toContain('The Tron Forge &lt;Academy&gt; &amp; Friends');
    expect(email.html).not.toContain('<Academy>');
    expect(escapeSchoolInvitationHtml("St John's")).toBe('St John&#39;s');
  });

  it('creates a fixed MAX Schools invitation URL', () => {
    expect(buildSchoolInvitationUrl(input.token)).toBe(
      'https://schools.max-ai.name.ng/join/safe-test-token_123?type=invitation'
    );
  });

  it('includes a branded HTML CTA and a plain-text fallback', () => {
    const email = buildSchoolInvitationEmail(input);
    expect(email.subject).toContain('The Tron Forge <Academy> & Friends');
    expect(email.html).toContain('MAX AI');
    expect(email.html).toContain('Accept invitation');
    expect(email.html).toContain('&#127891;');
    expect(email.text).toContain(email.inviteUrl);
    expect(email.text).toContain('Teacher');
    expect(email.inviteUrl).toContain('type=invitation');
  });

  it('supports every school invitation role', () => {
    for (const role of ['ADMIN', 'TEACHER', 'STUDENT', 'STAFF', 'PARENT'] as const) {
      const email = buildSchoolInvitationEmail({ ...input, intendedRole: role });
      expect(email.html).toContain('invitation');
      expect(email.text.length).toBeGreaterThan(40);
    }
  });
});


describe('school invitation email delivery', () => {
  it('dispatches branded HTML through the trusted MAX Auth mail endpoint', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    const result = await sendSchoolInvitationEmail({
      invitationId: 'invitation-1',
      invitedBySubject: 'max-user-subject',
      recipientEmail: 'teacher@example.com',
      schoolName: 'Test School',
      intendedRole: 'TEACHER',
      token: 'secure-token',
      expiresAt: new Date('2027-01-01T12:00:00.000Z')
    });

    expect(result).toEqual({ status: 'sent' });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://auth.max-ai.name.ng/api/v1/internal/users/max-user-subject/email/send');
    expect(request.headers).toMatchObject({
      'X-MAX-Auth-Service-Token': 'test-service-token',
      'X-MAX-User-Id': 'max-user-subject'
    });
    const payload = JSON.parse(String(request.body));
    expect(payload.to).toBe('teacher@example.com');
    expect(payload.html).toContain('Accept invitation');
    expect(payload.text).toContain('https://schools.max-ai.name.ng/join/secure-token?type=invitation');
  });

  it('reports an unconfigured mail provider instead of claiming delivery', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'EMAIL_DELIVERY_NOT_CONFIGURED' }
    }), { status: 503 }));
    const result = await sendSchoolInvitationEmail({
      invitationId: 'invitation-2',
      invitedBySubject: 'max-user-subject',
      recipientEmail: 'student@example.com',
      schoolName: 'Test School',
      intendedRole: 'STUDENT',
      token: 'secure-token',
      expiresAt: new Date('2027-01-01T12:00:00.000Z')
    });
    expect(result).toEqual({ status: 'not_configured', error: 'EMAIL_DELIVERY_NOT_CONFIGURED' });
  });
});
