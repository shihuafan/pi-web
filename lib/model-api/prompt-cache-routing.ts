import { createHmac } from "node:crypto";
import type { Api, Message, Model } from "@earendil-works/pi-ai";
import { isRecord } from "../is-record";

function supportsRouting(model: Model<Api>) {
  const mode = model.compat && "promptCacheKeyMode" in model.compat ? model.compat.promptCacheKeyMode : undefined;
  if (mode === "disabled") return false;
  switch (model.api) {
    case "openai-responses":
    case "openai-completions":
      return mode === "enabled" || URL.parse(model.baseUrl)?.origin === "https://api.openai.com";
    case "openai-codex-responses":
      return mode === "enabled" || URL.parse(model.baseUrl)?.origin === "https://chatgpt.com";
    default:
      return false;
  }
}

// Without a client-supplied conversation ID we can group requests by prompt
// prefix, but must not share a provider session or enable continuation for them.
// Apply this to the outgoing wire payload, not to the SDK's sessionId.
export function promptCacheRouting(key: string, target: string, messages: Message[]) {
  return (payload: unknown, model: Model<Api>) => {
    if (!isRecord(payload)) return;
    // The Azure serializer uses sessionId even with cacheRetention: "none".
    // Keep the per-request SDK ID, but don't send it as a cache key to Azure.
    if (model.api === "azure-openai-responses" && payload.prompt_cache_key !== undefined) {
      const params = { ...payload };
      delete params.prompt_cache_key;
      return params;
    }
    if (!supportsRouting(model) || payload.prompt_cache_key !== undefined) return;
    const firstUser = messages.findIndex((message) => message.role === "user");
    if (firstUser < 0) return;
    const prefix = messages.slice(0, firstUser + 1).map((message) => [message.role, message.content]);
    const routingKey = createHmac("sha256", key)
      .update(JSON.stringify(["prompt-prefix-v1", target, model.provider, model.id, prefix]))
      .digest("hex");
    return { ...payload, prompt_cache_key: routingKey };
  };
}
