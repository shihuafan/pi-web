import type { AssistantMessage, AssistantMessageEvent, TextSignatureV1, ToolCall, Usage } from "@earendil-works/pi-ai";
import type { Protocol } from "./request";
import { readResponsesReasoning, readResponsesTextIdentity, responsesItemId } from "./reasoning";
import { isResponsesApi, type WireOptions } from "./wire-options";

export type ResponseMeta = { id: string; model: string; created: number; includeUsage: boolean;
  reasoning?: Pick<WireOptions, "reasoningSummary" | "encryptedReasoning" | "thinking"> };
type Part = Extract<AssistantMessage["content"][number], { type: "text" | "toolCall" }>;

function reasoningPart(protocol: Protocol, meta: ResponseMeta, message: AssistantMessage, part: AssistantMessage["content"][number]) {
  if (part.type !== "thinking" || !part.thinkingSignature) return;
  if (protocol === "responses" && isResponsesApi(message.api)) {
    const item = readResponsesReasoning(part);
    if (!item) return;
    const summary = meta.reasoning?.reasoningSummary ? item.summary : [];
    const encrypted = meta.reasoning?.encryptedReasoning ? item.encrypted_content : undefined;
    // Some providers attach the encrypted blob only to response.completed.
    // Reserve the reasoning item's position before its associated tool call.
    if (summary.length || meta.reasoning?.encryptedReasoning) return { ...item, summary, encrypted_content: encrypted };
  }
  if (protocol === "messages" && message.api === "anthropic-messages" && meta.reasoning?.thinking && meta.reasoning.thinking.type !== "disabled") {
    if (part.redacted) return { type: "redacted_thinking" as const, data: part.thinkingSignature };
    if (meta.reasoning.thinking.display !== "omitted" || !part.thinking) {
      return { type: "thinking" as const, thinking: part.thinking, signature: part.thinkingSignature };
    }
  }
}
const jsonArgs = (call: ToolCall) => JSON.stringify(call.arguments);
const openaiInput = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheWrite;
const chatUsage = (usage: Usage) => ({
  prompt_tokens: openaiInput(usage), completion_tokens: usage.output, total_tokens: openaiInput(usage) + usage.output,
  prompt_tokens_details: { cached_tokens: usage.cacheRead },
  ...(usage.reasoning === undefined ? {} : { completion_tokens_details: { reasoning_tokens: usage.reasoning } }),
});
const messagesUsage = (usage: Usage) => ({
  input_tokens: usage.input, output_tokens: usage.output,
  cache_read_input_tokens: usage.cacheRead, cache_creation_input_tokens: usage.cacheWrite,
});
const responsesUsage = (usage: Usage) => ({
  input_tokens: openaiInput(usage), output_tokens: usage.output, total_tokens: openaiInput(usage) + usage.output,
  input_tokens_details: { cached_tokens: usage.cacheRead }, output_tokens_details: { reasoning_tokens: usage.reasoning ?? 0 },
});
function callId(protocol: Protocol, meta: ResponseMeta, index: number) {
  return `${protocol === "messages" ? "toolu" : "call"}_${meta.id.split(/[-_]/).at(-1)}_${index}`;
}
const chatStop = (reason: string) => reason === "toolUse" ? "tool_calls" : reason === "length" ? "length" : "stop";
const messageStop = (reason: string) => reason === "toolUse" ? "tool_use" : reason === "length" ? "max_tokens" : "end_turn";
function messageBlock(meta: ResponseMeta, index: number, part: Part) {
  if (part.type === "text") return { type: "text", text: part.text };
  const thinking = meta.reasoning?.thinking;
  const id = thinking && thinking.type !== "disabled" && /^toolu_[A-Za-z0-9_-]{1,58}$/.test(part.id)
    ? part.id : callId("messages", meta, index);
  return { type: "tool_use", id, name: part.name, input: part.arguments };
}
const outputText = (value: string) => ({ type: "output_text", text: value, annotations: [] });
const itemId = (meta: ResponseMeta, index: number, call: boolean) => `${call ? "fc" : "msg"}_${meta.id.slice(5)}_${index}`;
function responseItem(meta: ResponseMeta, index: number, part: Part, status: string, api: AssistantMessage["api"], identity?: TextSignatureV1) {
  if (part.type === "text") return { id: identity?.id ?? itemId(meta, index, false), type: "message", role: "assistant", status,
    phase: identity?.phase, content: [outputText(part.text)] };
  // Responses can bind a reasoning item to the following function call by ID.
  // Keep the native pair for clients that are replaying encrypted reasoning.
  const [call, item] = meta.reasoning?.encryptedReasoning && isResponsesApi(api) ? part.id.split("|") : [];
  const nativeCall = responsesItemId(call, "call");
  const nativeItem = responsesItemId(item, "fc");
  return { id: nativeCall && nativeItem ? nativeItem : itemId(meta, index, true), type: "function_call", status,
    call_id: nativeCall && nativeItem ? nativeCall : callId("responses", meta, index), name: part.name, arguments: jsonArgs(part) };
}
function messageEnvelope(meta: ResponseMeta) {
  return { id: meta.id, type: "message", role: "assistant", model: meta.model, stop_sequence: null };
}
function responseEnvelope(meta: ResponseMeta, status: string, output: unknown[] = [], usage: unknown = null) {
  return { id: meta.id, object: "response", created_at: meta.created, status, model: meta.model,
    output, usage, error: null, incomplete_details: status === "incomplete" ? { reason: "max_output_tokens" } : null };
}

