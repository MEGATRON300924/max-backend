# MAX AI Ecosystem Backend

The central backend for MAX AI. MAX Auth remains the identity and connector authority. This service provides the AI brain, memory, tool orchestration, voice, cloud, browser, Store, Studio, Security, Pay and ecosystem APIs.

## Services

- MAX AI — Google Gemini-powered chat, conversations, memory, streaming and tool calling. Gemini 3.5 Flash-Lite is the only supported AI model provider.
- MAX Voice — ElevenLabs Scribe STT and ElevenLabs TTS.
- MAX Music — Spotify through MAX Auth; provider credentials stay in MAX Auth.
- MAX Connect — unified connector status/connect/disconnect bridge to MAX Auth.
- MAX Cloud — authenticated per-user file storage with quotas and checksums.
- MAX Browser — Gemini Google Search grounding and URL Context (currently still requires GEMINI_API_KEY).
- MAX Store — optional read bridge to TTFL Store.
- MAX Studio — authenticated generation workflows.
- MAX Security — MAX Auth audit, usage, device and session bridge.
- MAX Pay — subscription entitlement and checkout configuration surface.
- MAX OS — ecosystem service manifest for clients.
- MAX Home — optional device/home execution bridge.

## Authentication

MAX Auth signs the access token. This backend validates it through MAX Auth JWKS. OAuth provider credentials are not duplicated here. Google and Spotify requests are routed through the MAX Auth internal service bridge.

## Run on Alpine

See docs/ALPINE.md. Docker and systemd are not required.

## Configuration

Set GEMINI_API_KEY to enable Google Gemini and GEMINI_MODEL to choose a supported model (default: gemini-3.5-flash-lite). Gemini is the only AI provider; there is no fallback. MAX Browser also uses GEMINI_API_KEY for Google Search grounding and URL Context. Set DATABASE_URL and MAX Auth JWKS/service-token settings. Set ElevenLabs credentials for voice. Set MAX_CLOUD_STORAGE_PATH for Cloud. Set MAX_STORE_API_URL only when TTFL Store discovery should be enabled. Set MAX_PAY_CHECKOUT_URL when an external checkout page is ready.

### Mobile chat attachment support

The authenticated conversation stream accepts up to three previously signed and completed image attachment IDs. It verifies that each image belongs to the authenticated user and the target conversation, and links the attachments to the persisted user message so conversation history returns their metadata and secure preview URLs. Accepted image formats and the 10 MB per-image limit are enforced by the attachment-sign/complete endpoints. Detailed activity updates continue to stream through the `activity` SSE event from the shared orchestrator contract.


The Android client also uses the authenticated `/api/v1/cloud/files` upload and download endpoints for PDF, text, Markdown, CSV, JSON and HTML documents. Chat messages may include bounded `documentContext` plus MAX Cloud file references; the stream route verifies every referenced Cloud file belongs to the authenticated user, stores the context in message metadata, and restores it for later turns. `POST /api/v1/cloud/files/:id/analyze` analyses a user's own PDF through Gemini after verifying ownership and file integrity. This endpoint does not expose storage credentials or accept arbitrary external file URLs.


## Live football match cards

MAX Chat can request a structured live/upcoming/recent fixture from the public `/api/v1/football/match` endpoint. The provider key is optional at startup and must be configured server-side. PitchAPI is selected automatically when `PITCHAPI_API_KEY` is present (or explicitly with `FOOTBALL_DATA_PROVIDER=pitchapi`); otherwise the service uses API-Football with `API_FOOTBALL_KEY`. Both keys stay on MAX Backend and are never exposed to the browser. PitchAPI match summaries are resolved from a bounded UTC date window because its public API does not offer team-name search; date results are cached for ten minutes and live snapshots for 25 seconds. PitchAPI's free tier documents 15,000 requests/day and a 60 requests/minute live-snapshot limit, so MAX's client refresh cadence must remain conservative. The public endpoint applies a per-IP request limit. If the provider is not configured or a fixture cannot be verified, MAX Chat must not fabricate a score.


### PitchAPI pass-network analytics

For a match resolved by PitchAPI, MAX clients can request the starting-XI passing graph from `GET /api/v1/football/match/network?fixtureId=m_XXXXXX`. The opaque PitchAPI match ID comes from the `id` field returned by `/api/v1/football/match`. The backend calls PitchAPI's `/v1/matches/{id}/advanced/network` endpoint using the server-side key and caches the result for 15 minutes. This endpoint is optional and is not called during ordinary score lookups. The network describes each team's passing circulation up to its first substitution; if PitchAPI returns `ANALYTICS_UNAVAILABLE`, MAX reports that analytics are not yet available rather than treating the fixture as missing.

- PitchAPI: https://pitchapi.dev/docs and https://pitchapi.dev/docs/live
- API-Football: https://www.api-football.com/documentation-v3


### Football provider selection

For a free PitchAPI setup, set `PITCHAPI_API_KEY` in the MAX Backend deployment environment. PitchAPI is selected automatically when that key is present. To force a provider, set `FOOTBALL_DATA_PROVIDER=pitchapi` or `FOOTBALL_DATA_PROVIDER=api-football`; the latter requires `API_FOOTBALL_KEY`. Never add either provider key to MAX Chat, browser JavaScript, or a committed environment file. PitchAPI's team-name lookup is implemented by searching its UTC date catalogue because the provider documents no team-search endpoint. The initial uncached discovery checks three previous UTC dates, the current date and seven upcoming dates; subsequent refreshes use the returned opaque match ID and the cached live snapshot.
