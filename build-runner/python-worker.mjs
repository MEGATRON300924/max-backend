import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const apiBase = String(process.env.MAX_CODE_EXECUTION_API_URL || '').replace(/\/$/, '');
const token = process.env.MAX_CODE_EXECUTION_WORKER_TOKEN || '';
const workerId = process.env.MAX_CODE_EXECUTION_WORKER_ID || 'python-worker-01';
const dockerNetwork = process.env.MAX_CODE_EXECUTION_DOCKER_NETWORK || '';
const image = process.env.MAX_CODE_EXECUTION_PYTHON_IMAGE || '';
const root = process.env.MAX_CODE_EXECUTION_WORK_ROOT || '/var/lib/max-code-execution';
const pollMs = Math.max(1500, Number(process.env.MAX_CODE_EXECUTION_POLL_MS || 3000));
const memory = process.env.MAX_CODE_EXECUTION_MEMORY || '2g';
const cpus = process.env.MAX_CODE_EXECUTION_CPUS || '2';
const maxLogChars = 1800;

if (!apiBase.startsWith('https://') || token.length < 32) {
  throw new Error('A HTTPS MAX_CODE_EXECUTION_API_URL and 32+ character worker token are required.');
}
if (!dockerNetwork || ['bridge', 'host', 'none'].includes(dockerNetwork)) {
  throw new Error('MAX_CODE_EXECUTION_DOCKER_NETWORK must name a dedicated restricted-egress Docker network.');
}
if (!image.includes('@sha256:')) {
  throw new Error('MAX_CODE_EXECUTION_PYTHON_IMAGE must be pinned by digest (image@sha256:...).');
}
if (process.env.MAX_CODE_EXECUTION_EGRESS_RESTRICTED !== 'true') {
  throw new Error('Generic execution worker refused to start: restricted dependency-proxy egress has not been asserted for Python.');
}

const baseHeaders = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  'X-MAX-Code-Execution-Worker-Token': token,
  'X-MAX-Code-Execution-Worker-Id': workerId
};

async function api(pathname, options = {}, leaseToken) {
  const response = await fetch(apiBase + pathname, {
    ...options,
    headers: {
      ...baseHeaders,
      ...(leaseToken ? { 'X-MAX-Code-Execution-Lease-Token': leaseToken } : {}),
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(30000)
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || `MAX Backend request failed (${response.status}).`);
  return payload?.data ?? payload;
}

function safeRelativePath(value) {
  const normalized = String(value || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) throw new Error('Invalid source path.');
  const parts = normalized.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part))) throw new Error('Invalid source path.');
  return parts.join('/');
}

async function writeSource(directory, source) {
  if (!Array.isArray(source) || !source.length || source.length > 100) throw new Error('Invalid project source snapshot.');
  let totalBytes = 0;
  for (const file of source) {
    const relative = safeRelativePath(file.path);
    const content = String(file.content ?? '');
    totalBytes += Buffer.byteLength(content, 'utf8');
    if (totalBytes > 5 * 1024 * 1024) throw new Error('Source snapshot exceeds the worker limit.');
    const target = path.resolve(directory, relative);
    if (!target.startsWith(path.resolve(directory) + path.sep)) throw new Error('Source path escaped the workspace.');
    await mkdir(path.dirname(target), { recursive: true, mode: 0o777 });
    let parent = directory;
    for (const part of relative.split('/').slice(0, -1)) {
      parent = path.join(parent, part);
      await chmod(parent, 0o777);
    }
    await writeFile(target, content, { flag: 'wx', mode: 0o666 });
    await chmod(target, 0o666);
  }
}

const ignoredOutputDirectories = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', '.turbo', '.cache', '.vercel']);

