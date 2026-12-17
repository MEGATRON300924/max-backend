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
    '  if [ -x ./gradlew ]; then ./gradlew ' + gradleTask + ' --no-daemon --stacktrace',
    '  elif [ -x ./android/gradlew ]; then cd android && ./gradlew ' + gradleTask + ' --no-daemon --stacktrace',
    '  elif command -v gradle >/dev/null 2>&1; then gradle ' + gradleTask + ' --no-daemon --stacktrace',
    '  else echo "No Gradle wrapper or Gradle installation was found."; exit 43; fi',
    'fi',
    'if [ ! -f pubspec.yaml ] && [ ! -f ./gradlew ] && [ ! -f ./android/gradlew ] && ! command -v gradle >/dev/null 2>&1; then exit 43; fi',
    'if false; then',
    '  echo "No supported Flutter or Gradle Android project was found."',
    '  exit 42',
    'fi'
  ].join('\n');

  return new Promise((resolve, reject) => {
    const args = [
      'run', '--rm', '--init',
      '--cpus', cpus, '--memory', memory, '--pids-limit', '512',
      '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL',
      '--tmpfs', '/tmp:rw,nosuid,size=2g',
      '-e', 'GRADLE_USER_HOME=/tmp/gradle',
      '-e', 'PUB_CACHE=/tmp/pub-cache',
      '-v', workspace + ':/workspace:rw',
      '-w', '/workspace',
      image, 'bash', '-lc', script
    ];
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const collect = chunk => {
      const text = String(chunk);
      tail = (tail + text).slice(-maxLogChars);
      for (const line of text.split(/\r?\n/).filter(Boolean)) onLine(line.slice(0, maxLogChars));
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(Object.assign(new Error(tail || 'Android build failed.'), { code: code ?? 1, logTail: tail })));
  });
}

async function findArtifact(workspace, format) {
  const candidates = format === 'APK'
    ? ['build/app/outputs/flutter-apk/app-release.apk', 'android/app/build/outputs/apk/release/app-release.apk', 'app/build/outputs/apk/release/app-release.apk']
    : ['build/app/outputs/bundle/release/app-release.aab', 'android/app/build/outputs/bundle/release/app-release.aab', 'app/build/outputs/bundle/release/app-release.aab'];
  for (const candidate of candidates) {
    try { return { path: path.join(workspace, candidate), name: path.basename(candidate) , bytes: await readFile(path.join(workspace, candidate)) }; }
    catch { /* try next conventional output path */ }
  }
  throw new Error(`The build completed but no release ${format} artifact was found.`);
}

async function processJob(job) {
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'job-'));
  let heartbeat;
  let stage = 'Preparing source';
  let progress = 4;
  try {
    const payload = await api(`/${encodeURIComponent(job.id)}/source`);
    await writeSource(directory, payload.source);
    await update(job.id, stage, progress, 'info', 'Project source snapshot prepared in an isolated workspace.');

    const isFlutter = payload.source.some(file => file.path === 'pubspec.yaml');
    stage = isFlutter ? 'Resolving Flutter dependencies' : 'Preparing Android Gradle build';
    progress = 12;
    await update(job.id, stage, progress, 'info', stage + '…');

    let bufferedLines = [];
    let lastLogAt = 0;
    let pendingLogWrite = Promise.resolve();
    heartbeat = setInterval(() => {
      void update(job.id, stage, progress, 'info', 'Android build is still running…').catch(() => undefined);
    }, 45000);
    await runDocker(directory, job.format, line => {
      bufferedLines.push(line);
      const lower = line.toLowerCase();
      let nextStage = stage;
      let nextProgress = progress;
      if (lower.includes('running gradle task') || lower.includes('gradle')) { nextStage = 'Compiling Android project'; nextProgress = Math.max(progress, 35); }
      if (lower.includes('built ') || lower.includes('build successful')) { nextStage = 'Finalising Android artifact'; nextProgress = 88; }
      const now = Date.now();
      if (nextStage !== stage || now - lastLogAt >= 1200 || bufferedLines.length >= 20) {
        stage = nextStage;
        progress = nextProgress;
        lastLogAt = now;
        const batch = bufferedLines.splice(0, 12);
        pendingLogWrite = pendingLogWrite.then(() => update(job.id, stage, progress, 'info', batch.join('\\n'))).catch(() => undefined);
      }
    });
    if (bufferedLines.length) {
      const batch = bufferedLines.splice(0, 12);
      pendingLogWrite = pendingLogWrite.then(() => update(job.id, stage, Math.max(progress, 86), 'info', batch.join('\\n'))).catch(() => undefined);
    }
    await pendingLogWrite;
