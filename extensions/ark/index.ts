import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { Api, Model, OAuthAuth, OAuthCredential, Provider, StreamOptions, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { getApiProvider } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const connector = "https://ark.bytedance.net/api/bff/ark-connector";
const iam = "https://iam.bytedance.net/agentplan/v1/credential-resolve-with-delegation";
const cn = "https://ark-cn-beijing.bytedance.net";
const international = "https://ark-ap-southeast.byteintl.net";
const clientHeaders = {
  "X-Ark-Client": "arkcli", "X-Ark-Client-OS": "linux",
  "X-Ark-Client-Version": "1.0.97", "X-Ark-Connector": "1",
};
const name = "Ark Agent Plan";
const paths = new Map([
  ["openai-responses", "/api/plan/v3/responses"],
  ["anthropic-messages", "/api/plan/v1/messages"],
  ["openai-completions", "/api/plan/v3/chat/completions"],
]);

function required(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing Ark ${field}`);
  return value;
}

// The IAM endpoint, not a model entry or a client request, selects the gateway.
function gateway(value: unknown): string | undefined {
  if (value == null || value === "") return;
  const url = URL.parse(required(value, "gateway"));
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
    !/^ark(?:-[a-z0-9-]+)?\.(?:bytedance|byteintl)\.net$/.test(url.hostname)) {
    throw new Error("Invalid Ark gateway");
  }
  return url.href.replace(/\/+$/, "");
}

async function post(url: string, signal: AbortSignal, bearer?: string, body?: object) {
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    headers: { ...clientHeaders, ...(bearer && { Authorization: `Bearer ${bearer}` }),
      ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  // Never include a credential response in diagnostics returned to the browser.
  const data: Record<string, unknown> | null = await response.json().catch(() => null);
  if (url === `${connector}/poll` && (data?.error === "authorization_pending" || data?.error === "slow_down")) return data;
  if (!response.ok || !data || typeof data !== "object") {
    if (url === `${connector}/jwt` && [401, 403].includes(response.status)) throw new Error("Ark session expired. Sign in again.");
    throw new Error(`Ark authorization failed (HTTP ${response.status})`);
  }
  return data;
}

function expiry(asi: string) {
  // This is only a scheduling hint. Ark validates the credential on every call.
  try {
    const { exp } = JSON.parse(Buffer.from(asi.split(".")[1], "base64url").toString());
    if (Number.isSafeInteger(exp) && exp > 0) return exp * 1000;
  } catch { /* Opaque ASI: use the same conservative lifetime as Ark Connector clients. */ }
  return Date.now() + 2 * 3600_000;
}

async function exchange(refresh: string, loginId: string, signal: AbortSignal): Promise<OAuthCredential> {
  const { jwt } = await post(`${connector}/jwt`, signal, required(refresh, "session token"));
  const result = await post(iam, signal, required(jwt, "JWT"), { agent_name: "asi-desktop" });
  const value = result.credential;
  const nested = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  const access = required(typeof value === "string" ? value : nested?.credential || nested?.token, "ASI");
  return { type: "oauth", refresh, access, expires: expiry(access), gateway: gateway(result.base_url), loginId };
}

const login: OAuthAuth["login"] = async (interaction) => {
  const signal = AbortSignal.any([interaction.signal, AbortSignal.timeout(5 * 60_000)]);
  const start = await post(`${connector}/login?cloud-locale=zh`, signal);
  const url = URL.parse(required(start.authorization_url, "authorization URL"));
  const poll = required(start.poll_token, "poll token");
  if (!url || url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid Ark authorization URL");
  interaction.notify({ type: "auth_url", url: url.href });
  for (;;) {
    const result = await post(`${connector}/poll`, signal, poll);
    if (result.session_token) return exchange(required(result.session_token, "session token"), randomUUID(), signal);
    if (result.error && result.error !== "authorization_pending" && result.error !== "slow_down") {
      throw new Error("Ark sign-in was declined");
    }
    await delay(result.error === "slow_down" ? 5000 : 2000, undefined, { signal });
  }
};

async function waitForRenewal(renewal: Promise<void>, signal: AbortSignal) {
  const { promise, reject } = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () => reject(signal.reason));
  try {
    await Promise.race([renewal, promise]);
  } finally {
    listener[Symbol.dispose]();
  }
}

async function seatNotFound(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  const reader = response.clone().body?.getReader();
  if (!reader) return false;
  const decoder = new TextDecoder();
  let reason = "", remaining = 64 * 1024;
  try {
    while (remaining > 0) {
      const { value, done } = await reader.read();
      if (done) break;
      reason += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.byteLength;
      if (/seat not found/i.test(reason)) return true;
    }
    return false;
  } finally {
    // The original stream may still be returned to Pi for error handling.
    void reader.cancel().catch(() => {});
  }
}

// One connection per credential, never per conversation. Pi handles scheduled
// OAuth renewal under its auth.json lock. A prematurely rejected ASI can also
// be replaced in this runtime without replaying a partially consumed stream.
class ArkConnection {
  readonly original: string;
  readonly loginId: string;
  private ticket: OAuthCredential;
  private renewal?: Promise<void>;
  private fallback = cn;

  constructor(credential: OAuthCredential) {
    this.original = credential.access;
    this.loginId = required(credential.loginId, "login ID");
    this.ticket = credential;
  }

  get base() {
    return gateway(this.ticket.gateway) ?? this.fallback;
  }

  private async renew(failed: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (failed !== this.ticket.access) return;
    // Cancellation stops this caller waiting, not a shared exchange another
    // conversation needs. The exchange has its own hard deadline.
    this.renewal ??= exchange(this.ticket.refresh, this.loginId, AbortSignal.timeout(30000))
      .then(next => { this.ticket = next; })
      .finally(() => { this.renewal = undefined; });
    await waitForRenewal(this.renewal, signal);
  }

  async request(path: string, init: RequestInit & { signal: AbortSignal }, send = fetch): Promise<Response> {
    const { signal } = init;
    if (this.ticket.expires <= Date.now()) await this.renew(this.ticket.access, signal);
    let renewed = false, switched = false;
    for (;;) {
      signal.throwIfAborted();
      const headers = new Headers(init.headers);
      for (const key of ["x-api-key", "api-key", "cookie", "host", "content-length"]) headers.delete(key);
      for (const [key, value] of Object.entries(clientHeaders)) headers.set(key, value);
      const used = this.ticket.access;
      const base = this.base;
      const canSwitch = !this.ticket.gateway && base === cn && !switched;
      headers.set("authorization", `Bearer ${used}`);
      const response = await send(base + path, { ...init, headers, redirect: "error" });
      if (response.status === 401 && !renewed) {
        await response.body?.cancel();
        await this.renew(used, signal);
        if (used === this.ticket.access) throw new Error("Ark rejected the credential. Sign in again.");
        renewed = true;
      } else if (canSwitch && await seatNotFound(response)) {
        void response.body?.cancel().catch(() => {});
        this.fallback = international;
        switched = true;
      } else {
        return response;
      }
    }
  }
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const thinkingLevels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

function arkThinkingLevelMap(effort: unknown): ThinkingLevelMap | undefined {
  const levels = record(effort)?.supported_levels;
  if (!Array.isArray(levels)) return;
  const supported = new Set(levels);
  if (!thinkingLevels.some(level => supported.has(level))) return;

  // Ark calls off "none". Don't offer it when the model doesn't advertise it.
  const map: ThinkingLevelMap = { off: supported.has("none") ? "none" : null };
  for (const level of thinkingLevels) map[level] = supported.has(level) ? level : null;
  return map;
}

function chatModel(row: Record<string, unknown>, base: string): Model<Api> | undefined {
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (!id) return;
  const supported = row.api_supported;
  let api: Api;
  if (supported === undefined) api = "openai-completions";
  else if (!supported || typeof supported !== "object") return;
  else if ("responses" in supported && supported.responses === true) api = "openai-responses";
  else if ("messages" in supported && supported.messages === true) api = "anthropic-messages";
  else if ("chat/completions" in supported && supported["chat/completions"] === true) api = "openai-completions";
  else return; // e.g. images/generations only

  const modalities = record(row.modalities);
  const advertisedInput = modalities?.input_modalities ?? row.input_modalities;
  const input = Array.isArray(advertisedInput)
    ? (["text", "image"] as const).filter(modality => advertisedInput.includes(modality))
    : ["text" as const];
  const output = modalities?.output_modalities;
  if (!input.length || (Array.isArray(output) && !output.includes("text"))) return;

  const limits = record(row.token_limits);
  const contextWindow = positive(row.context_window, positive(limits?.context_window, 128000));
  const maxTokens = positive(row.max_output_tokens, positive(limits?.max_output_token_length, Math.min(8192, contextWindow)));
  const anthropic = api === "anthropic-messages";
  const thinkingLevelMap = arkThinkingLevelMap(row.effort);
  const cache = record(record(row.features)?.cache);
  const sessionCache = cache?.session_cache !== false;
  const prefixCache = cache?.prefix_cache !== false;
  return {
    type: "chat", provider: "ark", id, api,
    name: typeof row.name === "string" && row.name.trim() ? row.name.trim() : id,
    baseUrl: anthropic ? `${base}/api/plan` : `${base}/api/plan/v3`,
    contextWindow,
    maxTokens,
    input,
    reasoning: thinkingLevelMap !== undefined || row.reasoning === true,
    ...(thinkingLevelMap && { thinkingLevelMap }),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    // "openrouter" selects the X-Session-Id header format only. Pi owns
    // session affinity, prompt_cache_key and cache_control (including opt-out).
    compat: {
      ...(api === "openai-responses"
        ? { sessionAffinityFormat: sessionCache ? "openrouter" : "openai-nosession" }
        : { sessionAffinityFormat: "openrouter", sendSessionAffinityHeaders: sessionCache }),
      ...(anthropic
        ? { supportsMidConvoSystemMessages: false }
        : { promptCacheKeyMode: prefixCache ? "enabled" : "disabled" }),
    },
  };
}

export default function ark(pi: ExtensionAPI) {
  let models: Model<Api>[] = [];
  let active: ArkConnection | undefined;
  function connect(credential: OAuthCredential) {
    if (!active || active.original !== credential.access || active.loginId !== credential.loginId) {
      active = new ArkConnection(credential);
    }
    return active;
  }

  function dispatch(model: Model<Api>, options?: StreamOptions) {
    const connection = active;
    const path = paths.get(model.api);
    const api = getApiProvider(model.api);
    if (!connection || connection.original !== options?.apiKey) throw new Error("Sign in to Ark Agent Plan");
    if (!api || !path) throw new Error("Unsupported Ark chat API");
    // Reuse the SDK's serializers, streaming, tool calls and usage accounting.
    // Only send ASI from our transport; never give a model URL a credential.
    const transport: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      return connection.request(path + new URL(request.url).search, {
        method: "POST", headers: request.headers, signal: request.signal,
        body: typeof init?.body === "string" ? init.body : await request.text(),
      }, options.fetch);
    };
    return { api, options: { ...options, apiKey: "ark", fetch: transport } };
  }

  const provider: Provider = {
    id: "ark", name, chatApis: [...paths.keys()],
    auth: { oauth: {
      name, isSubscription: true, login,
      refresh: (credential, signal) => exchange(credential.refresh, required(credential.loginId, "login ID"), signal),
      async toAuth(credential) {
        connect(credential);
        return { apiKey: credential.access };
      },
    } },
    getModels: () => models,
    async refreshModels({ credential, allowNetwork, signal, stored, publish }) {
      if (credential?.type !== "oauth" || typeof credential.loginId !== "string") {
        await publish({ update: () => { models = []; active = undefined; } });
        return;
      }
      const source = `ark:${credential.loginId}`;
      if (!allowNetwork) {
        const catalog = stored?.source === source ? stored.models.filter((m): m is Model<Api> =>
          m.provider === "ark" && m.type === "chat" && paths.has(m.api)) : [];
        await publish({ update: () => {
          models = catalog;
          if (active?.loginId !== credential.loginId) active = undefined;
        } });
        return;
      }
      const connection = connect(credential);
      const response = await connection.request("/api/plan/v3/models", {
        method: "GET", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok) throw new Error(`Ark model discovery failed (HTTP ${response.status})`);
      const payload = await response.json().catch(() => null);
      if (!Array.isArray(payload?.data)) throw new Error("Invalid Ark model catalog");
      const byId = new Map<string, Model<Api>>();
      for (const row of payload.data) {
        if (!row || typeof row !== "object") continue;
        const model = chatModel(row, connection.base);
        if (model) byId.set(model.id, model);
      }
      const catalog = [...byId.values()];
      await publish({ persist: { source, models: catalog }, update: () => { models = catalog; } });
    },
    stream(model, context, options) {
      const request = dispatch(model, options);
      return request.api.stream(model, context, request.options);
    },
    streamSimple(model, context, options) {
      const request = dispatch(model, options);
      return request.api.streamSimple(model, context, { ...options, ...request.options });
    },
  };
  pi.registerProvider(provider);
}