async function collectSourceChanges(directory, originalSource) {
  const original = new Map(originalSource.map(file => [safeRelativePath(file.path), String(file.content ?? '')]));
  const current = new Map();
  const walk = async (folder, relative = '') => {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const childRelative = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (ignoredOutputDirectories.has(entry.name)) continue;
        await walk(path.join(folder, entry.name), childRelative);
      } else if (entry.isFile()) {
        const safePath = safeRelativePath(childRelative);
        const info = await stat(path.join(folder, childRelative));
        if (info.size > 512 * 1024) continue;
        const bytes = await readFile(path.join(folder, childRelative));
        if (bytes.includes(0)) continue;
        current.set(safePath, bytes.toString('utf8'));
      }
    }
  };
  await walk(directory);
  const sourceChanges = [];
  let totalBytes = 0;
  for (const [filePath, content] of current) {
    if (original.get(filePath) === content) continue;
    const bytes = Buffer.byteLength(content, 'utf8');
    if (sourceChanges.length >= 50 || totalBytes + bytes > 1024 * 1024) continue;
    sourceChanges.push({ path: filePath, content });
    totalBytes += bytes;
  }
  const deletedPaths = [];
  for (const filePath of original.keys()) {
    if (filePath.split('/').some(segment => ignoredOutputDirectories.has(segment))) continue;
    if (!current.has(filePath) && deletedPaths.length < 50) deletedPaths.push(filePath);
  }
  return { sourceChanges, deletedPaths };
}

function commandFor(job) {
  if (job.runtime !== 'PYTHON') throw new Error('Python worker received a non-Python job.');
  if (job.operation === 'INSTALL') return 'if [ -f requirements.txt ]; then python -m pip install --no-cache-dir -r requirements.txt; fi; if [ -f pyproject.toml ]; then python -m pip install --no-cache-dir .; fi';
  if (job.operation === 'BUILD') return 'if [ -f requirements.txt ]; then python -m pip install --no-cache-dir -r requirements.txt; fi; python -m build';
  if (job.operation === 'TEST') return 'if [ -f requirements.txt ]; then python -m pip install --no-cache-dir -r requirements.txt; fi; python -m pytest -q';
  if (job.operation === 'LINT') return 'python -m ruff check .';
  if (job.operation === 'TYPECHECK') return 'python -m mypy .';
  throw new Error('Unsupported Python operation.');
}
function unusedNodeCommandForReference(job) {
  const pm = job.packageManager;
  if (!['npm', 'pnpm', 'yarn'].includes(pm)) throw new Error('Unsupported package manager.');
  if (job.operation === 'INSTALL') {
    if (pm === 'npm') return 'if [ -f package-lock.json ]; then npm ci; else npm install; fi';
    if (pm === 'pnpm') return 'corepack pnpm install --frozen-lockfile';
    return 'corepack yarn install --immutable';
  }
  const script = { BUILD: 'build', TEST: 'test', LINT: 'lint', TYPECHECK: 'typecheck' }[job.operation];
  if (!script) throw new Error('Unsupported Node.js operation.');
  if (pm === 'npm') return 'npm run ' + script;
  if (pm === 'pnpm') return 'corepack pnpm run ' + script;
  return 'corepack yarn ' + script;
}

function stopContainer(name) {
  return new Promise(resolve => {
    const child = spawn('docker', ['stop', '--time', '5', name], { stdio: 'ignore' });
    child.on('close', resolve);
    child.on('error', resolve);
  });
}

