import { describe, expect, it } from 'vitest';
import {
  buildSchoolInvitationEmail,
  buildSchoolInvitationUrl,
  escapeSchoolInvitationHtml
} from './school-invitation-email.service.js';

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
