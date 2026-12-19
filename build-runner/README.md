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
