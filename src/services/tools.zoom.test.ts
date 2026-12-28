import { describe, expect, it } from 'vitest';
import { getGeminiTools, validateToolInput } from './tools.service.js';

describe('Zoom tools', () => {
  it('exposes meeting and recording tools', () => {
    const names = getGeminiTools().map((tool) => tool.name);
    for (const name of ['zoom_me', 'zoom_meetings_list', 'zoom_meeting_get', 'zoom_recordings_list', 'zoom_transcript_get']) expect(names).toContain(name);
  });
  it('requires confirmation for meeting creation, changes and cancellation', () => {
    const tools = getGeminiTools();
    for (const name of ['zoom_meeting_create', 'zoom_meeting_update', 'zoom_meeting_cancel']) expect(tools.find((tool) => tool.name === name)?.requiresConfirmation).toBe(true);
  });
  it('validates explicit ISO date-times and IANA timezone fields', () => {
    expect(validateToolInput('zoom.meeting.create', { topic: 'Client review', startTime: '2027-01-05T10:00:00+01:00', duration: 45, timezone: 'Africa/Lagos' })).toMatchObject({ topic: 'Client review', duration: 45, timezone: 'Africa/Lagos' });
    expect(() => validateToolInput('zoom.meeting.create', { topic: 'Review', startTime: 'tomorrow' })).toThrow();
  });
  it('rejects malformed meeting IDs and empty updates', () => {
    expect(() => validateToolInput('zoom.meeting.get', { meetingId: '' })).toThrow();
    expect(() => validateToolInput('zoom.meeting.update', { meetingId: '123456789' })).toThrow();
  });
  it('validates bounded recording date ranges', () => {
    expect(validateToolInput('zoom.recordings.list', { from: '2027-01-01', to: '2027-01-31' })).toMatchObject({ from: '2027-01-01', to: '2027-01-31' });
    expect(() => validateToolInput('zoom.recordings.list', { from: '2027-02-01', to: '2027-01-01' })).toThrow();
  });
  it('accepts Zoom as an OAuth connection provider', () => {
    expect(validateToolInput('integrations.connect', { provider: 'zoom' })).toEqual({ provider: 'zoom' });
  });
  it('does not expose Zoom account data in family conversations', () => {
    expect(getGeminiTools('family').some((tool) => tool.name.startsWith('zoom_'))).toBe(false);
  });
});
