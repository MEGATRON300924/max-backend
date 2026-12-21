import { describe, expect, it } from 'vitest';
import { buildSchoolRequestNotificationPayload } from './school-suggestion-notification.service.js';

describe('MAX Auth school request notification payload', () => {
  it('forwards school contact and verified requester details to MAX Auth', () => {
    const payload = buildSchoolRequestNotificationPayload({
      suggestionId: 'b6f8f12c-a9d2-4b5e-8e25-9a3b9a22c8f0',
      schoolName: 'Example University',
      address: 'Lagos, Nigeria',
      phone: '+2348012345678',
      schoolEmail: 'admissions@example.edu',
      explanation: 'Please contact the registrar.',
      requesterName: 'Ada Lovelace',
      requesterEmail: 'ada@example.com',
      requesterSubject: 'auth-user-123',
      submittedAt: new Date('2026-12-21T10:00:00.000Z')
    });

    expect(payload).toMatchObject({
      schoolName: 'Example University',
      address: 'Lagos, Nigeria',
      phone: '+2348012345678',
      schoolEmail: 'admissions@example.edu',
      requesterName: 'Ada Lovelace',
      requesterEmail: 'ada@example.com',
      requesterSubject: 'auth-user-123',
      submittedAt: '2026-12-21T10:00:00.000Z'
    });
    expect(payload).not.toHaveProperty('to');
  });
});