function runContainer(directory, job, onLine, containerName) {
  const command = commandFor(job);
  return new Promise((resolve, reject) => {
    const args = [
      'run', '--rm', '--init', '--name', containerName,
      '--network', dockerNetwork,
      '--cpus', cpus, '--memory', memory, '--pids-limit', '256',
      '--read-only', '--user', '1000:1000', '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,uid=1000,gid=1000',
      '-e', 'HOME=/tmp', '-e', 'npm_config_cache=/tmp/npm-cache',
      '-v', directory + ':/workspace:rw', '-w', '/workspace',
      image, 'sh', '-lc', 'set -eu; ' + command
    ];
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const collect = chunk => {
      const value = String(chunk);
      tail = (tail + value).slice(-maxLogChars);
      for (const line of value.split(/\r?\n/).filter(Boolean)) onLine(line.slice(0, maxLogChars));
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', reject);
    child.on('close', code => code === 0
      ? resolve({ exitCode: 0, tail })
      : resolve({ exitCode: code ?? 1, tail }));
  });
}

const artifactOutputDirectories = new Set(['dist', 'build', 'out', 'release', 'artifacts', 'standalone']);
const artifactExtensions = new Set(['.tgz', '.zip', '.wasm', '.jar', '.war', '.bin', '.pdf', '.apk', '.aab', '.ipa', '.dmg', '.exe', '.msi', '.deb', '.rpm', '.appimage']);

async function collectBuildArtifact(directory, archivePath) {
  const selected = new Set();
  const walk = async (folder, relative = '') => {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (ignoredOutputDirectories.has(entry.name) && child !== '.next') continue;
        if (child === '.next/static' || artifactOutputDirectories.has(entry.name) && child !== '.next') {
          selected.add(child);
          continue;
        }
        await walk(path.join(folder, entry.name), child);
      } else if (entry.isFile() && artifactExtensions.has(path.extname(entry.name).toLowerCase())) {
        selected.add(child);
      }
    }
  };
  await walk(directory);
  if (!selected.size) return null;
  await new Promise((resolve, reject) => {
    const args = ['-czf', archivePath, '-C', directory, '--', ...selected];
    const child = spawn('tar', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Build artifact packaging failed: ' + stderr)));
  });
  const info = await stat(archivePath);
  if (!info.size || info.size > 150 * 1024 * 1024) {
    await rm(archivePath, { force: true });
    throw new Error('Build artifact exceeds the 150 MB upload limit.');
  }
  return archivePath;
}

