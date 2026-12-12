# VyraniumCloud MAX Minecraft Assistant Integration

The MAX Backend exposes a server-to-server endpoint for the VyraniumCloud webchat.

## Endpoint

`POST https://api.max-ai.name.ng/api/v1/integrations/vyranium/chat`

Authentication uses a dedicated bearer token. Configure the same randomly generated secret as `VYRANIUM_INTEGRATION_TOKEN` in MAX Backend and in the VyraniumCloud backend. Never expose it in browser JavaScript, public repositories, client-side environment variables, or logs.

Generate a secret with:

```bash
openssl rand -hex 32
```

## Request

```http
Authorization: Bearer <VYRANIUM_INTEGRATION_TOKEN>
Content-Type: application/json
```

```json
{
  "latestContent": "My Paper server crashes during startup",
  "messages": [
    { "role": "user", "content": "My Paper server crashes during startup" }
  ]
}
```

- `messages`: ordered conversation history, using `user` and `model` roles.
- `latestContent`: must exactly match the final user message.
- Maximum 20 turns; each message is limited to 8,000 characters.
- The caller should send only the relevant recent conversation history.

## Response

```json
{
  "success": true,
  "data": {
    "reply": "Please share your Paper version and the startup error around the first exception.",
    "provider": "gemini",
    "model": "configured-model"
  }
}
```

The VyraniumCloud backend should return `data.reply` to its existing webchat frontend using its current response contract.

## Security and capability boundaries

- This is a server-to-server endpoint; browser clients must continue calling the VyraniumCloud backend.
- The endpoint does not grant access to MAX user accounts, memories, connected apps, or private MAX data.
- MAX provides Minecraft-specific guidance but has no direct access to VyraniumCloud server consoles, files, player accounts, billing, or live server status.
- Do not send passwords, panel credentials, API keys, private tokens, or other secrets in chat history.
- Apply request rate limits and abuse controls at the VyraniumCloud backend and hosting edge.
