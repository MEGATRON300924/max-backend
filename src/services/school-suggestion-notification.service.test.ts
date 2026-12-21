import { describe, expect, it } from 'vitest';
import { escapeEmailHtml } from './school-suggestion-notification.service.js';

describe('school suggestion email formatting', () => {
  it('escapes untrusted school details before inserting them into HTML', () => {
    expect(escapeEmailHtml('<Nile & "Sons">')).toBe('&lt;Nile &amp; &quot;Sons&quot;&gt;');
  });

  it('escapes apostrophes', () => {
    expect(escapeEmailHtml("St John's")).toBe('St John&#39;s');
  });
});
