import { describe, expect, it } from 'vitest';
import { addRuntimeVerificationReason, evaluateProjectQuality } from './project-quality-gate.service.js';

describe('MAX Code project quality gate', () => {
  it('passes valid JSON, local imports, package metadata and a conventional app entry point', () => {
    const files = [
      { path: 'package.json', content: JSON.stringify({ name: 'demo', scripts: { build: 'vite build' }, dependencies: { react: '^19.0.0', vite: '^6.0.0' } }) },
      { path: 'package-lock.json', content: '{}' },
      { path: 'index.html', content: '<div id="root"></div>' },
      { path: 'src/main.tsx', content: "import React from 'react'; import { App } from './App';" },
      { path: 'src/App.tsx', content: 'export function App() { return null; }' }
    ];
    const report = evaluateProjectQuality(files, ['package.json', 'src/main.tsx', 'src/App.tsx', 'index.html']);
    expect(report.status).toBe('STATIC_PASS');
    expect(report.score).toBe(100);
    expect(report.checks.find(item => item.id === 'local-imports')?.status).toBe('PASS');
  });

  it('detects invalid JSON and unresolved relative imports', () => {
    const report = evaluateProjectQuality([
      { path: 'package.json', content: '{ invalid' },
      { path: 'index.html', content: '<main></main>' },
      { path: 'src/main.ts', content: "import { missing } from './not-here';" }
    ], ['package.json', 'src/main.ts']);
    expect(report.status).toBe('BLOCKED');
    expect(report.checks.find(item => item.id === 'json-validity')?.status).toBe('FAIL');
    expect(report.checks.find(item => item.id === 'local-imports')?.status).toBe('FAIL');
  });

  it('warns about undeclared external packages without assuming they are safe to install', () => {
    const report = evaluateProjectQuality([
      { path: 'package.json', content: JSON.stringify({ name: 'demo', dependencies: {} }) },
      { path: 'index.html', content: '<main></main>' },
      { path: 'src/main.js', content: "import React from 'react';" }
    ], ['src/main.js']);
    expect(report.checks.find(item => item.id === 'declared-dependencies')?.status).toBe('WARN');
  });

  it('detects high-confidence credentials in newly generated files', () => {
    const report = evaluateProjectQuality([
      { path: 'package.json', content: JSON.stringify({ name: 'demo' }) },
      { path: 'index.html', content: '<main></main>' },
      { path: '.env', content: 'PRIVATE_KEY=-----BEGIN RSA PRIVATE KEY-----' }
    ], ['.env']);
    expect(report.status).toBe('BLOCKED');
    expect(report.checks.find(item => item.id === 'secret-scan')?.status).toBe('FAIL');
  });

  it('does not report existing untouched files as generated secrets', () => {
    const report = evaluateProjectQuality([
      { path: 'package.json', content: JSON.stringify({ name: 'demo' }) },
      { path: 'index.html', content: '<main></main>' },
      { path: '.env.example', content: 'API_KEY=replace-me' }
    ], ['index.html']);
    expect(report.checks.find(item => item.id === 'secret-scan')?.status).toBe('PASS');
  });

  it('reports when runtime checks are blocked by Control Center permissions', () => {
    const report = evaluateProjectQuality([{ path: 'index.html', content: '<main></main>' }]);
    const updated = addRuntimeVerificationReason(report, { testBeforeCompletion: true, allowTerminalCommands: false }, false);
    expect(updated.runtimeVerification.status).toBe('BLOCKED_BY_PERMISSION');
  });

  it('reports disabled runtime checks honestly', () => {
    const report = evaluateProjectQuality([{ path: 'index.html', content: '<main></main>' }]);
    const updated = addRuntimeVerificationReason(report, { testBeforeCompletion: false }, false);
    expect(updated.runtimeVerification.status).toBe('DISABLED_BY_SETTING');
  });
});