export function encodeMessage(protocol: Protocol, meta: ResponseMeta, message: AssistantMessage, streamIdentities?: ReadonlyMap<number, TextSignatureV1>) {
  const visible = message.content.flatMap((part) => part.type === "text" || part.type === "toolCall" ? [part] : []);
  if (protocol === "chat") {
    const calls = visible.flatMap((part, index) => part.type === "toolCall" ? [{
      id: callId("chat", meta, index), type: "function", function: { name: part.name, arguments: jsonArgs(part) },
    }] : []);
    const content = visible.filter((part) => part.type === "text").map((part) => part.text).join("");
    return { id: meta.id, object: "chat.completion", created: meta.created, model: meta.model,
      choices: [{ index: 0, message: { role: "assistant", content: content || (calls.length ? null : ""),
        ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: chatStop(message.stopReason) }], usage: chatUsage(message.usage) };
  }
  const status = message.stopReason === "length" ? "incomplete" : "completed";
  const output: unknown[] = [];
  for (const part of message.content) {
    if (part.type === "text" || part.type === "toolCall") {
      const identity = streamIdentities ? streamIdentities.get(output.length) : part.type === "text" && meta.reasoning?.encryptedReasoning && isResponsesApi(message.api)
        ? readResponsesTextIdentity(part) : undefined;
      output.push(protocol === "messages" ? messageBlock(meta, output.length, part) : responseItem(meta, output.length, part, status, message.api, identity));
    } else {
      const reasoning = reasoningPart(protocol, meta, message, part);
      if (reasoning) output.push(reasoning);
    }
  }
  if (protocol === "messages") return { ...messageEnvelope(meta), content: output,
    stop_reason: messageStop(message.stopReason), usage: messagesUsage(message.usage) };
  return responseEnvelope(meta, status, output, responsesUsage(message.usage));
}

export function errorBody(protocol: Protocol, status: number, message: string) {
  const type = status === 401 ? "authentication_error" : status === 403 ? "permission_error"
    : status === 404 ? "not_found_error" : status >= 500 ? "api_error" : "invalid_request_error";
  return { ...(protocol === "messages" ? { type: "error" } : {}), error: { type, message } };
}

const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const named = (type: string, value: object) => `event: ${type}\n${data({ type, ...value })}`;

export function createEventEncoder(protocol: Protocol, meta: ResponseMeta, nextTextIdentity?: () => TextSignatureV1 | undefined) {
  const indexes = new Map<number, number>();
  const toolIndexes = new Map<number, number>();
  const responseToolIds = new Map<number, string>();
  const responseTextIdentities = new Map<number, TextSignatureV1>();
  const toolDeltaSeen = new Set<number>();
  let started = false;
  let sequence = 0;
  const responseEvent = (type: string, value: object) => named(type, { sequence_number: sequence++, ...value });
  const chunk = (delta: object, finish_reason: string | null = null) => data({ id: meta.id, object: "chat.completion.chunk",
    created: meta.created, model: meta.model, choices: [{ index: 0, delta, finish_reason }] });
  const failure = (message: string) => {
    if (protocol === "chat") return [data(errorBody(protocol, 502, message)), "data: [DONE]\n\n"];
    if (protocol === "messages") return [named("error", errorBody(protocol, 502, message))];
    return [responseEvent("response.failed", { response: { ...responseEnvelope(meta, "failed"), error: { code: "server_error", message } } })];
  };
  function emitReasoning(message: AssistantMessage, source: number): string[] {
    if (indexes.has(source)) return [];
    const part = message.content[source];
    if (!part) return [];
    const item = reasoningPart(protocol, meta, message, part);
    if (!item) return [];
    const index = indexes.size;
    indexes.set(source, index);
    if (item.type === "reasoning") {
      const fields = { item_id: item.id, output_index: index };
      return [responseEvent("response.output_item.added", { output_index: index, item: { id: item.id, type: item.type, summary: [] } }),
        ...item.summary.flatMap((part, summary_index) => {
          const summary = { ...fields, summary_index };
          return [responseEvent("response.reasoning_summary_part.added", { ...summary, part: { ...part, text: "" } }),
            responseEvent("response.reasoning_summary_text.delta", { ...summary, delta: part.text }),
            responseEvent("response.reasoning_summary_text.done", { ...summary, text: part.text }),
            responseEvent("response.reasoning_summary_part.done", { ...summary, part })];
        }), responseEvent("response.output_item.done", { output_index: index, item })];
    }
    return [named("content_block_start", { index, content_block: item.type === "thinking" ? { ...item, thinking: "", signature: "" } : item }),
      ...(item.type === "thinking" ? [
        ...(item.thinking ? [named("content_block_delta", { index, delta: { type: "thinking_delta", thinking: item.thinking } })] : []),
        named("content_block_delta", { index, delta: { type: "signature_delta", signature: item.signature } }),
      ] : []), named("content_block_stop", { index })];
  }
  function encode(event: AssistantMessageEvent): string[] {
    if (event.type === "error") return failure("Upstream model request failed");
    if (event.type === "start" && !started) {
      started = true;
      if (protocol === "chat") return [chunk({ role: "assistant", content: "" })];
      if (protocol === "messages") return [named("message_start", { message: { ...messageEnvelope(meta), content: [],
        stop_reason: null, usage: messagesUsage(event.partial.usage) } })];
      return [responseEvent("response.created", { response: responseEnvelope(meta, "in_progress") }),
        responseEvent("response.in_progress", { response: responseEnvelope(meta, "in_progress") })];
    }
    if (event.type === "done") {
      if (event.reason === "deferred") return failure("Deferred upstream responses are not supported");
      if (protocol === "chat") {
        const frames = [chunk({}, chatStop(event.reason))];
        if (meta.includeUsage) frames.push(data({ id: meta.id, object: "chat.completion.chunk", created: meta.created,
          model: meta.model, choices: [], usage: chatUsage(event.message.usage) }));
        return [...frames, "data: [DONE]\n\n"];
      }
      const remaining = event.message.content.flatMap((_part, source) => emitReasoning(event.message, source));
      if (protocol === "messages") return [...remaining, named("message_delta", { delta: { stop_reason: messageStop(event.reason), stop_sequence: null },
        usage: messagesUsage(event.message.usage) }), named("message_stop", {})];
      // An adapter can supply encrypted content only in its terminal event.
      // Keep the final array in the same index order as the emitted item events.
      const ordered = [...indexes.keys()].map((source) => event.message.content[source]);
      ordered.push(...event.message.content.filter((_part, source) => !indexes.has(source)));
      return [...remaining, responseEvent(event.reason === "length" ? "response.incomplete" : "response.completed",
        { response: encodeMessage(protocol, meta, { ...event.message, content: ordered }, responseTextIdentities) })];
    }
    if (event.type === "thinking_end") return emitReasoning(event.partial, event.contentIndex);
    if (!("contentIndex" in event)) return [];
    const source = event.contentIndex;
    if (event.type === "text_start" || event.type === "toolcall_start") {
      const part = event.partial.content[source];
      if (part?.type !== "text" && part?.type !== "toolCall") return [];
      const index = indexes.size;
      indexes.set(source, index);
      if (part.type === "toolCall") toolIndexes.set(source, toolIndexes.size);
      if (protocol === "chat") return part.type === "toolCall" ? [chunk({ tool_calls: [{ index: toolIndexes.get(source),
        id: callId(protocol, meta, index), type: "function", function: { name: part.name, arguments: "" } }] })] : [];
      if (protocol === "messages") return [named("content_block_start", { index,
        content_block: part.type === "text" ? { type: "text", text: "" } : { ...messageBlock(meta, index, part), input: {} } })];
      const identity = part.type === "text" ? nextTextIdentity?.() : undefined;
      if (identity) responseTextIdentities.set(index, identity);
      const item = responseItem(meta, index, part, "in_progress", event.partial.api, identity);
      if (part.type === "toolCall") responseToolIds.set(source, item.id);
      return [responseEvent("response.output_item.added", { output_index: index,
        item: part.type === "text" ? { ...item, content: [] } : { ...item, arguments: "" } }),
        ...(part.type === "text" ? [responseEvent("response.content_part.added", { item_id: item.id, output_index: index,
          content_index: 0, part: outputText("") })] : [])];
    }
    const index = indexes.get(source);
    if (index === undefined) return [];
    if (event.type === "text_delta") {
      if (protocol === "chat") return [chunk({ content: event.delta })];
      if (protocol === "messages") return [named("content_block_delta", { index, delta: { type: "text_delta", text: event.delta } })];
      return [responseEvent("response.output_text.delta", { item_id: responseTextIdentities.get(index)?.id ?? itemId(meta, index, false), output_index: index,
        content_index: 0, delta: event.delta, logprobs: [] })];
    }
    function toolDelta(delta: string) {
      if (protocol === "chat") return chunk({ tool_calls: [{ index: toolIndexes.get(source), function: { arguments: delta } }] });
      if (protocol === "messages") return named("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: delta } });
      return responseEvent("response.function_call_arguments.delta", { item_id: responseToolIds.get(source), output_index: index, delta });
    }
    if (event.type === "toolcall_delta") {
      if (!event.delta) return [];
      toolDeltaSeen.add(source);
      return [toolDelta(event.delta)];
    }
    if (event.type !== "text_end" && event.type !== "toolcall_end") return [];
    const frames: string[] = [];
    if (event.type === "toolcall_end" && !toolDeltaSeen.has(source)) frames.push(toolDelta(jsonArgs(event.toolCall)));
    if (protocol === "messages") frames.push(named("content_block_stop", { index }));
    if (protocol === "responses") {
      const isCall = event.type === "toolcall_end";
      const item = responseItem(meta, index, isCall ? event.toolCall : { type: "text", text: event.content }, "completed", event.partial.api, responseTextIdentities.get(index));
      const fields = { item_id: item.id, output_index: index };
      if (isCall) frames.push(responseEvent("response.function_call_arguments.done", { ...fields, arguments: jsonArgs(event.toolCall), name: event.toolCall.name }));
      else frames.push(responseEvent("response.output_text.done", { ...fields, content_index: 0, text: event.content, logprobs: [] }),
        responseEvent("response.content_part.done", { ...fields, content_index: 0, part: outputText(event.content) }));
      frames.push(responseEvent("response.output_item.done", { output_index: index, item }));
    }
    return frames;
  }
  return { encode, failure };
}
