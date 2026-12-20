import { ApiError } from '../middleware/errors.js';

export const MAX_EXECUTION_OUTPUT_FILE_BYTES = 512 * 1024;
export const MAX_EXECUTION_OUTPUT_TOTAL_BYTES = 1024 * 1024;
export const MAX_EXECUTION_OUTPUT_FILES = 50;

export type ExecutionOutputFile = { path: string; content: string };

export function normalizeExecutionOutputPath(value: string) {
  const path = value.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!path || path.length > 240 || path.startsWith('/') || /^[a-z]:/i.test(path)) {
    throw new ApiError(400, 'CODE_EXECUTION_OUTPUT_PATH_INVALID', 'Execution output contains an invalid relative path.');
  }
  const parts = path.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part.length > 100 || /[\u0000-\u001f<>:"|?*]/.test(part))) {
    throw new ApiError(400, 'CODE_EXECUTION_OUTPUT_PATH_INVALID', 'Execution output contains an unsupported path segment.');
  }
  return parts.join('/');
}

export function mimeTypeForExecutionPath(path: string) {
  const extension = path.split('.').pop()?.toLowerCase();
  const types: Record<string, string> = {
    html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript',
    mjs: 'text/javascript', cjs: 'text/javascript', ts: 'text/typescript',
    tsx: 'text/typescript', jsx: 'text/javascript', json: 'application/json',
    svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', txt: 'text/plain', md: 'text/markdown', xml: 'application/xml',
    yaml: 'text/yaml', yml: 'text/yaml'
  };
  return types[extension || ''] || 'text/plain';
}

export function validateExecutionOutput(sourceChanges: ExecutionOutputFile[], deletedPaths: string[]) {
  if (sourceChanges.length > MAX_EXECUTION_OUTPUT_FILES || deletedPaths.length > MAX_EXECUTION_OUTPUT_FILES) {
    throw new ApiError(413, 'CODE_EXECUTION_OUTPUT_FILE_LIMIT', 'An execution may return at most 50 changed or deleted files.');
  }
  const normalizedChanges = sourceChanges.map(file => ({
    path: normalizeExecutionOutputPath(file.path),
    content: file.content
  }));
  const normalizedDeletes = deletedPaths.map(normalizeExecutionOutputPath);
  const paths = [...normalizedChanges.map(file => file.path), ...normalizedDeletes];
  if (new Set(paths).size !== paths.length) {
    throw new ApiError(400, 'CODE_EXECUTION_OUTPUT_PATH_DUPLICATE', 'Execution output contains duplicate or conflicting file paths.');
  }
  let totalBytes = 0;
  for (const file of normalizedChanges) {
    const bytes = Buffer.byteLength(file.content, 'utf8');
    if (bytes > MAX_EXECUTION_OUTPUT_FILE_BYTES) {
      throw new ApiError(413, 'CODE_EXECUTION_OUTPUT_FILE_TOO_LARGE', 'Each returned project file must be 512 KB or smaller.');
    }
    totalBytes += bytes;
  }
  if (totalBytes > MAX_EXECUTION_OUTPUT_TOTAL_BYTES) {
    throw new ApiError(413, 'CODE_EXECUTION_OUTPUT_TOO_LARGE', 'An execution may return at most 1 MB of changed source files.');
  }
  return { sourceChanges: normalizedChanges, deletedPaths: normalizedDeletes };
}
