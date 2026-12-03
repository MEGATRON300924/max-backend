import { importPKCS1, importPKCS8 } from 'jose';
import { ApiError } from '../middleware/errors.js';

/**
 * GitHub App private keys are commonly downloaded as PKCS#1 RSA PEM files.
 * Some deployments convert them to PKCS#8, so accept both formats and
 * normalise Render's escaped-newline environment-variable representation.
 */
export async function importGithubAppPrivateKey(value: string) {
  const pem = value.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();

  try {
    if (pem.startsWith('-----BEGIN RSA PRIVATE KEY-----')) {
      return await importPKCS1(pem, 'RS256');
    }
    if (pem.startsWith('-----BEGIN PRIVATE KEY-----')) {
      return await importPKCS8(pem, 'RS256');
    }
  } catch {
    throw new ApiError(503, 'GITHUB_APP_PRIVATE_KEY_INVALID', 'The configured GitHub App private key could not be parsed. Recheck the complete PEM value and its newline formatting in Render.');
  }

  throw new ApiError(503, 'GITHUB_APP_PRIVATE_KEY_FORMAT_INVALID', 'The configured GitHub App private key must be an RSA PKCS#1 or PKCS#8 PEM key.');
}
