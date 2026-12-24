# Export Pi Web models over HTTP

Pi Web can serve chat models from its global Pi configuration to compatible clients without creating agent sessions. It uses the models' existing Pi credentials and upstream protocols, regardless of which client-facing endpoint you use.

## Enable

### In Settings

Start Pi Web with `PI_WEB_PASSWORD` configured and sign in. Open **Settings → Model API**, create a named API key for each client, then select the global models each key can access. A new key has no model access unless the server-wide environment override is set. Copy a key when it is created: the full value is not shown again. Select a key in the sidebar and use **Manage models** to edit its permissions. Older keys retain separate copies of the former shared list. Settings persist in `model-api.json` under the Pi agent directory as key hashes, display metadata and model lists. Changes take effect for new requests without a restart. Removing a key revokes only that key; an already running request is not stopped. The API stays disabled if no model is selected or if no key remains.

Under **How to connect**, choose a protocol and model, then copy the SDK base URL and a cURL or Python example. Only models available to the selected key appear in the examples and its `/v1/models` response. On the client machine, set `PI_WEB_MODEL_API_KEY` to the full key you copied. The examples use the address you opened in your browser; if you use an SSH tunnel, the client must be able to reach the same tunnel.

### From the server environment

Both settings can still be provided by the **Pi Web process environment**. `PI_WEB_MODEL_API_MODELS`, when set, overrides every key's allowlist (an explicit empty value disables export); unset it to use the saved per-key lists. `PI_WEB_MODEL_API_KEY` adds one independent key whose secret cannot be displayed or removed from the browser. Without the override, you can edit its model list in Settings. Generate a dedicated random key; do not reuse your web password or an upstream key. Model references are exact, comma-separated `provider/model-id` strings, not globs.

```sh
export PI_WEB_MODEL_API_KEY="$(openssl rand -hex 32)"
export PI_WEB_MODEL_API_MODELS='anthropic/claude-sonnet-4-6,my-provider/org/my-model'
npm run dev
```

Replace the example model references with yours. Only available models explicitly listed are exported. Project-only providers and providers that require an agent session are not supported. Share each key only with trusted clients; it grants use of that key's allowed models under the server's accounts. Serve remote clients over HTTPS or a trusted VPN; do not expose the entire Pi Web service just to publish these paths. The model API key does not grant access to browser, agent or terminal routes, and browser login does not grant access to the model API. The existing host/origin checks apply; there is no cross-origin browser API, rate limiting or budget enforcement here.

| Endpoint | Authentication |
| --- | --- |
| `GET /v1/models` | `Authorization: Bearer <key>` or `x-api-key` |
| `POST /v1/chat/completions` | `Authorization: Bearer <key>` |
| `POST /v1/responses` | `Authorization: Bearer <key>` |
| `POST /v1/messages` | `x-api-key: <key>` (or Bearer) |

For OpenAI-compatible SDKs use `http://127.0.0.1:30141/v1` as the base URL; for the Anthropic SDK use `http://127.0.0.1:30141` (its SDK appends `/v1/messages`).

```sh
curl http://127.0.0.1:30141/v1/models \
  -H "Authorization: Bearer $PI_WEB_MODEL_API_KEY"

curl http://127.0.0.1:30141/v1/chat/completions \
  -H "Authorization: Bearer $PI_WEB_MODEL_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"anthropic/claude-sonnet-4-6","messages":[{"role":"user","content":"Say hello"}],"stream":true}'
```

## Prompt cache affinity

Send `X-Session-Id` on each generation request, reusing it for the same conversation and changing it for a new one. `Session-Id` and `session_id` are also recognized, in that order after `X-Session-Id`. Chat Completions and Responses can instead set `prompt_cache_key` in the JSON body. A session header takes precedence over the body key. Use non-blank strings of at most 256 characters (`400` otherwise).

Pi Web derives an opaque upstream session ID per client API key, model and identifier. Without an identifier, it requests no prompt caching. With one, it asks the provider for short retention. This does not store answers or replace conversation history: resend the history and keep the prompt prefix and tools stable. Hits depend on the upstream model. Inspect `usage.prompt_tokens_details.cached_tokens` (Chat), `usage.input_tokens_details.cached_tokens` (Responses) or `usage.cache_read_input_tokens` (Messages).

## Supported subset

- Non-streaming JSON and streaming SSE, with text, function tools, tool results, and token usage. Chat SSE usage requires `stream_options.include_usage: true`.
- Inline base64 images on models that accept images. No remote image URLs or file IDs.
- Calls are stateless. Send the required conversation history, including assistant function calls and their results. Pi Web does not execute these tools or save the conversation. Responses does not implement `previous_response_id`, stored responses, background mode or hosted tools. Only `auto` and `none` tool selection are supported. Other API endpoints, WebSocket, provider-specific thinking blocks and strict structured outputs are not implemented. This is a compatibility subset, not a drop-in replacement for every SDK feature or coding client.
- A disabled API or unavailable model returns `404`; invalid credentials `401`; an untrusted request `403`; unsupported request features `400`; oversized bodies `413`; upstream failures `502` or `504` before streaming, otherwise a protocol stream failure. Upstream credentials and raw provider errors are not returned to clients.
