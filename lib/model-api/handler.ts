import { createHmac, randomUUID } from "node:crypto";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { promptCacheRouting } from "./prompt-cache-routing";
import { isApiRequestAllowed, hasJsonContentType } from "../request-security";
import { isRecord } from "../is-record";
import { decodeRequest, ModelApiError, type Protocol } from "./request";
import { createEventEncoder, encodeMessage, errorBody, type ResponseMeta } from "./response";
import { authorizedModelRoutes } from "./settings-store";
import { applyWireOptions, isResponsesApi } from "./wire-options";
import { responsesTextIdentities } from "./reasoning";

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const INFERENCE_TIMEOUT_MS = 5 * 60_000;
const noStore = { "Cache-Control": "no-store" };
type Runtime = Pick<ModelRuntime, "getAvailable" | "streamSimple">;

function authorize(request: Request) {
  if (!isApiRequestAllowed(request)) throw new ModelApiError(403, "Untrusted request");
  const authorization = request.headers.get("authorization");
  const supplied = authorization ? /^Bearer ([^\s]+)$/i.exec(authorization)?.[1] : request.headers.get("x-api-key");
  return { routes: authorizedModelRoutes(supplied), key: supplied ?? "" };
}

// Only explicit client affinity may survive a request. Scope it to the caller
// and model; never pass an untrusted header or the client's API key upstream.
function cacheOptions(headers: Headers, body: Record<string, unknown>, key: string, model: string) {
  // A client may reuse a prompt template key across many conversations.
  // A conversation-specific header must take precedence over that shared key.
  const header = headers.get("x-session-id") ?? headers.get("session-id") ?? headers.get("session_id");
  for (const value of [header ?? undefined, body.prompt_cache_key]) {
    if (value !== undefined && (typeof value !== "string" || !value.trim() || value.length > 256)) {
      throw new ModelApiError(400, "Session identifier must be a non-empty string of at most 256 characters");
    }
  }
  const id = header ?? body.prompt_cache_key;
  if (id === undefined) return { sessionId: randomUUID(), cacheRetention: "none" } as const;
  const sessionId = createHmac("sha256", key).update(JSON.stringify([model, id])).digest("hex");
  return { sessionId, cacheRetention: "short" } as const;
}

export async function readModelApiBody(request: Request, maxBytes = MAX_BODY_BYTES) {
  if (!hasJsonContentType(request)) throw new ModelApiError(415, "Content-Type must be application/json");
  if (Number(request.headers.get("content-length")) > maxBytes) throw new ModelApiError(413, "Request body is too large");
  const reader = request.body?.getReader();
  if (!reader) throw new ModelApiError(400, "JSON request body required");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new ModelApiError(413, "Request body is too large");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")); } catch { throw new ModelApiError(400, "Invalid JSON request body"); }
  if (!isRecord(body)) throw new ModelApiError(400, "Request body must be an object");
  return body;
}

function failure(protocol: Protocol, error: unknown, signal: AbortSignal) {
  const { status, message } = error instanceof ModelApiError ? error
    : signal.reason?.name === "TimeoutError" ? { status: 504, message: "Model API request timed out" }
      : { status: 502, message: "Upstream model request failed" };
  // Provider errors may include account details, configured URLs or headers.
  return Response.json(errorBody(protocol, status, message), { status, headers: noStore });
}

