import { describe, expect, it } from 'vitest';
import { buildGmailRawMessage, parseGeneratedEmailDraft } from './gmail-composer.service.js';

describe('Gmail composer MIME builder', () => {
  it('builds a base64url RFC 2822 message with To, CC, BCC, subject and UTF-8 body', () => {
    const raw = buildGmailRawMessage({
      to: 'person@example.com, second@example.com',
      cc: 'copy@example.com',
      bcc: 'blind@example.com',
      subject: 'Partnership – MAX',
      body: 'Hello there,\n\nThis is a test message.'
    });
    const message = Buffer.from(raw, 'base64url').toString('utf8');
    expect(message).toContain('To: person@example.com, second@example.com');
    expect(message).toContain('Cc: copy@example.com');
    expect(message).toContain('Bcc: blind@example.com');
    expect(message).toContain('Subject: =?UTF-8?B?');
    expect(message).toContain('Content-Transfer-Encoding: base64');
    const encodedBody = message.split('\r\n\r\n').slice(1).join('\r\n').replace(/\r\n/g, '');
    expect(Buffer.from(encodedBody, 'base64').toString('utf8')).toBe('Hello there,\r\n\r\nThis is a test message.');
  });

  it('accepts recipients with display names', () => {
    const raw = buildGmailRawMessage({ to: 'Jane Doe <jane@example.com>', body: 'Hello' });
    const message = Buffer.from(raw, 'base64url').toString('utf8');
    expect(message).toContain('To: Jane Doe <jane@example.com>');
  });

  it('rejects missing or malformed recipients and header injection', () => {
    expect(() => buildGmailRawMessage({ to: '', body: 'Hello' })).toThrow();
    expect(() => buildGmailRawMessage({ to: 'not-an-email', body: 'Hello' })).toThrow();
    expect(() => buildGmailRawMessage({ to: 'person@example.com\r\nBcc: attacker@example.com', body: 'Hello' })).toThrow();
  });

  it('folds long base64 bodies to MIME-safe lines', () => {
    const raw = buildGmailRawMessage({ to: 'person@example.com', body: 'x'.repeat(400) });
    const message = Buffer.from(raw, 'base64url').toString('utf8');
    const encodedBody = message.split('\r\n\r\n').slice(1).join('\r\n');
    expect(encodedBody.split('\r\n').every(line => line.length <= 76)).toBe(true);
  });
});

describe('Generated email draft parser', () => {
  it('extracts a subject and body from the model draft format', () => {
    expect(parseGeneratedEmailDraft('Subject: Partnership discussion\n\nHello Alex,\n\nI would like to discuss a partnership.')).toEqual({
      subject: 'Partnership discussion',
      body: 'Hello Alex,\n\nI would like to discuss a partnership.'
    });
  });

  it('keeps the full text as the body when no subject line is present', () => {
    expect(parseGeneratedEmailDraft('Hello Alex,\n\nFollowing up on our conversation.')).toEqual({
      subject: '',
      body: 'Hello Alex,\n\nFollowing up on our conversation.'
    });
  });
});
