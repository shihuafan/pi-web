import type { Api, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { isRecord } from "../is-record";

export function isResponsesApi(api: Api) {
  return api === "openai-responses" || api === "azure-openai-responses" || api === "openai-codex-responses";
}

export type WireOptions = {
  toolChoice?: { type: "required" } | { type: "function"; name: string };
  serialTools?: boolean;
  topP?: number;
  reasoningSummary?: "auto" | "concise" | "detailed";
  textVerbosity?: "low" | "medium" | "high";
  encryptedReasoning?: boolean;
  thinking?: { type: "disabled" | "adaptive" | "enabled"; budget_tokens?: number; display?: "summarized" | "omitted" };
  anthropicMaxTokens?: number;
  anthropicEffort?: string;
};

export function wireOptionsProblem(model: Model<Api>, options: WireOptions) {
  if (options.textVerbosity && !isResponsesApi(model.api)) return "Text verbosity requires a Responses upstream";
  if ((!options.toolChoice && !options.serialTools && options.topP === undefined) ||
    isResponsesApi(model.api) || model.api === "openai-completions" || model.api === "anthropic-messages") return;
  return "The upstream API does not support the requested tool selection, serial tools or top_p";
}

// These options are not part of pi's portable SimpleStreamOptions. Map only
// explicitly validated fields to the resolved upstream protocol, never spread
// a caller's request into the payload.
export function applyWireOptions(payload: unknown, model: Model<Api>, options: WireOptions): ReturnType<NonNullable<SimpleStreamOptions["onPayload"]>> {
  if (!isRecord(payload)) return;
  const params = { ...payload };
  const chat = model.api === "openai-completions";
  const responses = isResponsesApi(model.api);
  const messages = model.api === "anthropic-messages";
  const { toolChoice, serialTools, topP, reasoningSummary, encryptedReasoning, thinking, anthropicEffort, anthropicMaxTokens } = options;
  if (chat || responses) {
    if (toolChoice?.type === "required") params.tool_choice = "required";
    if (toolChoice?.type === "function") params.tool_choice = chat
      ? { type: "function", function: { name: toolChoice.name } }
      : { type: "function", name: toolChoice.name };
    if (serialTools) params.parallel_tool_calls = false;
  } else if (messages && (toolChoice || serialTools)) {
    const choice = toolChoice?.type === "required" ? { type: "any" }
      : toolChoice?.type === "function" ? { type: "tool", name: toolChoice.name }
      : isRecord(params.tool_choice) ? params.tool_choice : { type: "auto" };
    // Anthropic does not take disable_parallel_tool_use with type: none.
    params.tool_choice = serialTools && choice.type !== "none" ? { ...choice, disable_parallel_tool_use: true } : choice;
  }
  if (topP !== undefined) params.top_p = topP;
  if (responses) {
    if (reasoningSummary && isRecord(params.reasoning) && params.reasoning.effort !== "none") {
      params.reasoning = { ...params.reasoning, summary: reasoningSummary };
    }
    if (encryptedReasoning) params.include = ["reasoning.encrypted_content"];
    if (options.textVerbosity) params.text = { ...(isRecord(params.text) ? params.text : {}), verbosity: options.textVerbosity };
  }
  if (messages) {
    if (thinking) {
      const binding = thinking.type === "adaptive" && isRecord(params.thinking) ? params.thinking.block_binding : undefined;
      params.thinking = binding ? { ...thinking, block_binding: binding } : thinking;
      if (!anthropicEffort && !binding) delete params.output_config;
    }
    if (anthropicEffort) params.output_config = { effort: anthropicEffort };
    if (anthropicMaxTokens !== undefined && typeof params.max_tokens === "number") {
      params.max_tokens = Math.min(params.max_tokens, anthropicMaxTokens);
    }
  }
  return params;
}
