# Ark Agent Plan for Pi

`ark` is a Pi provider that connects directly to Ark Connector, IAM and the Ark Agent Plan model gateway. It needs an eligible account and network access to those services from the Pi Web server. No proxy process, local port, proxy key, extra packages or separate credential files are required.

## Install and sign in

From the Pi Web checkout:

```sh
agent_dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
mkdir -p "$agent_dir/extensions"
cp -i extensions/ark/index.ts "$agent_dir/extensions/ark.ts"
```

1. Run `/reload` or restart Pi Web. If upgrading from the earlier proxy-based extension, replace the old file rather than loading both. Remove obsolete proxy environment settings from the launcher. The new extension ignores them.
2. Go to **Settings → Models → Add Provider → Ark Agent Plan** and sign in. Open the authorization link and approve it in your browser within five minutes. The extension polls for completion; no pasted code or callback port is needed. In the CLI use `/login` and choose Ark Agent Plan.
3. In **Ark Agent Plan**, press **Refresh catalog** and choose an available model. Enable it first if your model list is restricted. In the CLI open `/model`. Refresh after each new sign-in: the previous login's catalog is deliberately not reused.

Pi manages the OAuth credential in its private `auth.json`. The Ark session token is used only to request a JWT, which IAM exchanges for an ASI. Only the ASI goes to the model gateway. Pi refreshes expiring credentials on demand. A gateway 401 triggers one renewal and retry before streaming. If the Ark session itself expires, sign in again. The IAM gateway takes precedence. If IAM supplies no gateway, the extension tries the domestic gateway and switches to the international gateway only for a 403 reporting `seat not found`.

## Models and caching

`GET /api/plan/v3/models` runs on network-enabled catalog refreshes. Normal Pi Web reads restore the login-specific snapshot in `models-store.json` without contacting Ark. Each model keeps its Ark ID and uses the first supported protocol below:

| Ark capability | Gateway path | Cache hints |
| --- | --- | --- |
| `responses` | `/api/plan/v3/responses` | `prompt_cache_key` |
| `messages` | `/api/plan/v1/messages` | `cache_control` |
| `chat/completions` | `/api/plan/v3/chat/completions` | `prompt_cache_key` |

The extension reads `modalities.input_modalities` and exposes the intersection with Pi chat's supported inputs (`text`, `image`). Ark may also advertise audio and video, which Pi chat cannot send. Image-generation-only entries aren't chat models. Context and output limits come from `context_window` and `max_output_tokens`, with `token_limits` as a fallback. Pi has no separate model fields for Ark's input and reasoning token caps. The provider does not convert Ark's `display_factor` into monetary costs.

Thinking levels come from Ark's `effort.supported_levels`; Off is offered if Ark lists `none`. If you installed an older extension, replace it, run `/reload`, then refresh the Ark catalog to pick up these capabilities and reselect the model in open chats.

With prompt caching enabled, `X-Session-Id` and the protocol-specific hints are preserved across turns and credential retries. An explicit `features.cache.session_cache: false` disables Ark's `X-Session-Id` hint. For Responses and Chat Completions, `prefix_cache: false` disables `prompt_cache_key`. The Ark login token is **not** a conversation ID. `cacheRetention: "none"` disables those hints. For calls via [Pi Web's Model API](../../docs/model-api.md), reuse a distinct `X-Session-Id` per conversation and resend the history. Upstream hits depend on model support, prefix length, stable tools and history, and expiry. Check the cache-read count in Pi or in the response usage; the extension does not cache responses locally.

## Offline integration test

```sh
node --experimental-strip-types --test lib/ark-provider.integration.test.mjs
```

Uses a temporary Pi agent directory and simulated Ark endpoints. No real credentials or paid calls are involved.
