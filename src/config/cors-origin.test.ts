import { describe, expect, it } from 'vitest';
import { isAllowedCorsOrigin } from './env.js';

describe('MAX application CORS origins', () => {
  it('allows the canonical MAX Chat application origin', () => {
    expect(isAllowedCorsOrigin('https://chat.max-ai.name.ng')).toBe(true);
  });

  it('allows stable and deployment-specific MAX Chat Vercel URLs', () => {
    expect(isAllowedCorsOrigin('https://max-chat-megatron300924s-projects.vercel.app')).toBe(true);
    expect(isAllowedCorsOrigin('https://max-chat-git-main-megatron300924s-projects.vercel.app')).toBe(true);
    expect(isAllowedCorsOrigin('https://max-chat-i6fs0x86b-megatron300924s-projects.vercel.app')).toBe(true);
  });

  it('rejects unrelated Vercel projects and unsafe origins', () => {
    expect(isAllowedCorsOrigin('https://other-app-megatron300924s-projects.vercel.app')).toBe(false);
    expect(isAllowedCorsOrigin('https://max-chat.attacker.example')).toBe(false);
    expect(isAllowedCorsOrigin('http://max-chat-megatron300924s-projects.vercel.app')).toBe(false);
    expect(isAllowedCorsOrigin(undefined)).toBe(false);
  });
});
