import type { AssistantMessage, AssistantMessageEvent, ToolCall, Usage } from "@earendil-works/pi-ai";
import type { Protocol } from "./request";

export type ResponseMeta = { id: string; model: string; created: number; includeUsage: boolean };
type Part = Extract<AssistantMessage["content"][number], { type: "text" | "toolCall" }>;
const parts = (message: AssistantMessage): Part[] => message.content.filter((part) => part.type === "text" || part.type === "toolCall");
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
const messageBlock = (meta: ResponseMeta, index: number, part: Part) => part.type === "text" ? { type: "text", text: part.text }
  : { type: "tool_use", id: callId("messages", meta, index), name: part.name, input: part.arguments };
const outputText = (value: string) => ({ type: "output_text", text: value, annotations: [] });
const itemId = (meta: ResponseMeta, index: number, call: boolean) => `${call ? "fc" : "msg"}_${meta.id.slice(5)}_${index}`;
function responseItem(meta: ResponseMeta, index: number, part: Part, status: string) {
  return part.type === "text"
    ? { id: itemId(meta, index, false), type: "message", role: "assistant", status, content: [outputText(part.text)] }
    : { id: itemId(meta, index, true), type: "function_call", status, call_id: callId("responses", meta, index), name: part.name, arguments: jsonArgs(part) };
}
function messageEnvelope(meta: ResponseMeta) {
  return { id: meta.id, type: "message", role: "assistant", model: meta.model, stop_sequence: null };
}
function responseEnvelope(meta: ResponseMeta, status: string, output: unknown[] = [], usage: unknown = null) {
  return { id: meta.id, object: "response", created_at: meta.created, status, model: meta.model,
    output, usage, error: null, incomplete_details: status === "incomplete" ? { reason: "max_output_tokens" } : null };
}

export function encodeMessage(protocol: Protocol, meta: ResponseMeta, message: AssistantMessage) {
  const visible = parts(message);
  if (protocol === "chat") {
    const calls = visible.flatMap((part, index) => part.type === "toolCall" ? [{
      id: callId("chat", meta, index), type: "function", function: { name: part.name, arguments: jsonArgs(part) },
    }] : []);
    const content = visible.filter((part) => part.type === "text").map((part) => part.text).join("");
    return { id: meta.id, object: "chat.completion", created: meta.created, model: meta.model,
      choices: [{ index: 0, message: { role: "assistant", content: content || (calls.length ? null : ""),
        ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: chatStop(message.stopReason) }], usage: chatUsage(message.usage) };
  }
  if (protocol === "messages") return { ...messageEnvelope(meta), content: visible.map((part, index) => messageBlock(meta, index, part)),
    stop_reason: messageStop(message.stopReason), usage: messagesUsage(message.usage) };
  const status = message.stopReason === "length" ? "incomplete" : "completed";
  return responseEnvelope(meta, status, visible.map((part, index) => responseItem(meta, index, part, status)), responsesUsage(message.usage));
}

export function errorBody(protocol: Protocol, status: number, message: string) {
  const type = status === 401 ? "authentication_error" : status === 403 ? "permission_error"
    : status === 404 ? "not_found_error" : status >= 500 ? "api_error" : "invalid_request_error";
  return { ...(protocol === "messages" ? { type: "error" } : {}), error: { type, message } };
}

const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const named = (type: string, value: object) => `event: ${type}\n${data({ type, ...value })}`;

export function createEventEncoder(protocol: Protocol, meta: ResponseMeta) {
  const indexes = new Map<number, number>();
  const toolIndexes = new Map<number, number>();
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
      if (protocol === "messages") return [named("message_delta", { delta: { stop_reason: messageStop(event.reason), stop_sequence: null },
        usage: messagesUsage(event.message.usage) }), named("message_stop", {})];
      return [responseEvent(event.reason === "length" ? "response.incomplete" : "response.completed",
        { response: encodeMessage(protocol, meta, event.message) })];
    }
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
        content_block: part.type === "text" ? { type: "text", text: "" } : { type: "tool_use", id: callId(protocol, meta, index), name: part.name, input: {} } })];
      const item = responseItem(meta, index, part, "in_progress");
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
      return [responseEvent("response.output_text.delta", { item_id: itemId(meta, index, false), output_index: index,
        content_index: 0, delta: event.delta, logprobs: [] })];
    }
    function toolDelta(delta: string) {
      if (protocol === "chat") return chunk({ tool_calls: [{ index: toolIndexes.get(source), function: { arguments: delta } }] });
      if (protocol === "messages") return named("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: delta } });
      return responseEvent("response.function_call_arguments.delta", { item_id: itemId(meta, index!, true), output_index: index, delta });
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
      const item = responseItem(meta, index, isCall ? event.toolCall : { type: "text", text: event.content }, "completed");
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
