import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/middleware/errors.js';
import { importGithubAppPrivateKey } from '../src/services/github-app-key.js';

describe('GitHub App private key import', () => {
  function makePkcs1Key() {
    return generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
      .export({ type: 'pkcs1', format: 'pem' }).toString();
  }

  function makePkcs8Key() {
    return generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
      .export({ type: 'pkcs8', format: 'pem' }).toString();
  }

  it('imports GitHub-downloaded PKCS#1 RSA private keys', async () => {
    const key = await importGithubAppPrivateKey(makePkcs1Key());
    expect(key).toBeTruthy();
  });

  it('imports PKCS#8 RSA private keys', async () => {
    const key = await importGithubAppPrivateKey(makePkcs8Key());
    expect(key).toBeTruthy();
  });

  it('normalises escaped newlines from environment variables', async () => {
    const pem = makePkcs1Key();
    const escaped = pem.replace(/\n/g, '\\n');
    const key = await importGithubAppPrivateKey(escaped);
    expect(key).toBeTruthy();
  });

  it('returns an actionable configuration error for unsupported PEM formats', () => {
    expect(() => importGithubAppPrivateKey('not-a-private-key')).toThrow(
      expect.objectContaining({
        status: 503,
        code: 'GITHUB_APP_PRIVATE_KEY_INVALID'
      } satisfies Partial<ApiError>)
    );
  });
});
