import type {
  AssistantMessage, Context, ImageContent, JsonObject, Model, Api, Message,
  SimpleStreamOptions, TextContent, Tool, ToolCall,
} from "@earendil-works/pi-ai";
import { isRecord } from "../is-record";

export type Protocol = "chat" | "responses" | "messages";
export type RecordValue = Record<string, unknown>;
export class ModelApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function invalid(message: string): never { throw new ModelApiError(400, message); }
function fields(value: RecordValue, allowed: string, label: string) {
  const names = allowed.split(" ");
  for (const key of Object.keys(value)) if (!names.includes(key)) invalid(`Unsupported ${label} field: ${key}`);
}
function object(value: unknown, label: string): RecordValue {
  return isRecord(value) ? value : invalid(`${label} must be an object`);
}
function array(value: unknown, label: string): unknown[] {
  return Array.isArray(value) ? value : invalid(`${label} must be an array`);
}
function string(value: unknown, label: string): string {
  return typeof value === "string" ? value : invalid(`${label} must be a string`);
}
function required(value: unknown, label: string): string {
  return string(value, label) || invalid(`${label} must not be empty`);
}
function integer(value: unknown, label: string): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value : invalid(`${label} must be a positive integer`);
}
const text = (value: string): TextContent => ({ type: "text", text: value });

function image(mimeType: unknown, data: unknown): ImageContent {
  const mime = string(mimeType, "image media type");
  const encoded = string(data, "image data");
  if (!/^image\/(png|jpeg|gif|webp)$/.test(mime) || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    invalid("Images must be base64 PNG, JPEG, GIF or WebP");
  }
  return { type: "image", mimeType: mime, data: encoded };
}
function dataImage(url: unknown): ImageContent {
  const match = /^data:([^;,]+);base64,(.+)$/.exec(string(url, "image URL"));
  if (!match) invalid("Only base64 data URLs are supported for images");
  return image(match[1], match[2]);
}

function content(protocol: Protocol, value: unknown, images: boolean): (TextContent | ImageContent)[] {
  if (typeof value === "string") return [text(value)];
  return array(value, "content").map((raw) => {
    const block = object(raw, "content block");
    if (protocol === "responses" ? ["input_text", "output_text"].includes(String(block.type)) : block.type === "text") {
      return text(string(block.text, "text"));
    }
    if (images) {
      if (protocol === "chat" && block.type === "image_url") return dataImage(object(block.image_url, "image_url").url);
      if (protocol === "responses" && block.type === "input_image") return dataImage(block.image_url);
      if (protocol === "messages" && block.type === "image") {
        const source = object(block.source, "image source");
        if (source.type === "base64") return image(source.media_type, source.data);
      }
    }
    return invalid(`Unsupported content block: ${String(block.type)}`);
  });
}
function textContent(protocol: Protocol, value: unknown): TextContent[] {
  return content(protocol, value, false).filter((part) => part.type === "text");
}

function jsonArguments(value: unknown): JsonObject {
  let parsed: unknown;
  try { parsed = JSON.parse(string(value, "function arguments")); } catch { invalid("Function arguments must be a JSON object string"); }
  return object(parsed, "function arguments") as JsonObject;
}

function readTools(protocol: Protocol, raw: unknown): Tool[] {
  if (raw === undefined) return [];
  const names = new Set<string>();
  return array(raw, "tools").map((entry) => {
    const wrapper = object(entry, "tool");
    if (protocol !== "messages" && wrapper.type !== "function") invalid("Only function tools are supported");
    if (protocol === "messages" && wrapper.type !== undefined && wrapper.type !== "custom") invalid("Only custom tools are supported");
    if (protocol === "chat") fields(wrapper, "type function", "tool");
    const tool = protocol === "chat" ? object(wrapper.function, "function tool") : wrapper;
    fields(tool, protocol === "messages" ? "type name description input_schema strict" : "type name description parameters strict", "tool");
    if (tool.strict !== undefined && tool.strict !== false) invalid("Strict tool schemas are not supported");
    const name = required(tool.name, "tool name");
    if (names.has(name)) invalid(`Duplicate tool name: ${name}`);
    names.add(name);
    const parameters = protocol === "messages" ? tool.input_schema : tool.parameters;
    return { name, description: tool.description === undefined ? "" : string(tool.description, "tool description"),
      parameters: parameters == null && protocol !== "messages" ? { type: "object", properties: {} } : object(parameters, "tool schema") };
  });
}

