import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/middleware/errors.js';
import { importGithubAppPrivateKey } from '../src/services/github-app-key.js';

describe('GitHub App private key import', () => {
  function makeKey(type: 'pkcs1' | 'pkcs8') {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    return pair.privateKey.export({ type, format: 'pem' }).toString();
  }

  it('imports GitHub-downloaded PKCS#1 RSA private keys', async () => {
    const key = await importGithubAppPrivateKey(makeKey('pkcs1'));
    expect(key).toBeTruthy();
  });

  it('imports PKCS#8 RSA private keys', async () => {
    const key = await importGithubAppPrivateKey(makeKey('pkcs8'));
    expect(key).toBeTruthy();
  });

  it('normalises escaped newlines from environment variables', async () => {
    const pem = makeKey('pkcs1');
    const escaped = pem.replace(/\n/g, '\\n');
    const key = await importGithubAppPrivateKey(escaped);
    expect(key).toBeTruthy();
  });

  it('returns an actionable configuration error for unsupported PEM formats', async () => {
    await expect(importGithubAppPrivateKey('not-a-private-key')).rejects.toMatchObject({
      status: 503,
      code: 'GITHUB_APP_PRIVATE_KEY_FORMAT_INVALID'
    } satisfies Partial<ApiError>);
  });
});
