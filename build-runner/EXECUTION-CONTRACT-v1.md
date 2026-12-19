# MAX Code Execution Job Contract — v1 (Target Specification)

**Status:** Design baseline; not yet implemented as a generic execution API.  
**Scope:** Contract between MAX Backend and isolated MAX Code workers. The existing Android build endpoint remains a compatibility path until the generic queue is implemented and verified.

## 1. Design requirements

1. A job is an immutable, versioned request to execute one bounded operation against one immutable workspace snapshot.
2. MAX Backend is the source of truth for job ownership, authorization, usage reservation, state transitions, leases and artifacts.
3. Workers are execution-only. They do not decide user entitlements, prices, usage allowances or project ownership.
4. Every claim receives a new cryptographically random lease token. Every job-scoped worker request is fenced by job ID, worker ID, lease token, active state and lease expiry.
5. Delivery is at-least-once. Execution side effects must be isolated and recoverable; state transitions and billing settlement must be idempotent.
6. The public API process must never execute user project commands or mount the Docker socket.
7. A job must have explicit time, CPU, memory, process, disk, output and network limits before it is dispatched.

## 2. Versioned job envelope

The worker receives this envelope from the authenticated claim endpoint. The example is illustrative and is not a live API response.

```json
{
  "contractVersion": 1,
  "job": {
    "id": "uuid",
    "attempt": 1,
    "kind": "COMMAND",
    "runtime": "NODE",
    "operation": "TEST",
    "createdAt": "2026-12-19T00:00:00.000Z",
    "workspace": {
      "id": "uuid",
      "snapshotId": "immutable-snapshot-id",
      "root": "/workspace",
      "files": [
        { "path": "package.json", "contentRef": "snapshot-object-key", "sizeBytes": 900 }
      ]
    },
    "execution": {
      "workingDirectory": ".",
      "argv": ["npm", "test"],
      "shell": false,
      "timeoutSeconds": 900
    },
    "limits": {
      "cpu": 2,
      "memoryBytes": 4294967296,
      "pids": 256,
      "diskBytes": 5368709120,
      "maxLogBytes": 1048576,
      "maxArtifactBytes": 157286400,
      "networkProfile": "DEPENDENCIES_ONLY"
    },
    "environment": {
      "NODE_ENV": "test"
    }
  },
  "lease": {
    "workerId": "worker-node-01",
    "token": "random-hex-token",
    "expiresAt": "2026-12-19T00:15:00.000Z"
  }
}
```

### Required envelope fields

- `contractVersion`: integer. Workers reject unknown major versions; additive optional fields are backward-compatible within v1.
- `job.id`: backend-generated UUID.
- `job.attempt`: monotonically increasing claim attempt, used for diagnostics and recovery.
- `job.kind`: `COMMAND`, `BUILD`, `TEST`, `LINT`, or `TYPECHECK`.
- `job.runtime`: `NODE`, `PYTHON`, or `FLUTTER_ANDROID` initially.
- `job.operation`: operation selected by the backend policy, not an arbitrary client-supplied executable.
- `workspace.snapshotId`: immutable source snapshot identifier. Workers must never execute directly against a mutable user workspace.
- `execution.argv`: argument vector, not a shell string. Shell execution is disabled by default; any future shell mode must be a separate policy decision.
- `limits`: required and enforced by the host/container runtime. Missing limits mean reject the job, not use unlimited defaults.
- `environment`: non-secret, explicitly allowlisted variables only. MAX Auth tokens, worker tokens, cloud credentials and provider keys must never enter this object.
- `lease.token`: returned only to the worker that claimed the job. Never include it in logs, user-facing job status, artifacts or telemetry.

The current Android APK/AAB workflow maps to `runtime=FLUTTER_ANDROID`, `kind=BUILD`, and `operation=BUILD`. The old `format=APK|AAB` field remains an Android-specific option until the adapter is migrated.

## 3. Runtime adapter contract

Each adapter implements the same worker-side interface:

