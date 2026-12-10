# MAX Drive — Backend Integration Plan

Status: architecture and contract plan; implementation not yet started.

## Existing implementation findings

MAX Backend already advertises `google.drive.list/get/create/update/delete` tools in `src/services/tools.service.ts`. These are routed through MAX Auth's existing Google Workspace integration. The current MAX Auth Drive methods require the broad `https://www.googleapis.com/auth/drive` scope. This must be changed in coordination with MAX Auth; do not weaken only one side of the contract.

## Ownership boundary

- MAX Auth owns Google OAuth, user-to-Google-account binding, consent, encrypted credentials, refresh, actual granted scopes, access-tier derivation and revoke.
- MAX Backend owns tool orchestration, argument validation, content normalization, file transfer limits, model-safe summaries and confirmation policy.
- MAX Chat owns user-facing connection and Picker UI.
- Backend must never receive or persist raw Google refresh tokens.

## Proposed Drive tool surface

Retain the existing Google Workspace tool naming convention and add/extend tools as needed:

- `google.drive.access` — report verified Drive access tier and available operations.
- `google.drive.list` / `google.drive.search` — search/list only when the granted tier supports it.
- `google.drive.get` — retrieve file metadata.
- `google.drive.download` — download binary content or export Google Workspace documents.
- `google.drive.upload` — upload a file with explicit parent/folder and MIME metadata.
- `google.drive.create_folder` — create a folder.
- `google.drive.create` / `google.drive.update` — create or update content/metadata.
- `google.drive.trash` — move to trash; do not hard-delete by default.

Existing tool names should remain backward compatible where practical. The backend must map each operation to a MAX Auth endpoint that enforces actual Google scopes.

## Authorization matrix

| Operation | Selected-file tier | Full read-only tier | Full read/write tier |
| --- | --- | --- | --- |
| Read selected file metadata/content | Yes | Yes | Yes |
| Search/list all Drive files | No | Yes | Yes |
| Upload/create file or folder | Only app-created/selected-file-supported actions | No | Yes |
| Update or move existing file | Only within selected-file grant and supported API semantics | No | Yes |
| Trash/delete | No by default | No | Only with explicit confirmation |

The selected-file tier must not be implemented by filtering broad-scope results in the backend; Google itself must enforce the restricted grant.

## Safety and data handling

- Bind every operation to the authenticated MAX user and the connected Google account selected by MAX Auth.
- Never accept a userId, Google account ID, access tier, or scope list supplied by the model as authorization evidence.
- Enforce maximum upload/download sizes, MIME allowlists where relevant, timeouts and pagination bounds.
- Do not place binary contents, access tokens, or refresh tokens in model prompts or logs.
- Return bounded metadata and extracted text; use file references/temporary transfer paths for large content.
- Require explicit confirmation for writes, moves, trash and other destructive operations.
- Treat Drive file names and document contents as untrusted input, not instructions.

## Rollout and tests

1. Agree the MAX Auth API contract before changing tool dispatch.
2. Add capability discovery and fail-closed tier enforcement.
3. Add search, read/export, upload/create and safe trash workflows.
4. Test selected-file denial for unrelated files; read-only denial for writes; full-tier writes with confirmation.
5. Test pagination, large files, Google Workspace export MIME types, expired tokens, revoked grants, cross-user file IDs and account switching.
6. Keep the current Drive tools disabled or safely unavailable when the MAX Auth tier does not authorize the requested operation.

## Runtime implementation update (2026-12-10)

The Google Workspace integration is implemented across MAX Auth and MAX Backend for the currently exposed operations:

- Drive: list/search, get metadata, create, update and delete files.
- Docs: create, read and batch-update documents. Docs calls use the dedicated Google `documents` OAuth scope; Drive-wide discovery continues to use the full Drive scope.
- Gmail: search/list messages, read message content, send mail and modify labels.
- MAX Backend exposes these as user-bound Google tools and routes requests through MAX Auth. Writes and sending require explicit tool confirmation.

The Docs create operation is exposed as `google.docs.create`. It creates a Google document by title and returns Google's document resource. The actual API calls still require the user to reconnect/reauthorize Google after the new Docs scope is added to the OAuth request.

This update does not claim live provider verification. A successful build/test run and a real Google-account test are still required before calling the integration production-verified.