export function createModelApi(getRuntime: () => Promise<Runtime>) {
  async function available(signal: AbortSignal) {
    const runtime = await getRuntime();
    signal.throwIfAborted();
    const models = await runtime.getAvailable(undefined, { signal });
    signal.throwIfAborted();
    return { runtime, models };
  }

  return {
    async list(request: Request) {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(INFERENCE_TIMEOUT_MS)]);
      try {
        const { routes } = authorize(request);
        const publicIds = new Map(Array.from(routes, ([id, target]) => [target, id]));
        const { models } = await available(signal);
        const data = models.flatMap((model) => {
          const target = `${model.provider}/${model.id}`;
          const id = publicIds.get(target);
          if (!id) return [];
          const levels = getSupportedThinkingLevels(model);
          return [{ id, object: "model", created: 0, owned_by: id === target ? model.provider : "pi-web",
            context_window: model.contextWindow, max_output_tokens: model.maxTokens,
            input_modalities: model.input, reasoning: model.reasoning,
            ...(model.reasoning ? { supported_efforts: levels.filter((level) => level !== "off"),
              supports_reasoning_off: levels.includes("off") } : {}) }];
        });
        return Response.json({ object: "list", data }, { headers: noStore });
      } catch (error) { return failure("chat", error, signal); }
    },
    async generate(protocol: Protocol, request: Request) {
      const stop = new AbortController();
      const signal = AbortSignal.any([request.signal, stop.signal, AbortSignal.timeout(INFERENCE_TIMEOUT_MS)]);
      try {
        const { routes, key } = authorize(request);
        const body = await readModelApiBody(request);
        if (typeof body.model !== "string" || !body.model) throw new ModelApiError(400, "model is required");
        const target = routes.get(body.model);
        if (!target) throw new ModelApiError(404, "Model is not available");
        const cache = cacheOptions(request.headers, body, key, target);
        const { runtime, models } = await available(signal);
        const selected = models.find((model) => `${model.provider}/${model.id}` === target);
        if (!selected) throw new ModelApiError(404, "Model is not available");
        const { context, options, wire: wireOptions, stream, includeUsage } = decodeRequest(protocol, body, selected);
        const prefix = protocol === "chat" ? "chatcmpl-" : protocol === "messages" ? "msg_" : "resp_";
        const meta: ResponseMeta = { id: prefix + randomUUID().replaceAll("-", ""), model: body.model,
          created: Math.floor(Date.now() / 1000), includeUsage, reasoning: wireOptions };
        const routeCache = cache.cacheRetention === "none" ? promptCacheRouting(key, target, context.messages) : undefined;
        const textIdentities = stream && wireOptions.encryptedReasoning && isResponsesApi(selected.api) ? responsesTextIdentities() : undefined;
        const upstream = runtime.streamSimple(selected, context, { ...options, signal, ...cache,
          ...(textIdentities ? { onProviderStreamEvent: textIdentities.push } : {}),
          onPayload(payload, model) {
            const routed = routeCache?.(payload, model);
            return Object.keys(wireOptions).length ? applyWireOptions(routed ?? payload, model, wireOptions) : routed;
          }, timeoutMs: INFERENCE_TIMEOUT_MS });
        if (!stream) {
          const message = await upstream.result();
          signal.throwIfAborted();
          if (message.stopReason !== "stop" && message.stopReason !== "toolUse" && message.stopReason !== "length") {
            throw new ModelApiError(502, "Upstream model request failed");
          }
          return Response.json(encodeMessage(protocol, meta, message), { headers: noStore });
        }

        const iterator = upstream[Symbol.asyncIterator]();
        let next = await iterator.next();
        signal.throwIfAborted();
        if (next.done || next.value.type !== "start") throw new ModelApiError(502, "Upstream model request failed");
        const wire = createEventEncoder(protocol, meta, textIdentities?.next);
        const utf8 = new TextEncoder();
        let first = true;
        const output = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              for (;;) {
                if (!first) next = await iterator.next();
                first = false;
                if (stop.signal.aborted) return;
                if (request.signal.aborted) { controller.close(); return; }
                signal.throwIfAborted();
                const frames = next.done ? wire.failure("Upstream stream ended before completion") : wire.encode(next.value);
                if (frames.length) controller.enqueue(utf8.encode(frames.join("")));
                if (next.done || next.value.type === "done" || next.value.type === "error") {
                  controller.close();
                  return;
                }
                if (frames.length) return;
              }
            } catch {
              if (stop.signal.aborted) return;
              if (request.signal.aborted) { controller.close(); return; }
              controller.enqueue(utf8.encode(wire.failure(signal.reason?.name === "TimeoutError"
                ? "Model API request timed out" : "Upstream model request failed").join("")));
              controller.close();
              stop.abort();
            }
          },
          cancel() { stop.abort(); void iterator.return?.().catch(() => {}); },
        });
        return new Response(output, { headers: { ...noStore, "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" } });
      } catch (error) {
        stop.abort();
        return failure(protocol, error, signal);
      }
    },
  };
}