```ts
type Runtime = "NODE" | "PYTHON" | "FLUTTER_ANDROID";

type ExecutionResult = {
  exitCode: number;
  durationMs: number;
  logBytes: number;
  artifacts: Array<{
    path: string;
    mediaType: string;
    sizeBytes: number;
    sha256: string;
  }>;
  diagnostics: Array<{
    severity: "error" | "warning" | "info";
    code?: string;
    file?: string;
    line?: number;
    column?: number;
    message: string;
  }>;
};

interface RuntimeAdapter {
  runtime: Runtime;
  supports(kind: string, operation: string): boolean;
  prepare(workspace: string, job: ExecutionJob): Promise<void>;
  execute(workspace: string, job: ExecutionJob, signal: AbortSignal): Promise<ExecutionResult>;
  collectArtifacts(workspace: string, job: ExecutionJob): Promise<ExecutionResult["artifacts"]>;
  cleanup(workspace: string): Promise<void>;
}
```

### Initial adapter scope

| Runtime | Initial operations | Expected checks |
|---|---|---|
| NODE | install, build, test, lint, typecheck, run | lockfile-aware package install; npm/pnpm/yarn chosen from project metadata; capture exit status and diagnostics |
| PYTHON | install, test, lint, typecheck, run | requirements/pyproject support; isolated venv or pinned image; capture exit status and diagnostics |
| FLUTTER_ANDROID | pub get, build APK/AAB, test, analyze | preserve the current Android builder capabilities and artifact integrity checks |

An adapter must reject unsupported operations and unknown project manifests. It must not silently fall back to a different runtime or execute a guessed command.

## 4. Job state machine

Target states:

- `QUEUED`: accepted and usage reserved; not yet claimed.
- `CLAIMED`: assigned to one worker with a lease.
- `RUNNING`: source snapshot mounted and execution started.
- `CANCEL_REQUESTED`: user or backend requested cancellation; worker must stop promptly.
- `SUCCEEDED`: exit code 0 and required output/artifacts verified.
- `FAILED`: execution or validation failed.
- `CANCELLED`: execution stopped after a cancellation request, or a queued job was cancelled.
- `TIMED_OUT`: maximum execution time exceeded.
- `RETRY_WAIT`: retryable infrastructure failure awaiting a bounded retry (not an unlimited retry loop).

Allowed transitions:

```text
QUEUED -> CLAIMED -> RUNNING -> SUCCEEDED
                         |----> FAILED
                         |----> CANCEL_REQUESTED -> CANCELLED
                         |----> TIMED_OUT
CLAIMED -> QUEUED (lease expires before execution starts)
QUEUED -> CANCELLED
RUNNING -> RETRY_WAIT -> QUEUED (only for explicitly retryable infrastructure failures)
```

All state transitions must use conditional database updates. A worker with an expired or superseded lease cannot append logs, attach artifacts, complete, fail, cancel or otherwise mutate a job.

## 5. Worker protocol

