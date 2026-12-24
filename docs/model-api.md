# Export Pi Web models over HTTP

Pi Web can serve chat models from its global Pi configuration to compatible clients without creating agent sessions. It uses the models' existing Pi credentials and upstream protocols, regardless of which client-facing endpoint you use.

## Enable

### In Settings

Start Pi Web with `PI_WEB_PASSWORD` configured and sign in. Open **Settings → Model API**, create a named API key for each client, then select the global models each key can access. A new key has no model access unless the server-wide environment override is set. Copy a key when it is created: the full value is not shown again. Select a key in the sidebar and use **Manage models** to edit its permissions. Older keys retain separate copies of the former shared list. Settings persist in `model-api.json` under the Pi agent directory as key hashes, display metadata and model lists. Changes take effect for new requests without a restart. Removing a key revokes only that key; an already running request is not stopped. The API stays disabled if no model is selected or if no key remains.

The **Supported models** table pairs the actual Pi model with the public ID clients use. Choose **Rename** on an enabled row, enter a unique ID for this key, and save. For example, export `ark/gpt-6.2-sol` as `assistant`: clients see `assistant` in `/v1/models`, send `"model": "assistant"`, and receive that same ID in JSON and streaming responses. The original ID no longer works for that mapping. Clear the field and save to restore the original ID. Removing a model from a key also removes its alias. Other keys and Pi's own model IDs do not change.

Under **How to connect**, choose a protocol and model, then copy the SDK base URL and a cURL or Python example. Only models available to the selected key appear in the examples and its `/v1/models` response. On the client machine, set `PI_WEB_MODEL_API_KEY` to the full key you copied. The examples use the address you opened in your browser; if you use an SSH tunnel, the client must be able to reach the same tunnel.

### From the server environment

Both settings can still be provided by the **Pi Web process environment**. `PI_WEB_MODEL_API_MODELS`, when set, overrides every key's allowlist and aliases with the exact IDs supplied (an explicit empty value disables export); unset it to use the saved per-key lists. `PI_WEB_MODEL_API_KEY` adds one independent key whose secret cannot be displayed or removed from the browser. Without the override, you can edit its model list in Settings. Generate a dedicated random key; do not reuse your web password or an upstream key. Model references are exact, comma-separated `provider/model-id` strings, not globs.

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

With an identifier, Pi Web derives an opaque upstream session ID per client API key, model and identifier and asks the provider for short retention. Without one, Pi Web adds a prompt-cache routing key for OpenAI Responses and Chat Completions at `https://api.openai.com`, and Codex Responses at `https://chatgpt.com`, regardless of which endpoint the client calls. For custom upstreams using those protocols, set `compat.promptCacheKeyMode: "enabled"` to opt in; use `"disabled"` to turn off the fallback for a model. The fallback is scoped to the client key, model and prompt through the first user message and does not share an upstream session. Other upstream protocols, including Azure Responses, still need an explicit identifier for Pi Web to request caching.

Prompt caching does not store answers or replace conversation history: resend the history and keep the prompt prefix and tools stable. Hits depend on the upstream model. Inspect `usage.prompt_tokens_details.cached_tokens` (Chat), `usage.input_tokens_details.cached_tokens` (Responses) or `usage.cache_read_input_tokens` (Messages).

## Supported subset

- Non-streaming JSON and streaming SSE, with text, function tools, tool results, and token usage. Chat SSE usage requires `stream_options.include_usage: true`.
- Inline base64 images on models that accept images. No remote image URLs or file IDs.
- `/v1/models` publishes `supported_efforts` and `supports_reasoning_off` for reasoning models. The effort names are the public Pi levels, not the upstream provider's aliases.
- `/v1/responses` forwards `reasoning.effort`. For Responses-family upstreams it can also relay provider-produced summaries (`reasoning.summary`) and opaque history (`include: ["reasoning.encrypted_content"]`). Resend encrypted reasoning items together with their following outputs, unchanged, to the same model. Pi Web does not synthesize summaries or expose raw Responses reasoning. `text.verbosity` requires a Responses-family upstream.
- `/v1/messages` accepts `thinking` and `output_config.effort`. Native Anthropic upstreams can return signed thinking blocks for replay. Enabled thinking with an explicit token budget requires an Anthropic upstream; adaptive effort can map to other reasoning models. Tool `eager_input_streaming` and `cache_control` hints are accepted for compatibility; Pi Web uses its own stream encoder and the cache affinity described above.
- Chat Completions, Responses and Messages support automatic, disabled, required and named function-tool selection, disabling parallel tool calls, and `top_p` on compatible OpenAI-family and Anthropic upstreams. Strict **tool arguments** require an upstream model that supports strict tools; `strict: true` is not downgraded to best effort. Provider-specific constraints still apply.
- Calls are stateless. Resend the conversation history, including assistant tool calls and their results. Pi Web does not execute tools or save conversations. `previous_response_id`, stored responses, background mode, hosted tools, strict response schemas and WebSocket are not implemented. Use `openai-responses` with the `/v1` base URL to call another Pi Web, even if the exported model is backed by Codex. The private ChatGPT Codex endpoint and login protocol are not exposed.
- A disabled API or unavailable model returns `404`; invalid credentials `401`; an untrusted request `403`; unsupported request features `400`; oversized bodies `413`; upstream failures `502` or `504` before streaming, otherwise a protocol stream failure. Upstream credentials and raw provider errors are not returned to clients.
