import { describe, expect, it } from 'vitest';
import { extractDocumentText } from './document-intelligence.service.js';

describe('MAX Document Intelligence extraction', () => {
  it('extracts plain text with line references', () => {
    const r = extractDocumentText('notes.txt', 'text/plain', Buffer.from('First\nSecond'));
    expect(r.text).toContain('notes.txt — line 2');
    expect(r.segments).toHaveLength(2);
  });
  it('parses CSV quoted commas and escaped quotes', () => {
    const r = extractDocumentText('data.csv', 'text/csv', Buffer.from('Name,Note\nAda,"Works, carefully"\n"Sam ""S"","Hello"'));
    expect(r.text).toContain('Works, carefully');
    expect(r.text).toContain('Sam "S"');
  });
  it('pretty-prints valid JSON and rejects malformed JSON', () => {
    expect(extractDocumentText('data.json', 'application/json', Buffer.from('{"ok":true}')).text).toContain('"ok": true');
    expect(() => extractDocumentText('bad.json', 'application/json', Buffer.from('{oops'))).toThrow('Malformed JSON');
  });
  it('removes executable HTML content', () => {
    const r = extractDocumentText('page.html', 'text/html', Buffer.from('<h1>Title</h1><script>secret()</script><p>Visible</p>'));
    expect(r.text).toContain('Visible'); expect(r.text).not.toContain('secret');
  });
  it('requires multimodal handling for PDFs and rejects unknown binaries', () => {
    expect(() => extractDocumentText('scan.pdf', 'application/pdf', Buffer.from('%PDF'))).toThrow('multimodal');
    expect(() => extractDocumentText('file.bin', 'application/octet-stream', Buffer.from([0, 0, 0]))).toThrow('Supported formats');
  });
  it('enforces input and extraction limits', () => {
    expect(() => extractDocumentText('large.txt', 'text/plain', Buffer.alloc(10 * 1024 * 1024 + 1))).toThrow('10 MB');
    expect(extractDocumentText('long.txt', 'text/plain', Buffer.from('x\n'.repeat(100000))).truncated).toBe(true);
  });
});
