# MAX Code Android Build Runner

This runner is intended for the dedicated Vertex VPS. It polls MAX Backend over HTTPS; it does not expose an inbound HTTP port.

## What it does

- Claims one queued Android APK/AAB build at a time.
- Retrieves only the source snapshot for the claimed job.
- Runs Flutter or native Gradle builds in a disposable Android SDK container.
- Applies CPU, memory, PID and privilege restrictions to build containers.
- Streams build-stage updates and bounded log output to MAX Backend; progress calls renew the worker lease.
- Checks the authenticated job control endpoint while building and stops the named Docker container when cancellation or timeout is requested.
- Uploads the finished APK/AAB to MAX Backend for private MAX Cloud storage.
- Removes the per-job workspace after success, failure, cancellation or timeout.

## VPS setup

1. Install Docker Engine and the Compose plugin on the VPS.
2. Copy this directory to the VPS.
3. Copy `.env.example` to `.env` and set the backend URL and worker token.
4. Set the same token as `MAX_CODE_BUILD_WORKER_TOKEN` in the MAX Backend production environment.
5. Build the Android SDK image, then start the runner:

```sh
docker build -f AndroidBuilder.Dockerfile -t max-code-android-builder:local .
docker compose up -d --build
docker compose logs -f max-code-build-runner
```

The runner needs access to the Docker socket to create disposable build containers. Treat the runner host as trusted infrastructure: anyone controlling this service or its socket can control Docker on the VPS. Do not publish the runner or Docker socket to the internet. Use a private backend route or Cloudflare Tunnel with strict origin controls.

Build containers receive no MAX credentials, no Docker socket, and no host filesystem mounts other than their isolated per-job source directory. They have bounded CPU, memory and process counts. Android dependency resolution currently requires outbound network access from the build container; add host-level egress filtering before opening builds to untrusted public users.

The backend enforces `MAX_CODE_BUILD_TIMEOUT_SECONDS` (default 3600 seconds). Configure it on MAX Backend, not on the worker. Users cancel a build through the authenticated `POST /api/v1/projects/builds/jobs/:jobId/cancel` endpoint. A queued job is cancelled immediately and its reserved usage is released; a claimed/running job moves to `CANCEL_REQUESTED`, and the worker stops its container on the next control poll. A timed-out job is recorded as `TIMED_OUT` and the worker stops and cleans up the container.

The runner is an execution component only. It does not host Gemini or MAX Backend.


## Generic Node.js/TypeScript execution (feature-gated)

The generic execution API and a separate Node.js worker are included as an initial vertical slice. The first supported runtime is Node.js; supported operations are dependency installation, build, test, lint, typecheck and a combined `VERIFY` pass. The API accepts an operation enum, never an arbitrary shell command. Build/test/lint/typecheck require the matching named script in the root `package.json`. `VERIFY` runs whichever of `typecheck`, `lint`, `test`, and `build` are defined, in that order, in one disposable container. When `installDependencies` is authorised, the worker installs dependencies inside that same container before running the requested operation; it never persists `node_modules` or verification build outputs into the project workspace.

The generic queue uses its own `CodeExecutionJob` and append-only `CodeExecutionEvent` tables. It does not reuse or mutate Android `ProjectBuildJob` records. MAX Auth remains the usage authority; the backend reserves usage before enqueue and releases it for queued cancellation or worker infrastructure failure.

### Do not enable before VPS network isolation is verified

Generic execution is disabled by default. The backend requires BOTH:
- `MAX_CODE_EXECUTION_ENABLED=true`
- `MAX_CODE_EXECUTION_EGRESS_RESTRICTED=true`

The worker independently requires `MAX_CODE_EXECUTION_EGRESS_RESTRICTED=true`, a dedicated Docker network name, and an immutable Node image pinned by digest. These flags are operator assertions, not an automated firewall audit. Do not set them until the VPS has a tested default-deny egress policy and a dependency proxy/allowlist that prevents access to loopback, private networks, link-local addresses, cloud metadata and internal MAX services.

The worker launches a disposable container with no credentials or Docker socket. Its only host bind mount is the isolated per-job source directory; it uses a read-only root filesystem, UID/GID 1000, dropped Linux capabilities, no-new-privileges, and CPU/RAM/PID limits. The worker process itself requires Docker socket access and must remain trusted infrastructure. Never expose the Docker socket or worker service publicly.

### Configure after the VPS is ready

1. Create and validate the dedicated restricted-egress Docker network and dependency proxy on the VPS.
2. Choose a verified Node 22 image digest and set `MAX_CODE_EXECUTION_NODE_IMAGE` to `node:22-bookworm-slim@sha256:...`.
3. Copy `node-worker.env.example` to a private environment file and set the worker token, API URL, network name and image digest.
4. Set the same `MAX_CODE_EXECUTION_WORKER_TOKEN` on MAX Backend. Keep both backend feature flags false until network isolation and cleanup tests pass.
5. Build/start the Node worker with the Compose service after the host policy has been tested.
6. Enable the feature flags only for a controlled internal beta, then run install/build/test/lint/typecheck, cancellation, timeout, lease-loss and cleanup tests.

### API outline

User-authenticated:
- `POST /api/v1/code-execution/workspaces/:workspaceId/jobs` with `Idempotency-Key` and `{ "operation": "BUILD", "installDependencies": true }` when dependency installation is permitted.
- `{ "operation": "VERIFY", "installDependencies": true }` runs all configured standard checks in one isolated job. The backend enforces the Control Center's Terminal commands and Package installation permissions.
- `GET /api/v1/code-execution/jobs/:jobId` for status and events.
- `POST /api/v1/code-execution/jobs/:jobId/cancel` to cancel.

Worker-authenticated:
- `POST /api/v1/internal/code-execution/claim`
- `GET /api/v1/internal/code-execution/:jobId/source`
- `GET /api/v1/internal/code-execution/:jobId/control`
- `POST /api/v1/internal/code-execution/:jobId/heartbeat`
- `POST /api/v1/internal/code-execution/:jobId/events`
- `POST /api/v1/internal/code-execution/:jobId/complete`

The generic Node worker reports command results, bounded logs, source changes and downloadable build artifacts. The initial Python worker is now implemented as a separate runtime adapter; agent-driven patch application, concurrency/fairness controls and end-to-end VPS verification remain follow-up work. Android builds continue through the existing Android worker.


## MAX Code Python execution worker (initial adapter)

The Python worker is a separate trusted infrastructure process and claims only `PYTHON` jobs. Configure `MAX_CODE_EXECUTION_PYTHON_IMAGE` to an immutable image reference (`image@sha256:...`) built from a supported Python 3.12 base. The job image must include Python, pip, `build`, `pytest`, `ruff`, and `mypy`; pin the image by digest. Do not use a floating tag.

Python project detection accepts a root `requirements.txt` and/or `pyproject.toml`. The first adapter does not support Pipenv or Poetry. BUILD requires `pyproject.toml`; TEST uses pytest, LINT uses Ruff, and TYPECHECK uses mypy. The worker selects only fixed commands and does not accept shell commands from the client.

Add the Python worker to the same dedicated restricted-egress network as the Node worker. Package downloads must use the approved dependency proxy. The worker's `MAX_CODE_EXECUTION_EGRESS_RESTRICTED=true` setting is an operator assertion only; it does not configure or prove firewall policy. Keep the backend feature flags disabled until host-level default-deny egress, dependency proxy allowlisting, and private/metadata destination blocking are independently tested.
