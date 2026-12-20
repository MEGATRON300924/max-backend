export type NodePackageManager = 'npm' | 'pnpm' | 'yarn';
export type NodeExecutionOperation = 'INSTALL' | 'BUILD' | 'TEST' | 'LINT' | 'TYPECHECK';

export function detectNodePackageManager(
  packageJson: Record<string, unknown>,
  paths: ReadonlySet<string>
): NodePackageManager {
  const lockfiles: NodePackageManager[] = [];
  if (paths.has('package-lock.json') || paths.has('npm-shrinkwrap.json')) lockfiles.push('npm');
  if (paths.has('pnpm-lock.yaml')) lockfiles.push('pnpm');
  if (paths.has('yarn.lock')) lockfiles.push('yarn');
  if (lockfiles.length > 1) throw new Error('The project contains conflicting package-manager lockfiles.');

  const declared = typeof packageJson.packageManager === 'string'
    ? packageJson.packageManager.match(/^(npm|pnpm|yarn)(?:@|$)/)?.[1]
    : undefined;
  if (typeof packageJson.packageManager === 'string' && !declared) {
    throw new Error('The packageManager field must declare npm, pnpm or yarn.');
  }
  const selected = (declared || lockfiles[0] || 'npm') as NodePackageManager;
  if (lockfiles.length && lockfiles[0] !== selected) {
    throw new Error('The packageManager field does not match the project lockfile.');
  }
  return selected;
}

export function requiredNodeScript(operation: NodeExecutionOperation): string | null {
  return operation === 'INSTALL' ? null : ({
    BUILD: 'build',
    TEST: 'test',
    LINT: 'lint',
    TYPECHECK: 'typecheck'
  } as const)[operation];
}
