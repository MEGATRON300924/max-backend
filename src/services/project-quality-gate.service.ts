import path from 'node:path';
import { builtinModules } from 'node:module';
import { detectNodePackageManager } from './code-execution-policy.js';

export type ProjectQualityStatus = 'PASS' | 'WARN' | 'FAIL' | 'NOT_RUN';
export type ProjectQualityCheck = {
  id: string;
  label: string;
  status: ProjectQualityStatus;
  weight: number;
  message: string;
};

export type ProjectQualityReport = {
  version: 1;
  score: number | null;
  scoreLabel: 'static checks only';
  coveragePercent: number;
  status: 'STATIC_PASS' | 'NEEDS_REVIEW' | 'BLOCKED';
  checks: ProjectQualityCheck[];
  runtimeVerification: {
    status: 'NOT_RUN' | 'DISABLED_BY_SETTING' | 'BLOCKED_BY_PERMISSION' | 'WORKER_UNAVAILABLE' | 'NOT_APPLICABLE' | 'PASSED' | 'FAILED' | 'TIMED_OUT';
    reason: string;
  };
  selfCorrection: {
    enabled: boolean;
    attempted: boolean;
    outcome: 'NOT_NEEDED' | 'RESOLVED' | 'UNRESOLVED' | 'FAILED';
  };
  generatedFileCount: number;
};

type ProjectFileInput = { path: string; content: string };

const BUILTINS = new Set([...builtinModules, ...builtinModules.map(name => name.replace(/^node:/, ''))]);
const RESOLVE_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.html', '.css', '.scss', '.vue', '.svelte', '.d.ts'];
const CHECK_WEIGHTS = { json: 20, imports: 25, packageManager: 15, dependencies: 15, secrets: 15, projectShape: 10 } as const;

function packageName(specifier: string) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0] || '';
}

function collectImportSpecifiers(content: string) {
  const found = new Set<string>();
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?[^;\n]*?\sfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      if (match[1]) found.add(match[1]);
    }
  }
  return [...found];
}

function resolvesLocalImport(importer: string, specifier: string, knownPaths: Set<string>) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  const candidates = [base, ...RESOLVE_EXTENSIONS.map(extension => base + extension)];
  if (/\.m?js$/i.test(base)) candidates.push(base.replace(/\.m?js$/i, extension => extension.toLowerCase() === '.mjs' ? '.mts' : '.ts'));
  if (/\.cjs$/i.test(base)) candidates.push(base.replace(/\.cjs$/i, '.cts'));
  for (const candidate of [...candidates]) {
    for (const extension of RESOLVE_EXTENSIONS.slice(1)) candidates.push(path.posix.join(candidate, 'index' + extension));
  }
  return candidates.some(candidate => knownPaths.has(candidate));
}

function check(status: ProjectQualityStatus, id: string, label: string, weight: number, message: string): ProjectQualityCheck {
  return { id, label, status, weight, message };
}

