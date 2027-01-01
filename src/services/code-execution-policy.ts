export type NodePackageManager = 'npm' | 'pnpm' | 'yarn';
export type NodeExecutionOperation = 'INSTALL' | 'BUILD' | 'TEST' | 'LINT' | 'TYPECHECK' | 'VERIFY';
export type CodeExecutionOperation = NodeExecutionOperation;

export function detectNodePackageManager(packageJson: Record<string, unknown>, paths: ReadonlySet<string>): NodePackageManager {
  const lockfiles: NodePackageManager[] = [];
  if (paths.has('package-lock.json') || paths.has('npm-shrinkwrap.json')) lockfiles.push('npm');
  if (paths.has('pnpm-lock.yaml')) lockfiles.push('pnpm');
  if (paths.has('yarn.lock')) lockfiles.push('yarn');
  if (lockfiles.length > 1) throw new Error('The project contains conflicting package-manager lockfiles.');
  const declared = typeof packageJson.packageManager === 'string' ? packageJson.packageManager.match(/^(npm|pnpm|yarn)(?:@|$)/)?.[1] : undefined;
  if (typeof packageJson.packageManager === 'string' && !declared) throw new Error('The packageManager field must declare npm, pnpm or yarn.');
  const selected = (declared || lockfiles[0] || 'npm') as NodePackageManager;
  if (lockfiles.length && lockfiles[0] !== selected) throw new Error('The packageManager field does not match the project lockfile.');
  return selected;
}

export function selectNodeVerificationScripts(scripts: Record<string, unknown>): Array<'typecheck' | 'lint' | 'test' | 'build'> {
  return (['typecheck', 'lint', 'test', 'build'] as const).filter(name => typeof scripts[name] === 'string' && String(scripts[name]).trim().length > 0);
}

export function requiredNodeScript(operation: NodeExecutionOperation): string | null {
  return operation === 'INSTALL' || operation === 'VERIFY' ? null : ({ BUILD: 'build', TEST: 'test', LINT: 'lint', TYPECHECK: 'typecheck' } as const)[operation];
}

export function validatePythonProject(paths: readonly string[], operation: CodeExecutionOperation): 'requirements' | 'pyproject' {
  const pathSet = new Set(paths);
  const hasRequirements = pathSet.has('requirements.txt');
  const hasPyproject = pathSet.has('pyproject.toml');
  if (!hasRequirements && !hasPyproject) throw new Error('A root requirements.txt or pyproject.toml is required for Python execution.');
  if (hasRequirements && hasPyproject) {
    // Both are allowed; requirements are installed first, then the project metadata.
  }
  if (pathSet.has('Pipfile') || pathSet.has('Pipfile.lock') || pathSet.has('poetry.lock')) {
    throw new Error('Pipenv and Poetry projects are not supported by the initial Python runtime.');
  }
  if (operation === 'BUILD' && !hasPyproject) throw new Error('Python BUILD requires a root pyproject.toml with build-system configuration.');
  return hasRequirements ? 'requirements' : 'pyproject';
}