function toolChoice(protocol: Protocol, raw: unknown): SimpleStreamOptions["toolChoice"] {
  if (raw === undefined) return undefined;
  if (protocol === "messages") {
    const choice = object(raw, "tool_choice");
    fields(choice, "type disable_parallel_tool_use", "tool_choice");
    if (choice.disable_parallel_tool_use !== undefined && choice.disable_parallel_tool_use !== false) invalid("Disabling parallel tools is not supported");
    raw = choice.type;
  }
  if (raw === "auto" || raw === "none") return raw;
  return invalid("Only auto and none tool_choice are supported");
}

export function decodeRequest(protocol: Protocol, body: RecordValue, model: Model<Api>) {
  const chat = protocol === "chat";
  const responses = protocol === "responses";
  fields(body, chat
    ? "model messages tools tool_choice max_tokens max_completion_tokens stream stream_options n parallel_tool_calls reasoning_effort store temperature top_p prompt_cache_key"
    : responses
      ? "model input instructions tools tool_choice max_output_tokens stream parallel_tool_calls reasoning include store temperature top_p prompt_cache_key"
      : "model messages system tools tool_choice max_tokens stream temperature top_p", "request");
  // Pi's Responses client asks for these alongside reasoning effort. The relay
  // forwards the effort, but does not expose provider-specific reasoning items.
  if (body.include != null && array(body.include, "include").some((item) => item !== "reasoning.encrypted_content")) {
    invalid("Only reasoning.encrypted_content is accepted in include");
  }
  if (body.store !== undefined && body.store !== false) invalid("Only stateless requests are supported (store: false)");
  if (body.n !== undefined && body.n !== 1) invalid("Only one completion is supported");
  if (body.parallel_tool_calls !== undefined && body.parallel_tool_calls !== true) invalid("Disabling parallel tools is not supported");
  if (body.stream !== undefined && typeof body.stream !== "boolean") invalid("stream must be a boolean");
  let includeUsage = false;
  if (body.stream_options !== undefined) {
    if (body.stream !== true) invalid("stream_options requires stream: true");
    const streamOptions = object(body.stream_options, "stream_options");
    fields(streamOptions, "include_usage", "stream_options");
    if (typeof streamOptions.include_usage !== "boolean") invalid("include_usage must be a boolean");
    includeUsage = streamOptions.include_usage;
  }

  const tools = readTools(protocol, body.tools);
  const options: SimpleStreamOptions = { toolChoice: toolChoice(protocol, body.tool_choice) };
  const limit = responses ? body.max_output_tokens : body.max_completion_tokens ?? body.max_tokens;
  if (limit !== undefined || protocol === "messages") {
    options.maxTokens = integer(limit, responses ? "max_output_tokens" : "max_tokens");
    if (model.maxTokens > 0 && options.maxTokens > model.maxTokens) invalid("Output token limit exceeds the configured model limit");
  }
  // Pi's portable stream options expose temperature, but not top_p.
  if (body.top_p !== undefined) invalid("top_p is not supported by the model API");
  if (body.temperature !== undefined) {
    const value = body.temperature;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 2) invalid("temperature must be between 0 and 2");
    options.temperature = value;
  }
  let effort = body.reasoning_effort;
  if (body.reasoning !== undefined) {
    const reasoning = object(body.reasoning, "reasoning");
    fields(reasoning, "effort summary", "reasoning");
    const { summary } = reasoning;
    if (summary != null && summary !== "auto" && summary !== "concise" && summary !== "detailed") {
      invalid("Unsupported reasoning summary");
    }
    effort = reasoning.effort;
  }
  if (effort !== undefined && effort !== "none") {
    if (effort !== "minimal" && effort !== "low" && effort !== "medium" && effort !== "high" && effort !== "xhigh" && effort !== "max") invalid("Unsupported reasoning effort");
    if (!model.reasoning || model.thinkingLevelMap?.[effort] === null) invalid("Model does not support the requested reasoning effort");
    options.reasoning = effort;
  }

  const timestamp = Date.now();
  const messages: Message[] = [];
  const calls = new Map<string, string>();
  const allowsImages = model.input.includes("image");
  function user(parts: (TextContent | ImageContent)[]) {
    messages.push({ role: "user", content: parts, timestamp });
  }
  function instruction(parts: TextContent[]) { messages.push({ role: "system", content: parts, timestamp }); }
  function call(idValue: unknown, nameValue: unknown, args: JsonObject): ToolCall {
    const id = required(idValue, "tool call id");
    const name = required(nameValue, "tool call name");
    if (calls.has(id)) invalid("Duplicate tool call id");
    calls.set(id, name);
    return { type: "toolCall", id, name, arguments: args };
  }
  function assistant(parts: AssistantMessage["content"], merge = false) {
    const previous = messages.at(-1);
    if (merge && previous?.role === "assistant") {
      previous.content.push(...parts);
      if (parts.some((part) => part.type === "toolCall")) previous.stopReason = "toolUse";
      return;
    }
    messages.push({ role: "assistant", content: parts, timestamp,
      // This is history from a foreign wire protocol, not a native provider response.
      api: "model-api-history", provider: "model-api-history", model: "client",
      stopReason: parts.some((part) => part.type === "toolCall") ? "toolUse" : "stop",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    });
  }
  function result(idValue: unknown, parts: (TextContent | ImageContent)[], isError = false) {
    const id = required(idValue, "tool result call id");
    const toolName = calls.get(id);
    if (!toolName) invalid("Tool result must reference a preceding unmatched tool call");
    calls.delete(id);
    messages.push({ role: "toolResult", toolCallId: id, toolName, content: parts, isError, timestamp });
  }

  if (responses && body.instructions !== undefined) instruction([text(string(body.instructions, "instructions"))]);
  if (protocol === "messages" && body.system !== undefined) instruction(textContent(protocol, body.system));
  const input = responses ? body.input : body.messages;
  if (responses && typeof input === "string") user([text(input)]);
  else for (const raw of array(input, responses ? "input" : "messages")) {
    const item = object(raw, "message or input item");
    if (responses && item.type === "function_call") {
      assistant([call(item.call_id, item.name, jsonArguments(item.arguments))], true);
    } else if (responses && item.type === "function_call_output") {
      result(item.call_id, content(protocol, item.output, allowsImages));
    } else {
      if (responses && item.type !== undefined && item.type !== "message") invalid(`Unsupported Responses input type: ${String(item.type)}`);
      switch (item.role) {
        case "system": case "developer":
          if (protocol === "messages") invalid("Use the top-level system field");
          instruction(textContent(protocol, item.content));
          break;
        case "user":
          if (protocol !== "messages" || typeof item.content === "string") user(content(protocol, item.content, allowsImages));
          else {
            let parts: (TextContent | ImageContent)[] = [];
            for (const rawBlock of array(item.content, "content")) {
              const block = object(rawBlock, "content block");
              if (block.type !== "tool_result") { parts.push(...content(protocol, [block], allowsImages)); continue; }
              if (parts.length) { user(parts); parts = []; }
              if (block.is_error !== undefined && typeof block.is_error !== "boolean") invalid("is_error must be a boolean");
              result(block.tool_use_id, content(protocol, block.content ?? "", allowsImages), block.is_error === true);
            }
            if (parts.length) user(parts);
          }
          break;
        case "assistant": {
          const parts: AssistantMessage["content"] = [];
          if (protocol === "messages" && Array.isArray(item.content)) {
            for (const rawBlock of item.content) {
              const block = object(rawBlock, "assistant content");
              if (block.type === "tool_use") parts.push(call(block.id, block.name, object(block.input, "tool input") as JsonObject));
              else parts.push(...textContent(protocol, [block]));
            }
          } else if (item.content != null) parts.push(...textContent(protocol, item.content));
          if (chat && item.tool_calls !== undefined) {
            for (const rawCall of array(item.tool_calls, "tool_calls")) {
              const entry = object(rawCall, "tool call");
              if (entry.type !== "function") invalid("Only function tool calls are supported");
              const fn = object(entry.function, "function call");
              parts.push(call(entry.id, fn.name, jsonArguments(fn.arguments)));
            }
          }
          if (parts.length) assistant(parts, responses);
          break;
        }
        case "tool":
          if (!chat) invalid("Unsupported tool message role");
          result(item.tool_call_id, content(protocol, item.content, false));
          break;
        default: invalid(`Unsupported message role: ${String(item.role)}`);
      }
    }
  }
  if (!messages.some((message) => message.role !== "system")) invalid("A conversation input is required");
  if (calls.size) invalid("Every historical tool call must have a tool result");
  const context: Context = { messages, ...(tools.length ? { tools } : {}) };
  return { context, options, stream: body.stream === true, includeUsage };
}
