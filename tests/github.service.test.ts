import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/env.js', () => ({
  env: {
    GITHUB_APP_ID: '',
    GITHUB_APP_PRIVATE_KEY: '',
    GITHUB_APP_INSTALLATION_ID: '',
    GITHUB_ALLOWED_AUTH_SUBJECTS: '',
    GITHUB_ALLOWED_OWNERS: ''
  }
}));

import { classifyGithubAppAuthFailure } from '../src/services/github.service.js';

describe('GitHub App authentication failure classification', () => {
  it('identifies invalid App credentials', () => {
    expect(classifyGithubAppAuthFailure(401, 'Bad credentials')).toBe('GITHUB_APP_CREDENTIALS_INVALID');
  });

  it('identifies a missing installation separately', () => {
    expect(classifyGithubAppAuthFailure(404, 'Not Found')).toBe('GITHUB_INSTALLATION_NOT_FOUND');
  });

  it('does not mislabel permission failures as rate limits', () => {
    expect(classifyGithubAppAuthFailure(403, 'Resource not accessible by integration', '42')).toBe('GITHUB_APP_FORBIDDEN');
  });

  it('detects primary and secondary rate limits', () => {
    expect(classifyGithubAppAuthFailure(403, 'API rate limit exceeded', '0')).toBe('GITHUB_RATE_LIMITED');
    expect(classifyGithubAppAuthFailure(429, 'Too Many Requests', '10')).toBe('GITHUB_RATE_LIMITED');
    expect(classifyGithubAppAuthFailure(403, 'You have exceeded a secondary rate limit')).toBe('GITHUB_RATE_LIMITED');
  });
});
