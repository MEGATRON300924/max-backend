import { createPrivateKey, type KeyObject } from 'node:crypto';
import { ApiError } from '../middleware/errors.js';

/**
 * GitHub App private keys are commonly downloaded as PKCS#1 RSA PEM files.
 * Some deployments convert them to PKCS#8, so accept both formats and
 * normalise Render's escaped-newline environment-variable representation.
 * Node's createPrivateKey parses both PEM encodings into a KeyObject that
 * jose can use directly when signing the App JWT.
 */
export function importGithubAppPrivateKey(value: string): KeyObject {
  const pem = value.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();

  try {
    const key = createPrivateKey({ key: pem, format: 'pem' });
    if (key.asymmetricKeyType !== 'rsa') {
      throw new Error('GitHub App keys must use RSA');
    }
    return key;
  } catch {
    throw new ApiError(503, 'GITHUB_APP_PRIVATE_KEY_INVALID', 'The configured GitHub App private key could not be parsed. Confirm it is a complete RSA PEM key and that its newline formatting is preserved in Render.');
  }
}
