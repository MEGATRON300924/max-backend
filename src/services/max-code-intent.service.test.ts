import { describe, expect, it } from 'vitest';
import { isCodingIntent } from './max-code-intent.service.js';

describe('isCodingIntent', () => {
  it('keeps ordinary greetings on the general model even when Max Code is enabled', () => {
    expect(isCodingIntent('Hello MAX')).toBe(false);
    expect(isCodingIntent('Hey MAX, how are you?')).toBe(false);
  });
  it('recognizes explicit software and coding requests', () => {
    expect(isCodingIntent('Build a Next.js website for my store')).toBe(true);
    expect(isCodingIntent('Help me debug this TypeScript error')).toBe(true);
    expect(isCodingIntent('Write a Python script to rename files')).toBe(true);
  });
  it('uses code-file context for review requests', () => {
    expect(isCodingIntent('Please review this file', ['src/app.tsx'])).toBe(true);
    expect(isCodingIntent('Please review this file', ['notes.pdf'])).toBe(false);
  });
});