Target internal endpoints (names may change during implementation; the semantics are normative):

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/internal/code-execution/jobs/claim` | Claim one compatible queued job; negotiate contract version and worker capabilities |
| POST | `/internal/code-execution/jobs/:id/heartbeat` | Renew lease and report worker health |
| GET | `/internal/code-execution/jobs/:id/control` | Retrieve cancel/timeout/lease state |
| GET | `/internal/code-execution/jobs/:id/source` | Retrieve the immutable source snapshot |
| POST | `/internal/code-execution/jobs/:id/events` | Append bounded progress/log/diagnostic events |
| POST | `/internal/code-execution/jobs/:id/artifacts` | Upload a verified artifact and checksum |
| POST | `/internal/code-execution/jobs/:id/complete` | Submit terminal result; backend verifies current lease and required artifacts |

Every request uses TLS, worker authentication and the per-claim lease token. The claim response includes a unique token. The backend never trusts a worker-supplied user ID, usage amount, project owner or entitlement.

### Heartbeats and leases

- Heartbeat cadence is shorter than one third of the configured lease duration.
- A heartbeat extends a lease only when the job ID, worker ID, token, state and current lease expiry match.
- A stale worker must stop execution immediately when it receives a lease-invalid response.
- Claim recovery increments the attempt and issues a new token.
- A worker restart must not resume an old container based only on a local workspace directory.

### Events

Events are append-only, size-bounded and timestamped by the backend. Supported event types:

- `STAGE`: user-readable stage and progress percentage.
- `LOG`: bounded stdout/stderr text.
- `DIAGNOSTIC`: structured compiler/test/linter diagnostic.
- `ARTIFACT`: verified artifact metadata.
- `HEARTBEAT`: worker health and lease renewal.

Do not store access tokens, environment secrets, private keys or full environment dumps in logs.

## 6. Billing and MAX Auth boundary

- MAX Auth remains the sole authority for identity, plan entitlement, usage allowance, reservation, settlement and release.
- MAX Backend verifies the authenticated subject, reserves usage idempotently before enqueue, and stores the reservation key on the job.
- A successful or user-code-failed execution settles once according to the approved MAX Code usage policy.
- A queued cancellation releases the reservation.
- Infrastructure failure, worker loss and retry outcomes use the existing idempotent release/settlement contract; never release or charge twice.
- The worker never calls MAX Auth directly and never receives an Auth service token.
- Reconciliation must be possible from durable job state and idempotency keys after a backend or worker restart.

## 7. Isolation and host security requirements

These are launch gates, not optional hardening:

- One disposable container per attempt; non-root user; pinned runtime image by digest.
- No Docker socket, host PID namespace, host network, host filesystem or privileged mode inside the job container.
- Drop all Linux capabilities; apply seccomp and AppArmor/SELinux policy; set CPU, RAM, PID, disk, file-size and wall-clock limits.
- Default-deny network egress. Dependency downloads must use a controlled proxy/allowlist; block loopback, RFC1918, link-local, cloud metadata and internal service ranges.
- No worker/backend/auth credentials in the project container.
- Validate paths, archive entries, symlinks, artifact names and checksums. Reject traversal and symlink escapes.
- Clean containers, volumes, temporary workspaces and partial artifacts on every terminal path and after worker restart.
- Rate-limit jobs per user/plan and enforce queue fairness and global concurrency.
- Record worker health, queue age, job duration, exit status, resource use, lease loss, cancellation and cleanup failures.

The current Android runner README explicitly records host-level egress filtering as outstanding. This contract does not mark that requirement complete.

## 8. Recovery and idempotency

- A duplicate claim request cannot assign the same active job to two workers.
- A claim token is unique per attempt; token rotation fences off the prior worker.
- A lost heartbeat causes the worker to stop and the backend to reclaim or terminate the job according to its state and retry policy.
- Artifact upload is content-hash verified and idempotent per job attempt; orphaned uploads are garbage-collected.
- Completion is accepted only once for the current lease.
- Cancellation and timeout are durable backend states; workers poll control state and stop the container.
- Worker shutdown drains active jobs when possible; forced termination is recovered through leases and startup cleanup.

## 9. Migration plan

1. Preserve the existing Android build API and worker as a compatibility path while adding contract tests.
2. Introduce a generic execution-job persistence model and internal API with version negotiation, capability matching, lease fencing and idempotent billing.
3. Add a Node.js/TypeScript adapter and complete a vertical slice: MAX Chat request -> MAX Backend job -> worker -> install/test/build -> diagnostics/artifact -> verified result in Chat.
4. Add Python adapter and its supported package/test matrix.
5. Migrate Flutter/Android to the same adapter contract after the generic queue proves stable.
6. Add concurrency, queue fairness, retry/dead-letter, cancellation, timeout, worker restart, malicious-project isolation and egress tests.
7. Keep public availability gated until VPS hardening, monitoring and end-to-end acceptance tests pass.

## 10. Acceptance criteria

The generic contract is not complete until automated tests prove:

- Node and Python jobs execute supported commands in disposable isolated containers.
- A broken sample project can be diagnosed, patched by the agent, rerun and verified by tests.
- A worker cannot access another user's source snapshot or artifact.
- Expired/replaced leases cannot mutate the job.
- Duplicate delivery cannot double-charge, double-settle or create duplicate terminal artifacts.
- Cancellation and timeout stop the actual container and clean the workspace.
- A worker restart or VPS reboot does not leave an untracked running container or orphaned job.
- Network tests prove the job cannot reach private, loopback, link-local or metadata addresses.
- Logs and diagnostics stream to MAX Chat without exposing secrets.
- The documented supported runtimes, commands, limits and failure behavior match production behavior.