async function uploadBuildArtifact(job, directory, leaseToken) {
  if (job.operation !== 'BUILD') return null;
  const archivePath = path.join(path.dirname(directory), 'max-code-artifact-' + randomUUID() + '.tar.gz');
  try {
    const artifactPath = await collectBuildArtifact(directory, archivePath);
    if (!artifactPath) return null;
    const info = await stat(artifactPath);
    const response = await fetch(apiBase + '/' + job.id + '/artifact', {
      method: 'PUT',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(info.size),
        'X-MAX-Code-Execution-Lease-Token': leaseToken,
        'X-MAX-Code-Artifact-Name': 'max-code-build-' + job.id.slice(0, 8) + '.tar.gz'
      },
      body: createReadStream(artifactPath),
      duplex: 'half',
      signal: AbortSignal.timeout(120000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error?.message || 'MAX Backend rejected the build artifact (' + response.status + ').');
    return payload?.data ?? null;
  } finally {
    await rm(archivePath, { force: true }).catch(() => undefined);
  }
}

async function processJob(job) {
  const leaseToken = job.leaseToken;
  if (typeof leaseToken !== 'string' || leaseToken.length < 64) throw new Error('Invalid worker lease token.');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'execution-'));
  await chmod(directory, 0o777);
  const containerName = 'max-code-node-' + randomUUID();
  let control = 'ACTIVE';
  let heartbeat;
  let logQueue = Promise.resolve();
  let lastLogAt = 0;
  let stage = 'Preparing Node.js project';
  let progress = 5;

  const event = (type, message, metadata) => api(`/${job.id}/events`, {
    method: 'POST',
    body: JSON.stringify({ type, stage, progress, message: String(message).slice(0, maxLogChars), metadata })
  }, leaseToken);

  try {
    const source = await api(`/${job.id}/source`, {}, leaseToken);
    await writeSource(directory, source.sourceSnapshot);
    await event('STAGE', 'Project source snapshot prepared in a disposable workspace.');
    const packageFile = source.sourceSnapshot.find(file => file.path === 'package.json');
    if (!packageFile) throw new Error('Root package.json is missing from the source snapshot.');
    const packageJson = JSON.parse(packageFile.content);
    if (!packageJson || typeof packageJson !== 'object' || Array.isArray(packageJson)) throw new Error('package.json must contain a JSON object.');

    stage = job.operation === 'INSTALL' ? 'Installing dependencies' : 'Running ' + job.operation.toLowerCase();
    progress = 15;
    await api(`/${job.id}/heartbeat`, {
      method: 'POST',
      body: JSON.stringify({ stage, progress, message: stage + ' in an isolated Node.js container.' })
    }, leaseToken);

    heartbeat = setInterval(() => {
      void (async () => {
        try {
          const state = await api(`/${job.id}/control`, {}, leaseToken);
          if (state?.cancelRequested || state?.timedOut) {
            control = state.timedOut ? 'TIMED_OUT' : 'CANCELLED';
            await stopContainer(containerName);
            return;
          }
          await api(`/${job.id}/heartbeat`, {
            method: 'POST',
            body: JSON.stringify({ stage, progress, message: 'Node.js operation is still running.' })
          }, leaseToken);
        } catch (error) {
          if (/lease|worker/i.test(String(error?.message || error))) {
            control = 'LEASE_LOST';
            await stopContainer(containerName);
          }
        }
      })();
    }, 5000);

    const result = await runContainer(directory, job, line => {
      const now = Date.now();
      if (now - lastLogAt < 800) return;
      lastLogAt = now;
      logQueue = logQueue.then(() => event('LOG', line)).catch(() => undefined);
    }, containerName);
    await logQueue;

    if (control === 'LEASE_LOST') return;
    if (control === 'CANCELLED' || control === 'TIMED_OUT') {
      await api(`/${job.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ exitCode: -1, summary: control === 'TIMED_OUT' ? 'Execution exceeded its time limit.' : 'Execution was cancelled.' })
      }, leaseToken).catch(() => undefined);
      return;
    }

    const output = await collectSourceChanges(directory, source.sourceSnapshot);
    const artifact = result.exitCode === 0 ? await uploadBuildArtifact(job, directory, leaseToken) : null;
    const completion = {
      exitCode: result.exitCode,
      summary: result.exitCode === 0 ? 'The ' + job.operation.toLowerCase() + ' operation completed.' : (result.tail || 'The project operation failed.'),
      result: {
        runtime: 'NODE', operation: job.operation, exitCode: result.exitCode, logTail: result.tail,
        returnedFileCount: output.sourceChanges.length, deletedFileCount: output.deletedPaths.length,
        artifactUploaded: Boolean(artifact), artifactName: artifact?.artifactName || null
      },
      sourceChanges: output.sourceChanges,
      deletedPaths: output.deletedPaths
    };
    while (Buffer.byteLength(JSON.stringify(completion), 'utf8') > 1500 * 1024 && completion.sourceChanges.length) {
      completion.sourceChanges.pop();
    }
    await api(`/${job.id}/complete`, {
      method: 'POST',
      body: JSON.stringify(completion)
    }, leaseToken);
  } catch (error) {
    if (control !== 'LEASE_LOST') {
      const message = String(error?.message || 'Execution worker failed.').slice(0, 500);
      await api(`/${job.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ exitCode: -1, summary: message, result: { infrastructureFailure: true } })
      }, leaseToken).catch(() => undefined);
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    await stopContainer(containerName);
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main() {
  await mkdir(root, { recursive: true });
  process.stdout.write('MAX Code Node.js execution worker started: ' + workerId + '\\n');
  while (true) {
    try {
      const job = await api('/claim', {
        method: 'POST',
        body: JSON.stringify({ workerId, runtimes: ['PYTHON'] })
      });
      if (job?.id) await processJob(job);
      else await new Promise(resolve => setTimeout(resolve, pollMs));
    } catch (error) {
      process.stderr.write('Execution worker poll failed: ' + String(error?.message || error) + '\\n');
      await new Promise(resolve => setTimeout(resolve, Math.max(pollMs, 8000)));
    }
  }
}

await main();
