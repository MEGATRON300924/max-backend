# Vyranium Cloud — Pterodactyl connector contract

Status: implementation contract; Vyranium's production API host, Pterodactyl version, and customer credential flow are not yet verified.

## Provider facts and assumptions

Vyranium's panel entry point supplied for this integration is `https://panel.vyranium.cc.cd/auth/login`. The expected Pterodactyl Client API base is therefore `https://panel.vyranium.cc.cd/api/client`, subject to confirmation by Vyranium.

Use the **Pterodactyl Client API** for customer-owned servers. Do not use a provider-wide Application API key for customer actions. A customer Client API key is scoped to that customer's panel permissions. The key must never be exposed to MAX Chat's browser or returned in tool output.

Pterodactyl uses bearer API keys for Client API requests. The Panel's browser login/session cookie is not the API credential to collect or reuse.

## Native Pterodactyl endpoint map

| MAX operation | Pterodactyl request | Notes |
| --- | --- | --- |
| List servers | `GET /api/client` | Use `attributes.identifier` as the server resource ID. |
| Inspect server | `GET /api/client/servers/{identifier}` | Read-only server metadata. |
| Read resource usage/state | `GET /api/client/servers/{identifier}/resources` | Current state and CPU/memory/disk/network usage. |
| Obtain console WebSocket credentials | `GET /api/client/servers/{identifier}/websocket` | Returns a short-lived socket URL and token. |
| List files | `GET /api/client/servers/{identifier}/files/list?directory={path}` | Directory is URL encoded. |
| Read file | `GET /api/client/servers/{identifier}/files/contents?file={path}` | Raw text response; enforce allowlisted paths and size limits. |
| Write file | `POST /api/client/servers/{identifier}/files/write?file={path}` | Raw text body, not a JSON wrapper. Backup and explicit confirmation required. |
| Obtain upload URL | `GET /api/client/servers/{identifier}/files/upload` | Returns a short-lived signed upload URL; validate its host and never log its token. |
| Power action | `POST /api/client/servers/{identifier}/power` | JSON body `{"signal":"start"}`, `stop`, or `restart`; confirmation required. |

Pterodactyl console interaction is WebSocket-based. After obtaining the short-lived WebSocket credentials, authenticate with the socket's `auth` event. Send `send logs` to request logs and `send command` to execute a console command. Do not model console history as a normal REST endpoint. Console commands that mutate state require a separate explicit confirmation and audit event.

Plugin installation is **not** a dedicated Pterodactyl Client API operation. Implement it as a controlled workflow: verify the plugin's trusted source, version and Minecraft server compatibility; explain the exact artifact and target directory; obtain confirmation; back up existing files; upload the verified JAR using the signed upload flow; then report the result. Never accept arbitrary user-supplied binary URLs or upload URLs.

## MAX partner connector HTTP contract

The existing MAX Backend hosting tools call a partner connector using a short-lived MAX-issued bearer token. The connector must expose the following normalized routes beneath its configured HTTPS base URL:

| MAX Backend route | Method | Required behavior |
| --- | --- | --- |
| `/servers` | GET | List only servers belonging to the linked customer. |
| `/servers/{resourceId}` | GET | Return server metadata and software/startup details. |
| `/servers/{resourceId}/console?limit=N` | GET | Return recent console output; internally use the Pterodactyl WebSocket flow. |
| `/servers/{resourceId}/files?path=/` | GET | List a directory. |
| `/servers/{resourceId}/files/read?path=/server.properties` | GET | Read an allowed text file. |
| `/servers/{resourceId}/plugins/install` | POST | Install a verified compatible plugin after confirmation. |
| `/servers/{resourceId}/config` | PUT | Back up and write the requested configuration file. |
| `/servers/{resourceId}/actions` | POST | Start, stop, or restart after confirmation. |

Every successful connector response should be JSON. Return either the data object directly or `{"data": {...}}`. For errors, return a safe JSON error shape such as `{"error":{"code":"PTERODACTYL_FORBIDDEN","message":"The panel denied this operation."}}`; do not return secrets, upstream authorization headers, stack traces, signed upload URLs, or raw provider credentials.

### Authentication and tenant isolation

- Validate the short-lived MAX connector bearer token on every request.
- Resolve the linked Vyranium customer account from the validated token; never trust a customer ID supplied in the request body.
- Store each customer's Pterodactyl Client API key encrypted at rest.
- Enforce that each `resourceId` belongs to the linked customer by using that customer's Client API key and listing/validating the server before acting.
- Use HTTPS only, strict timeouts, no redirects, rate-limit handling, and bounded response sizes.
- Do not ask customers for their panel password. Do not use a shared provider Application API key for customer operations.
- Honor the consented MAX scopes. The connector token is not a Pterodactyl API key; use the stored customer Client API key for upstream Pterodactyl calls.
- Audit read and write operations. Require explicit MAX confirmation for plugin installation, file/config writes, console commands that mutate state, and power actions.

## Current MAX Backend integration points

The generic hosting tools already exist in `src/services/tools.service.ts`:

- `hosting.links.list`
- `hosting.servers.list`
- `hosting.server.inspect`
- `hosting.console.read`
- `hosting.files.list`
- `hosting.files.read`
- `hosting.plugins.install`
- `hosting.config.write`
- `hosting.server.control`

The current implementation already obtains a short-lived partner connector token from MAX Auth, calls the partner's normalized routes, and records tool execution audit events. This document defines the Vyranium/Pterodactyl adapter contract those routes must satisfy; it does not claim that Vyranium has deployed the connector or that a customer account is currently connected.

## Open items for Vyranium

1. Confirm whether the panel is Pterodactyl 1.x or 2.x and provide the exact panel/API origin.
2. Confirm Client API key creation and whether customer API access is enabled.
3. Confirm whether the provider can host the normalized connector routes above, or whether MAX should host the adapter after MAX Auth securely stores customer Client API credentials.
4. Provide a test customer account/server and API documentation for any Vyranium-specific extensions.

## MAX-hosted adapter implementation status

MAX Backend now has an isolated Pterodactyl Client API adapter in
`src/services/pterodactyl.service.ts`. The adapter currently implements:

- Customer-key authenticated server listing, server inspection and resource usage.
- Start, stop and restart requests using the native Pterodactyl power endpoint.
- Directory listing and bounded text-file reads.
- Strict Vyranium panel-origin validation, server identifier validation, sensitive-path blocking,
  no redirects, request timeouts, bounded response bodies and sanitized upstream errors.

The adapter is deliberately not yet wired into the hosting tools. The current MAX Auth
partner-link contract does not expose a verified way for MAX Backend to retrieve or persist
a customer's Pterodactyl Client API key. Do not add a key to a browser request, chat message,
ordinary partner-link metadata, or an unencrypted MAX Backend column.

Before enabling the adapter, MAX Auth must provide a secure customer credential-link contract:
a user-authorized connection flow, encrypted-at-rest credential storage, scoped retrieval for
MAX Backend service-to-service calls, revocation/deletion, and audit metadata. The credential
must be scoped to the customer panel account and must never be returned to MAX Chat.

Console WebSocket access, file writes/backups, uploads, and plugin workflows remain separate
follow-up work. In particular, the adapter does not claim plugin installation is a native
Pterodactyl API operation.
