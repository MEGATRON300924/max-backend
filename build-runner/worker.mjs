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

async function api(pathname, options = {}, leaseToken) {
  const response = await fetch(apiBase + pathname, {
    ...options,
    headers: { ...headers, ...(leaseToken ? { 'X-MAX-Build-Lease-Token': leaseToken } : {}), ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000)
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || `MAX Backend request failed (${response.status}).`);
  return payload?.data ?? payload;
}

async function update(jobId, stage, progress, level, message, leaseToken) {
  await api(`/${encodeURIComponent(jobId)}/progress`, {
    method: 'POST',
    body: JSON.stringify({ stage, progress, level, message: String(message).slice(0, maxLogChars) })
  }, leaseToken);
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

function runDocker(workspace, format, onLine, containerName) {
  const flutterBuild = format === 'APK' ? 'flutter build apk --release' : 'flutter build appbundle --release';
  const gradleTask = format === 'APK' ? ':app:assembleRelease' : ':app:bundleRelease';
  const script = [
    'set -e',
    'cd /workspace',
    'if [ -f pubspec.yaml ]; then',
    '  if [ ! -f android/gradle/wrapper/gradle-wrapper.jar ]; then flutter create --platforms=android .; fi',
    '  flutter pub get',
    `  ${flutterBuild}`,
    'else',
    '  if [ -x ./gradlew ] && [ -f ./gradle/wrapper/gradle-wrapper.jar ]; then',
    '    ./gradlew ' + gradleTask + ' --no-daemon --stacktrace',
    '  elif [ -x ./android/gradlew ] && [ -f ./android/gradle/wrapper/gradle-wrapper.jar ]; then',
    '    cd android && ./gradlew ' + gradleTask + ' --no-daemon --stacktrace',
    '  elif command -v gradle >/dev/null 2>&1; then',
    '    gradle ' + gradleTask + ' --no-daemon --stacktrace',
    '  else',
    '    echo "No Gradle wrapper or Gradle installation was found."',
    '    exit 43',
    '  fi',
    'fi'
  ].join(String.fromCharCode(10));

  return new Promise((resolve, reject) => {
    const args = [
      'run', '--rm', '--init', '--name', containerName,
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
      const value = String(chunk);
      tail = (tail + value).slice(-maxLogChars);
      for (const line of value.split(/\r?\n/).filter(Boolean)) onLine(line.slice(0, maxLogChars));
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
    try {
      const artifactPath = path.join(workspace, candidate);
      return { path: artifactPath, name: path.basename(candidate), bytes: await readFile(artifactPath) };
    } catch { /* try the next conventional output path */ }
  }
  throw new Error(`The build completed but no release ${format} artifact was found.`);
}

async function processJob(job) {
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'job-'));
  let heartbeat;
  const containerName = 'max-code-' + String(job.id).replace(/[^a-zA-Z0-9_.-]/g, '-');
  let controlState = 'ACTIVE';
  let stage = 'Preparing source';
  let progress = 4;
  try {
    if (typeof job.leaseToken !== 'string' || job.leaseToken.length < 64) throw new Error('MAX Backend did not provide a valid job lease token.');
    const leaseToken = job.leaseToken;
    const payload = await api(`/${encodeURIComponent(job.id)}/source`, {}, leaseToken);
    await writeSource(directory, payload.source);
    await update(job.id, stage, progress, 'info', 'Project source snapshot prepared in an isolated workspace.', leaseToken);

    const isFlutter = payload.source.some(file => file.path === 'pubspec.yaml');
    stage = isFlutter ? 'Resolving Flutter dependencies' : 'Preparing Android Gradle build';
    progress = 12;
    await update(job.id, stage, progress, 'info', stage + '…', leaseToken);

    let bufferedLines = [];
    let lastLogAt = 0;
    let pendingLogWrite = Promise.resolve();
    heartbeat = setInterval(() => {
      void (async () => {
        try {
          const control = await api(`/${encodeURIComponent(job.id)}/control`, {}, leaseToken);
          if (control?.cancelRequested || control?.timedOut) {
            controlState = control.timedOut ? 'TIMED_OUT' : 'CANCELLED';
            await new Promise(resolve => {
              const stop = spawn('docker', ['stop', '--time', '5', containerName], { stdio: 'ignore' });
              stop.on('close', resolve);
              stop.on('error', resolve);
            });
            return;
          }
          await update(job.id, stage, progress, 'info', 'Android build is still running…', leaseToken);
        } catch (error) {
          if (/lease|worker/i.test(String(error?.message || error))) {
            controlState = 'LEASE_LOST';
            await new Promise(resolve => {
              const stop = spawn('docker', ['stop', '--time', '5', containerName], { stdio: 'ignore' });
              stop.on('close', resolve);
              stop.on('error', resolve);
            });
          }
        }
      })();
    }, 5000);

    await runDocker(directory, job.format, line => {
      bufferedLines.push(line);
      const lower = line.toLowerCase();
      let nextStage = stage;
      let nextProgress = progress;
      if (lower.includes('running gradle task') || lower.includes('gradle')) {
        nextStage = 'Compiling Android project';
        nextProgress = Math.max(progress, 35);
      }
      if (lower.includes('built ') || lower.includes('build successful')) {
        nextStage = 'Finalising Android artifact';
        nextProgress = 88;
      }
      const now = Date.now();
      if (nextStage !== stage || now - lastLogAt >= 1200 || bufferedLines.length >= 20) {
        stage = nextStage;
        progress = nextProgress;
        lastLogAt = now;
        const batch = bufferedLines.splice(0, 12);
        pendingLogWrite = pendingLogWrite.then(() =>
          update(job.id, stage, progress, 'info', batch.join(String.fromCharCode(10)), leaseToken)
        ).catch(() => undefined);
      }
    }, containerName);

    if (bufferedLines.length) {
      const batch = bufferedLines.splice(0, 12);
      pendingLogWrite = pendingLogWrite.then(() =>
        update(job.id, stage, Math.max(progress, 86), 'info', batch.join(String.fromCharCode(10)), leaseToken)
      ).catch(() => undefined);
    }
    await pendingLogWrite;

    stage = 'Uploading build artifact';
    progress = 94;
    await update(job.id, stage, progress, 'info', 'Android compilation succeeded. Uploading the release artifact.', leaseToken);
    const artifact = await findArtifact(directory, job.format);
    await api(`/${encodeURIComponent(job.id)}/artifact`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-MAX-Build-Artifact-Name': artifact.name
      },
      body: artifact.bytes
    }, leaseToken);
    await api(`/${encodeURIComponent(job.id)}/complete`, { method: 'POST', body: JSON.stringify({ success: true }) }, leaseToken);
    process.stdout.write(`Build ${job.id} completed. SHA256 ${createHash('sha256').update(artifact.bytes).digest('hex')}\n`);
  } catch (error) {
    if (controlState === 'LEASE_LOST') {
      process.stderr.write(`Build ${job.id} stopped because its lease is no longer valid.\\n`);
      return;
    }
    if (controlState === 'CANCELLED' || controlState === 'TIMED_OUT') {
      await api(`/${encodeURIComponent(job.id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({ success: false, errorCode: controlState === 'TIMED_OUT' ? 'BUILD_TIMEOUT' : 'BUILD_CANCELLED', errorMessage: controlState === 'TIMED_OUT' ? 'The build exceeded the maximum execution time.' : 'The build was cancelled by the user.' })
      }, typeof job.leaseToken === 'string' ? job.leaseToken : undefined).catch(() => undefined);
      process.stdout.write(`Build ${job.id} stopped: ${controlState}.\\n`);
      return;
    }
    const message = String(error?.message || 'Build failed.').slice(0, 500);
    const infra = [125, 126, 127].includes(Number(error?.code)) ||
      /docker daemon|cannot connect to the docker|no space left|network is unreachable|fetch failed|timed out|unable to find image|pull access denied|error response from daemon/i.test(message);
    await update(job.id, 'Build failed', progress, 'error', message, typeof job.leaseToken === 'string' ? job.leaseToken : undefined).catch(() => undefined);
    await api(`/${encodeURIComponent(job.id)}/complete`, {
      method: 'POST',
      body: JSON.stringify({
        success: false,
        errorCode: infra ? 'BUILD_WORKER_INFRASTRUCTURE_ERROR' : 'ANDROID_BUILD_FAILED',
        errorMessage: message
      })
    }, typeof job.leaseToken === 'string' ? job.leaseToken : undefined).catch(() => undefined);
    process.stderr.write(`Build ${job.id} failed: ${message}\n`);
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main() {
  await mkdir(root, { recursive: true });
  process.stdout.write(`MAX Code Android worker ${workerId} started.\n`);
  while (true) {
    try {
      const job = await api('/claim', { method: 'POST', body: JSON.stringify({ workerId }) });
      if (job?.id) {
        await processJob(job);
      } else {
        await new Promise(resolve => setTimeout(resolve, pollMs));
      }
    } catch (error) {
      process.stderr.write(`Worker poll failed: ${String(error?.message || error)}\n`);
      await new Promise(resolve => setTimeout(resolve, Math.max(pollMs, 8000)));
    }
  }
}

await main();
