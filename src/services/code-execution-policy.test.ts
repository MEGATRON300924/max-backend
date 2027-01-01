import { describe, expect, it } from 'vitest';
import { detectNodePackageManager, requiredNodeScript, selectNodeVerificationScripts, validatePythonProject } from './code-execution-policy.js';

describe('MAX Code Node execution policy', () => {
  it('selects npm by default and detects lockfiles', () => {
    expect(detectNodePackageManager({}, new Set(['package.json']))).toBe('npm');
    expect(detectNodePackageManager({}, new Set(['package.json', 'pnpm-lock.yaml']))).toBe('pnpm');
    expect(detectNodePackageManager({}, new Set(['package.json', 'yarn.lock']))).toBe('yarn');
  });
  it('rejects conflicting package manager metadata', () => {
    expect(() => detectNodePackageManager({}, new Set(['package.json', 'package-lock.json', 'yarn.lock']))).toThrow(/conflicting/);
    expect(() => detectNodePackageManager({ packageManager: 'pnpm@10.0.0' }, new Set(['package.json', 'package-lock.json']))).toThrow(/does not match/);
    expect(() => detectNodePackageManager({ packageManager: 'bun@1.0.0' }, new Set(['package.json']))).toThrow(/must declare/);
  });
  it('maps only fixed Node operations', () => {
    expect(requiredNodeScript('INSTALL')).toBeNull();
    expect(requiredNodeScript('BUILD')).toBe('build');
    expect(requiredNodeScript('TEST')).toBe('test');
    expect(requiredNodeScript('LINT')).toBe('lint');
    expect(requiredNodeScript('TYPECHECK')).toBe('typecheck');
    expect(requiredNodeScript('VERIFY')).toBeNull();
    expect(selectNodeVerificationScripts({ typecheck: 'tsc --noEmit', test: 'vitest run', build: 'vite build' })).toEqual(['typecheck', 'test', 'build']);
    expect(selectNodeVerificationScripts({ lint: '', test: 'vitest run' })).toEqual(['test']);
  });
});

describe('MAX Code Python execution policy', () => {
  it('accepts requirements.txt and pyproject.toml projects', () => {
    expect(validatePythonProject(['main.py', 'requirements.txt'], 'TEST')).toBe('requirements');
    expect(validatePythonProject(['pyproject.toml', 'src/app.py'], 'TEST')).toBe('pyproject');
    expect(validatePythonProject(['pyproject.toml', 'requirements.txt'], 'INSTALL')).toBe('requirements');
  });
  it('rejects projects without supported metadata and unsupported managers', () => {
    expect(() => validatePythonProject(['main.py'], 'TEST')).toThrow(/requirements.txt or pyproject.toml/);
    expect(() => validatePythonProject(['pyproject.toml', 'poetry.lock'], 'TEST')).toThrow(/Poetry/);
  });
  it('requires pyproject metadata for package builds', () => {
    expect(() => validatePythonProject(['requirements.txt'], 'BUILD')).toThrow(/BUILD requires/);
    expect(validatePythonProject(['pyproject.toml'], 'BUILD')).toBe('pyproject');
  });
});