export function evaluateProjectQuality(files: ProjectFileInput[], changedPaths: string[] = files.map(file => file.path)): ProjectQualityReport {
  const changed = new Set(changedPaths);
  const changedFiles = files.filter(file => changed.has(file.path));
  const knownPaths = new Set(files.map(file => file.path));
  const byPath = new Map(files.map(file => [file.path, file]));
  const checks: ProjectQualityCheck[] = [];

  const jsonFiles = changedFiles.filter(file => file.path.toLowerCase().endsWith('.json'));
  let jsonError: string | null = null;
  for (const file of jsonFiles) {
    try {
      const parsed: unknown = JSON.parse(file.content);
      if (file.path === 'package.json' && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
        jsonError = 'The root package.json must contain a JSON object.';
        break;
      }
    } catch {
      jsonError = 'Invalid JSON in ' + file.path + '.';
      break;
    }
  }
  checks.push(check(jsonError ? 'FAIL' : 'PASS', 'json-validity', 'JSON validity', CHECK_WEIGHTS.json, jsonError || (jsonFiles.length ? 'All changed JSON files parse successfully.' : 'No changed JSON files required parsing.')));

  const unresolved: string[] = [];
  for (const file of changedFiles) {
    if (!/\.(?:[cm]?[jt]sx?|vue|svelte)$/.test(file.path)) continue;
    for (const specifier of collectImportSpecifiers(file.content)) {
      if (specifier.startsWith('.') && !resolvesLocalImport(file.path, specifier, knownPaths)) {
        unresolved.push(file.path + ' → ' + specifier);
      }
    }
  }
  checks.push(check(unresolved.length ? 'FAIL' : 'PASS', 'local-imports', 'Local import resolution', CHECK_WEIGHTS.imports,
    unresolved.length ? 'Unresolved relative imports: ' + unresolved.slice(0, 8).join('; ') : 'All detected relative imports in changed source files resolve to project files.'));

  const packageFile = byPath.get('package.json');
  let packageJson: Record<string, unknown> | null = null;
  if (packageFile) {
    try {
      const parsed = JSON.parse(packageFile.content);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) packageJson = parsed as Record<string, unknown>;
    } catch { /* Reported by JSON validity check. */ }
  }

  if (packageJson) {
    try {
      detectNodePackageManager(packageJson, new Set(files.map(file => file.path)));
      checks.push(check('PASS', 'package-manager', 'Package manager consistency', CHECK_WEIGHTS.packageManager, 'Package manager metadata and lockfiles are consistent.'));
    } catch (error) {
      checks.push(check('FAIL', 'package-manager', 'Package manager consistency', CHECK_WEIGHTS.packageManager,
        error instanceof Error ? error.message : 'Package manager metadata is inconsistent.'));
    }

    const declared = new Set<string>();
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const value = packageJson[field];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const name of Object.keys(value as Record<string, unknown>)) declared.add(name);
      }
    }
    const undeclared = new Set<string>();
    for (const file of changedFiles) {
      if (!/\.(?:[cm]?[jt]sx?)$/.test(file.path)) continue;
      for (const specifier of collectImportSpecifiers(file.content)) {
        if (specifier.startsWith('.') || specifier.startsWith('@/') || specifier.startsWith('~/') || specifier.startsWith('#') || specifier.startsWith('node:')) continue;
        const name = packageName(specifier);
        if (!name || BUILTINS.has(name) || declared.has(name) || name === packageJson.name) continue;
        undeclared.add(name);
      }
    }
    checks.push(check(undeclared.size ? 'WARN' : 'PASS', 'declared-dependencies', 'Imported dependency declarations', CHECK_WEIGHTS.dependencies,
      undeclared.size ? 'Imports not declared in package.json: ' + [...undeclared].slice(0, 10).join(', ') : 'Detected external imports are declared or are Node.js built-ins.'));
  } else {
    checks.push(check('NOT_RUN', 'package-manager', 'Package manager consistency', CHECK_WEIGHTS.packageManager, 'No root package.json was provided.'));
    checks.push(check('NOT_RUN', 'declared-dependencies', 'Imported dependency declarations', CHECK_WEIGHTS.dependencies, 'No root package.json was provided.'));
  }

  const secretPatterns = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\bAIza[0-9A-Za-z_-]{30,}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
    /\bsk-[A-Za-z0-9]{24,}\b/
  ];
  const secretFile = changedFiles.find(file => secretPatterns.some(pattern => pattern.test(file.content)));
  checks.push(check(secretFile ? 'FAIL' : 'PASS', 'secret-scan', 'High-confidence secret scan', CHECK_WEIGHTS.secrets,
    secretFile ? 'A private-key or credential-shaped value was detected in ' + secretFile.path + '. Remove it and use an environment variable.' : 'No high-confidence private-key or API-token patterns were detected in changed files.'));

  const hasPackage = knownPaths.has('package.json');
  const hasHtmlEntry = knownPaths.has('index.html');
  const hasNextEntry = ['app/page.tsx', 'app/page.jsx', 'src/app/page.tsx', 'src/app/page.jsx', 'pages/index.tsx', 'pages/index.jsx', 'src/pages/index.tsx'].some(file => knownPaths.has(file));
  const hasViteConfig = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs'].some(file => knownPaths.has(file));
  const shapeOk = hasPackage ? (hasHtmlEntry || hasNextEntry || hasViteConfig || knownPaths.has('src/main.tsx') || knownPaths.has('src/main.jsx') || knownPaths.has('src/index.tsx') || knownPaths.has('src/index.jsx')) : hasHtmlEntry;
  checks.push(check(shapeOk ? 'PASS' : 'WARN', 'project-entrypoint', 'Recognisable application entry point', CHECK_WEIGHTS.projectShape,
    shapeOk ? 'A conventional application entry point or framework configuration is present.' : 'No conventional root entry point was detected; verify the framework-specific startup configuration.'));

  const applicable = checks.filter(item => item.status !== 'NOT_RUN');
  const totalWeight = checks.reduce((sum, item) => sum + item.weight, 0);
  const applicableWeight = applicable.reduce((sum, item) => sum + item.weight, 0);
  const earned = applicable.reduce((sum, item) => sum + item.weight * (item.status === 'PASS' ? 1 : item.status === 'WARN' ? 0.5 : 0), 0);
  const failures = applicable.filter(item => item.status === 'FAIL').length;
  const warnings = applicable.filter(item => item.status === 'WARN').length;

  return {
    version: 1,
    score: applicableWeight ? Math.round((earned / applicableWeight) * 100) : null,
    scoreLabel: 'static checks only',
    coveragePercent: totalWeight ? Math.round((applicableWeight / totalWeight) * 100) : 0,
    status: failures ? 'BLOCKED' : warnings ? 'NEEDS_REVIEW' : 'STATIC_PASS',
    checks,
    runtimeVerification: {
      status: 'NOT_RUN',
      reason: 'Runtime tests, linting, type checking and production builds require the separately configured isolated execution worker.'
    },
    selfCorrection: { enabled: false, attempted: false, outcome: 'NOT_NEEDED' },
    generatedFileCount: changedFiles.length
  };
}

export function addRuntimeVerificationReason(
  report: ProjectQualityReport,
  settings: Record<string, unknown>,
  executionWorkerAvailable: boolean
): ProjectQualityReport {
  if (settings.testBeforeCompletion === false) {
    report.runtimeVerification = { status: 'DISABLED_BY_SETTING', reason: 'Test-before-completion is disabled in this project Control Center configuration.' };
  } else if (settings.allowTerminalCommands !== true) {
    report.runtimeVerification = { status: 'BLOCKED_BY_PERMISSION', reason: 'Terminal execution is not permitted by the current Control Center settings. Static checks were still performed.' };
  } else if (!executionWorkerAvailable) {
    report.runtimeVerification = { status: 'WORKER_UNAVAILABLE', reason: 'The isolated execution worker is not currently connected to the project-generation pipeline. Runtime checks were not run.' };
  }
  return report;
}
