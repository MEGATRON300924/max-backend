import { describe, expect, it } from 'vitest';
import { validateExecutionOutput } from './code-execution-output.js';

describe('MAX Code execution output validation', () => {
  it('normalizes safe relative paths and accepts bounded text changes', () => {
    expect(validateExecutionOutput([{ path: './src/app.ts', content: 'export {}' }], ['old.txt'])).toEqual({
      sourceChanges: [{ path: 'src/app.ts', content: 'export {}' }],
      deletedPaths: ['old.txt']
    });
  });

  it('rejects traversal and absolute paths', () => {
    expect(() => validateExecutionOutput([{ path: '../secret', content: 'x' }], [])).toThrow(/relative path|path segment/);
    expect(() => validateExecutionOutput([{ path: '/etc/passwd', content: 'x' }], [])).toThrow(/relative path/);
  });

  it('rejects duplicate and conflicting paths', () => {
    expect(() => validateExecutionOutput([{ path: 'src/a.ts', content: 'x' }], ['src/a.ts'])).toThrow(/duplicate/);
  });

  it('enforces per-file and aggregate output limits', () => {
    expect(() => validateExecutionOutput([{ path: 'large.txt', content: 'x'.repeat(512 * 1024 + 1) }], [])).toThrow(/512 KB/);
    expect(() => validateExecutionOutput([
      { path: 'a.txt', content: 'a'.repeat(512 * 1024) },
      { path: 'b.txt', content: 'b'.repeat(512 * 1024) },
      { path: 'c.txt', content: 'c' }
    ], [])).toThrow(/1 MB/);
  });

  it('limits the number of returned paths', () => {
    const files = Array.from({ length: 51 }, (_, i) => ({ path: 'file-' + i + '.txt', content: 'x' }));
    expect(() => validateExecutionOutput(files, [])).toThrow(/50/);
  });
});
