import { ApiError } from '../middleware/errors.js';

export type GmailComposerMessage = {
  to: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body: string;
};

function headerValue(value: string, label: string, required = false): string {
  const normalized = String(value || '').replace(/\r?\n/g, ' ').trim();
  if (required && !normalized) throw new ApiError(400, 'GMAIL_RECIPIENT_REQUIRED', label + ' is required.');
  if (/[\r\n]/.test(normalized)) throw new ApiError(400, 'GMAIL_HEADER_INVALID', label + ' contains invalid characters.');
  return normalized;
}

function recipientHeader(value: string, label: string, required = false): string {
  const normalized = headerValue(value, label, required);
  if (!normalized) return '';
  const addresses = normalized.split(',').map(item => item.trim()).filter(Boolean);
  const validAddress = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/;
  const isValidMailbox = (mailbox: string) => {
    const angleAddress = mailbox.match(/<([^<>]+)>$/);
    const address = angleAddress?.[1]?.trim() || mailbox;
    return validAddress.test(address);
  };
  if (!addresses.length || addresses.some(address => !isValidMailbox(address))) {
    throw new ApiError(400, 'GMAIL_RECIPIENT_INVALID', label + ' must contain valid email addresses separated by commas.');
  }
  return addresses.join(', ');
}

function wrapBase64(value: string): string {
  return value.match(/.{1,76}/g)?.join('\r\n') || '';
}

export function buildGmailRawMessage(input: GmailComposerMessage): string {
  const to = recipientHeader(input.to, 'To', true);
  const cc = recipientHeader(input.cc || '', 'CC');
  const bcc = recipientHeader(input.bcc || '', 'BCC');
  const subject = headerValue(input.subject || '', 'Subject');
  const encodedSubject = /^[\x20-\x7E]*$/.test(subject)
    ? subject
    : '=?UTF-8?B?' + Buffer.from(subject, 'utf8').toString('base64') + '?=';
  const headers = [
    'To: ' + to,
    ...(cc ? ['Cc: ' + cc] : []),
    ...(bcc ? ['Bcc: ' + bcc] : []),
    'Subject: ' + encodedSubject,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64'
  ];
  const body = wrapBase64(Buffer.from(String(input.body || '').replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64'));
  return Buffer.from(headers.join('\r\n') + '\r\n\r\n' + body, 'utf8').toString('base64url');
}

export function parseGeneratedEmailDraft(text: string): { subject: string; body: string } {
  const normalized = String(text || '').trim();
  const match = normalized.match(/^Subject:\s*(.*?)\r?\n\r?\n([\s\S]*)$/i);
  if (!match) return { subject: '', body: normalized };
  return { subject: match[1]?.trim() || '', body: match[2]?.trim() || '' };
}
