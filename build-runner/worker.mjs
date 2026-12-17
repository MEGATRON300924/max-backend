import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const apiBase = String(process.env.MAX_BUILD_API_URL || '').replace(/\/$/, '');
const token = process.env.MAX_BUILD_WORKER_TOKEN || '';
const workerId = process.env.MAX_BUILD_WORKER_ID || 'vertex-android-01';
const pollMs = Math.max(1500, Number(process.env.MAX_BUILD_POLL_INTERVAL_MS || 4000));
const root = process.env.MAX_BUILD_WORK_ROOT || '/var/lib/max-code-builds';
const image = process.env.MAX_BUILD_IMAGE || 'ghcr.io/cirruslabs/flutter:stable';
const memory = process.env.MAX_BUILD_MEMORY || '7g';
const cpus = process.env.MAX_BUILD_CPUS || '2';
const maxLogChars = 1800;

if (!apiBase.startsWith('https://') || token.length < 32) {
  throw new Error('MAX_BUILD_API_URL must use HTTPS and MAX_BUILD_WORKER_TOKEN must contain at least 32 characters.');
}

const headers = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  'X-MAX-Build-Worker-Token': token,
  'X-MAX-Build-Worker-Id': workerId
};

async function api(pathname, options = {}) {
  const response = await fetch(apiBase + pathname, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000)
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || `MAX Backend request failed (${response.status}).`);
  return payload?.data ?? payload;
}

async function update(jobId, stage, progress, level, message) {
  await api(`/${encodeURIComponent(jobId)}/progress`, {
    method: 'POST',
    body: JSON.stringify({ stage, progress, level, message: String(message).slice(0, maxLogChars) })
  });
}

function safeRelativePath(value) {
  const normalized = String(value || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) throw new Error('Invalid source path.');
  const parts = normalized.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part))) throw new Error('Invalid source path.');
  return parts.join('/');
}

async function writeSource(directory, source) {
  if (!Array.isArray(source) || !source.length || source.length > 100) throw new Error('The project source snapshot is invalid.');
  for (const file of source) {
    const relative = safeRelativePath(file.path);
    const target = path.resolve(directory, relative);
    if (!target.startsWith(path.resolve(directory) + path.sep)) throw new Error('Source path escaped the build directory.');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, String(file.content ?? ''), { flag: 'w' });
  }
}

function runDocker(workspace, format, onLine) {
  const flutterBuild = format === 'APK' ? 'flutter build apk --release' : 'flutter build appbundle --release';
  const gradleTask = format === 'APK' ? ':app:assembleRelease' : ':app:bundleRelease';
  const script = [
    'set -e',
    'cd /workspace',
    'if [ -f pubspec.yaml ]; then',
    '  flutter pub get',
    `  ${flutterBuild}`,
    'else',
    '  if [ -f package-lock.json ]; then npm ci; elif [ -f yarn.lock ]; then corepack yarn install; fi',
    '  if [ -x ./gradlew ]; then',
    '    ./gradlew ' + gradleTask + ' --no-daemon --stacktrace',
    '  elif [ -x ./android/gradlew ]; then',
    '    cd android && ./gradlew ' + gradleTask + ' --no-daemon --stacktrace',
    '  elif command -v gradle >/dev/null 2>&1; then',
    '    gradle ' + gradleTask + ' --no-daemon --stacktrace',
    '  else',
    '    echo "No Gradle wrapper or Gradle installation was found."',
    '    exit 43',
    '  fi',
    'fi'
  ].join(String.fromCharCode(10));
