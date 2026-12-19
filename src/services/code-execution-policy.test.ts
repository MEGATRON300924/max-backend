import { describe, expect, it } from 'vitest';
import { detectNodePackageManager, requiredNodeScript } from './code-execution-policy.js';

describe('MAX Code Node execution policy', () => {
  it('selects npm by default when no package manager or lockfile is declared', () => {
    expect(detectNodePackageManager({}, new Set(['package.json']))).toBe('npm');
  });

  it('detects pnpm and yarn lockfiles', () => {
    expect(detectNodePackageManager({}, new Set(['package.json', 'pnpm-lock.yaml']))).toBe('pnpm');
    expect(detectNodePackageManager({}, new Set(['package.json', 'yarn.lock']))).toBe('yarn');
  });

  it('honours a packageManager declaration when it matches the lockfile', () => {
    expect(detectNodePackageManager({ packageManager: 'pnpm@10.0.0' }, new Set(['package.json', 'pnpm-lock.yaml']))).toBe('pnpm');
  });

  it('rejects conflicting lockfiles and package manager declarations', () => {
    expect(() => detectNodePackageManager({}, new Set(['package.json', 'package-lock.json', 'yarn.lock']))).toThrow(/conflicting/);
    expect(() => detectNodePackageManager({ packageManager: 'pnpm@10.0.0' }, new Set(['package.json', 'package-lock.json']))).toThrow(/does not match/);
    expect(() => detectNodePackageManager({ packageManager: 'bun@1.0.0' }, new Set(['package.json']))).toThrow(/must declare/);
  });

  it('maps only supported fixed operations to package scripts', () => {
    expect(requiredNodeScript('INSTALL')).toBeNull();
    expect(requiredNodeScript('BUILD')).toBe('build');
    expect(requiredNodeScript('TEST')).toBe('test');
    expect(requiredNodeScript('LINT')).toBe('lint');
    expect(requiredNodeScript('TYPECHECK')).toBe('typecheck');
  });
});
