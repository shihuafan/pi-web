import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { streamSimple } from "@earendil-works/pi-ai/compat";

const jiti = createJiti(import.meta.url);
const { createModelApi } = await jiti.import("./handler.ts");
const { promptCacheRouting } = await jiti.import("./prompt-cache-routing.ts");
const { parseDiscoveredModels } = await jiti.import("../model-discovery.ts");
const apiKey = "test-key-for-the-model-api-at-least-32-characters";
const model = "local/mock/claude";
const base = "http://127.0.0.1:30141";
const tools = { name: "lookup", description: "Look up a value", schema: { type: "object", properties: { key: { type: "string" } } } };
const generatePath = { chat: "/v1/chat/completions", messages: "/v1/messages", responses: "/v1/responses" };

function headers(key, anthropic = false) {
  return { host: new URL(base).host, "content-type": "application/json", ...(key ? anthropic ? { "x-api-key": key } : { authorization: `Bearer ${key}` } : {}) };
}
function post(protocol, body, key = apiKey) {
  return new Request(base + generatePath[protocol], { method: "POST", headers: headers(key, protocol === "messages"), body: JSON.stringify(body) });
}
function relayFetch(api, protocol) {
  return (url, init) => {
    const request = new Request(url, init);
    request.headers.set("host", new URL(url).host);
    assert.equal(new URL(url).pathname, generatePath[protocol]);
    return api.generate(protocol, request);
  };
}
function sse(text) {
  return text.split("\n\n").filter(Boolean).map((chunk) => {
    const frame = chunk.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
    return frame === "[DONE]" ? frame : JSON.parse(frame);
  });
}
async function setEnv(t, key = apiKey, allowed = model) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-model-api-policy-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const previousKey = process.env.PI_WEB_MODEL_API_KEY;
  const previousModels = process.env.PI_WEB_MODEL_API_MODELS;
  if (key === null) delete process.env.PI_WEB_MODEL_API_KEY;
  else process.env.PI_WEB_MODEL_API_KEY = key;
  process.env.PI_WEB_MODEL_API_MODELS = allowed;
  t.after(async () => {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
    if (previousKey === undefined) delete process.env.PI_WEB_MODEL_API_KEY;
    else process.env.PI_WEB_MODEL_API_KEY = previousKey;
    if (previousModels === undefined) delete process.env.PI_WEB_MODEL_API_MODELS;
    else process.env.PI_WEB_MODEL_API_MODELS = previousModels;
  });
}

test("disabled, unauthenticated, cross-site and unlisted requests never load the runtime", async (t) => {
  await setEnv(t, null);
  let loaded = 0;
  const api = createModelApi(async () => { loaded++; throw new Error("unexpected runtime"); });
  assert.equal((await api.list(new Request(base, { headers: headers(apiKey) }))).status, 404);
  process.env.PI_WEB_MODEL_API_KEY = apiKey;
  assert.equal((await api.list(new Request(base, { headers: headers(null) }))).status, 401);
  assert.equal((await api.list(new Request(base, { headers: { ...headers(apiKey), origin: "https://elsewhere.example" } }))).status, 403);
  assert.equal((await api.generate("chat", post("chat", { model: "local/disabled" }))).status, 404);
  assert.equal(loaded, 0);
});

test("explicit cache affinity is stable but never shared across API keys, models or sessions", async (t) => {
  const otherModel = "local/other";
  await setEnv(t, apiKey, `${model},${otherModel}`);
  const options = [];
  const api = createModelApi(async () => ({
    async getAvailable() { return ["mock/claude", "other"].map(id => ({ provider: "local", id, input: ["text"] })); },
    streamSimple(_selected, _context, opts) {
      options.push(opts);
      return { result: async () => ({ stopReason: "stop", content: [], usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 } }) };
    },
  }));
  async function send(body, header, status = 200) {
    const req = post("responses", { model, input: "hello", ...body }, process.env.PI_WEB_MODEL_API_KEY);
    if (header) req.headers.set("x-session-id", header);
    assert.equal((await api.generate("responses", req)).status, status);
    return options.at(-1);
  }
  const first = await send({ prompt_cache_key: "conversation" });
  assert.equal(first.cacheRetention, "short");
  assert.match(first.sessionId, /^[a-f0-9]{64}$/);
  assert.equal((await send({ input: "next" }, "conversation")).sessionId, first.sessionId);
  assert.equal((await send({ prompt_cache_key: "template" }, "conversation")).sessionId, first.sessionId);
  assert.notEqual((await send({ prompt_cache_key: "template" }, "other")).sessionId, first.sessionId);
  assert.notEqual((await send({}, "other")).sessionId, first.sessionId);
  assert.notEqual((await send({ model: otherModel }, "conversation")).sessionId, first.sessionId);
  process.env.PI_WEB_MODEL_API_KEY = apiKey + "-another";
  assert.notEqual((await send({}, "conversation")).sessionId, first.sessionId);
  const anonymous = await send({});
  assert.equal(anonymous.cacheRetention, "none");
  assert.notEqual((await send({})).sessionId, anonymous.sessionId);
  for (const value of [null, 3, " ", "x".repeat(257)]) await send({ prompt_cache_key: value }, undefined, 400);
});

test("prompt-cache routing defaults to the official upstream for each protocol", () => {
  const route = promptCacheRouting(apiKey, "local/gpt", [{ role: "user", content: "hello" }]);
  for (const [api, baseUrl] of [
    ["openai-responses", "https://api.openai.com/v1"],
    ["openai-completions", "https://api.openai.com/v1"],
    ["openai-codex-responses", "https://chatgpt.com/backend-api"],
  ]) {
    assert.match(route({}, { api, baseUrl }).prompt_cache_key, /^[a-f0-9]{64}$/);
    assert.equal(route({}, { api, baseUrl, compat: { promptCacheKeyMode: "disabled" } }), undefined);
    assert.equal(route({}, { api, baseUrl: "https://relay.example/v1" }), undefined);
  }
});

test("Chat and Responses use prefix routing only on supported upstreams without sharing provider sessions", async (t) => {
  await setEnv(t, apiKey, "local/gpt,local/opt-out,local/strict,local/azure");
  const dir = await mkdtemp(join(tmpdir(), "pi-web-model-api-openai-"));
  const received = [];
  const warmed = new Set();
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const routingKey = body.prompt_cache_key;
      const hit = routingKey && warmed.has(routingKey);
      if (routingKey) warmed.add(routingKey);
      received.push({ path: req.url, routingKey, session: req.headers["session-id"], previous: body.previous_response_id });
      if (body.model === "strict" && "prompt_cache_key" in body) {
        res.writeHead(400).end("Unrecognized field: prompt_cache_key");
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const event = { type: "response.completed", response: { id: "resp_upstream", status: "completed", output: [],
        usage: { input_tokens: 2048, input_tokens_details: { cached_tokens: hit ? 1536 : 0 }, output_tokens: 1, total_tokens: 2049 } } };
      res.end(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    } catch { res.writeHead(500).end(); }
  }).listen(0, "127.0.0.1");
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  await once(server, "listening");
  const modelsPath = join(dir, "models.json");
  await writeFile(modelsPath, JSON.stringify({ providers: { local: {
    api: "openai-responses", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "upstream-test",
    models: [
      { id: "gpt", compat: { promptCacheKeyMode: "enabled" } },
      { id: "opt-out", compat: { promptCacheKeyMode: "disabled" } },
      { id: "strict" },
      { id: "azure", api: "azure-openai-responses" },
    ],
  } } }));
  const runtime = await ModelRuntime.create({ agentDir: dir, modelsPath, env: {} });
  const api = createModelApi(async () => runtime);
  const history = [{ role: "user", content: "First prompt" }];
  async function send(protocol, messages, extra = {}) {
    const body = protocol === "chat" ? { messages } : { input: messages };
    const response = await api.generate(protocol, post(protocol, { model: "local/gpt", ...body, ...extra }, process.env.PI_WEB_MODEL_API_KEY));
    assert.equal(response.status, 200, await response.clone().text());
    const { usage } = await response.json();
    return (usage.prompt_tokens_details ?? usage.input_tokens_details).cached_tokens;
  }
  assert.equal(await send("chat", history), 0);
  const followup = [...history, { role: "assistant", content: "Answer" }, { role: "user", content: "Follow-up" }];
  assert.equal(await send("chat", followup), 1536);
  assert.equal(await send("responses", followup), 1536);
  assert.equal(await send("chat", [{ role: "user", content: "Different prompt" }]), 0);
  process.env.PI_WEB_MODEL_API_KEY = apiKey + "-other";
  assert.equal(await send("chat", history), 0);
  process.env.PI_WEB_MODEL_API_KEY = apiKey;
  assert.equal(await send("chat", history, { model: "local/opt-out" }), 0);
  assert.equal(await send("chat", history, { prompt_cache_key: "explicit" }), 0);
  assert.equal(await send("responses", followup, { prompt_cache_key: "explicit" }), 1536);
  assert.equal(await send("responses", history, { model: "local/strict" }), 0);
  assert.equal(await send("responses", history, { model: "local/azure" }), 0);
  assert.equal(await send("responses", history, { model: "local/azure", prompt_cache_key: "explicit" }), 0);

  const [first, second, third, different, otherKey, disabled, explicit, explicitNext, strict, azure, azureExplicit] = received;
  assert.match(first.routingKey, /^[a-f0-9]{64}$/);
  assert.equal(second.routingKey, first.routingKey);
  assert.equal(third.routingKey, first.routingKey);
  assert.notEqual(different.routingKey, first.routingKey);
  assert.notEqual(otherKey.routingKey, first.routingKey);
  assert.equal(disabled.routingKey, undefined);
  assert.notEqual(explicit.routingKey, first.routingKey);
  assert.equal(explicitNext.routingKey, explicit.routingKey);
  assert.equal(explicit.session, explicit.routingKey);
  assert.equal(strict.routingKey, undefined);
  assert.equal(azure.routingKey, undefined);
  assert.match(azureExplicit.routingKey, /^[a-f0-9]{64}$/);
  assert.notEqual(azureExplicit.routingKey, explicit.routingKey);
  assert.ok(received.slice(0, 6).every(({ path, session, previous }) => path === "/v1/responses" && session === undefined && previous === undefined));
});

test("Responses relays native summaries and encrypted tool history without exposing raw reasoning", async (t) => {
  await setEnv(t, apiKey, "local/gpt");
  const dir = process.env.PI_CODING_AGENT_DIR;
  const received = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    received.push(body);
    const followup = body.input.some(({ type }) => type === "function_call_output");
    const reasoning = { type: "reasoning", id: `rs_native_${received.length}`, summary: [{ type: "summary_text", text: "Public summary" }],
      content: [{ type: "reasoning_text", text: "RAW_PRIVATE_REASONING" }], encrypted_content: "native-encrypted" };
    const answer = followup
      ? { type: "message", id: "msg_native", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Found it", annotations: [] }] }
      : { type: "function_call", id: "fc_native", call_id: "call_native", name: tools.name, status: "completed", arguments: '{"key":"a"}' };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    // SDK also receives a terminal update in which Azure-style serializers can
    // supply the encrypted payload for the first time.
    send("response.output_item.added", { output_index: 0, item: { type: "reasoning", id: reasoning.id, summary: [] } });
    send("response.output_item.done", { output_index: 0, item: { ...reasoning, encrypted_content: undefined } });
    send("response.output_item.added", { output_index: 1, item: { ...answer, ...(followup ? { content: [] } : { arguments: "" }) } });
    send("response.output_item.done", { output_index: 1, item: answer });
    send("response.completed", { response: { id: "resp_native", status: "completed", output: [reasoning, answer],
      usage: { input_tokens: 4, output_tokens: 8, total_tokens: 12 } } });
    res.end();
  }).listen(0, "127.0.0.1");
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  await once(server, "listening");
  const modelsPath = join(dir, "models.json");
  await writeFile(modelsPath, JSON.stringify({ providers: { local: {
    api: "openai-responses", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "upstream-test",
    models: [{ id: "gpt", reasoning: true, maxTokens: 8192, compat: { supportsStrictMode: true } }],
  } } }));
  const runtime = await ModelRuntime.create({ agentDir: dir, modelsPath, env: {} });
  const api = createModelApi(async () => runtime);
  const model = { ...runtime.getModel("local", "gpt"), provider: "tx-pi", id: "local/gpt", baseUrl: `${base}/v1` };
  const user = { role: "user", content: "Find a", timestamp: 1 };
  const context = { messages: [user], tools: [{ name: tools.name, description: tools.description, parameters: tools.schema,
    constrainedSampling: { type: "json_schema", strict: "require" } }] };
  const options = { apiKey, reasoning: "medium", fetch: relayFetch(api, "responses"), samplingParams: {
    reasoning: { effort: "medium", summary: "detailed" }, tool_choice: { type: "function", name: tools.name },
    top_p: 0.5, parallel_tool_calls: false, text: { verbosity: "low" },
  } };
  const first = await streamSimple(model, context, options).result();
  assert.equal(first.stopReason, "toolUse", first.errorMessage);
  const [thought, call] = first.content;
  assert.equal(thought.thinking, "Public summary");
  assert.equal(JSON.parse(thought.thinkingSignature).encrypted_content, "native-encrypted");
  assert.doesNotMatch(thought.thinkingSignature, /RAW_PRIVATE_REASONING/);
  assert.equal(call.id, "call_native|fc_native");
  assert.equal(received[0].tools[0].strict, true);
  assert.deepEqual(received[0].tool_choice, { type: "function", name: tools.name });
  assert.equal(received[0].parallel_tool_calls, false);
  assert.equal(received[0].top_p, 0.5);
  assert.deepEqual(received[0].text, { verbosity: "low" });
  assert.equal(received[0].reasoning.summary, "detailed");
  const toolResult = { role: "toolResult", toolCallId: call.id, toolName: tools.name, isError: false, timestamp: 2,
    content: [{ type: "text", text: "here" }] };
  const history = [user, first, toolResult];
  const next = await streamSimple(model, { ...context, messages: history }, options).result();
  assert.equal(next.stopReason, "stop", next.errorMessage);
  assert.equal(next.content.at(-1).text, "Found it");
  assert.equal(JSON.parse(next.content.at(-1).textSignature).id, "msg_native");
  const replay = received[1].input;
  assert.deepEqual(replay.find(({ type }) => type === "reasoning"), {
    type: "reasoning", id: "rs_native_1", summary: [{ type: "summary_text", text: "Public summary" }], encrypted_content: "native-encrypted",
  });
  assert.equal(replay.find(({ type }) => type === "function_call").id, "fc_native");
  assert.equal(replay.find(({ type }) => type === "function_call_output").call_id, "call_native");
  const third = await streamSimple(model, { ...context, messages: [...history, next, { ...user, content: "Again" }] }, options).result();
  assert.equal(third.stopReason, "stop", third.errorMessage);
  assert.ok(received[2].input.some(({ id }) => id === "msg_native"));
  assert.ok(received[2].input.some(({ id }) => id === "rs_native_2"));

  const plain = await api.generate("responses", post("responses", { model: model.id, input: "hello", reasoning: { effort: "medium" } }));
  assert.equal(plain.status, 200);
  assert.ok(!(await plain.json()).output.some(({ type }) => type === "reasoning"));
  const encryptedOnly = await api.generate("responses", post("responses", { model: model.id, input: "hello", stream: true,
    include: ["reasoning.encrypted_content"], reasoning: { effort: "medium" } }));
  const encryptedOutput = sse(await encryptedOnly.text()).at(-1).response.output;
  assert.deepEqual(encryptedOutput.map(({ type }) => type), ["reasoning", "function_call"]);
  assert.deepEqual(encryptedOutput[0].summary, []);
  assert.equal(encryptedOutput[0].encrypted_content, "native-encrypted");
});

test("rejects upstream failures without exposing details and aborts inference when the SSE body is canceled", async (t) => {
  await setEnv(t);
  const upstreamModel = { provider: "local", id: "mock/claude", input: ["text"], maxTokens: 512 };
  let activeSignal;
  let fail = true;
  const api = createModelApi(async () => ({
    async getAvailable() { return [upstreamModel]; },
    streamSimple(_selected, _context, { signal }) {
      activeSignal = signal;
      return {
        async *[Symbol.asyncIterator]() {
          if (fail) { yield { type: "error", error: { errorMessage: "private.example token=secret" } }; return; }
          yield { type: "start" };
          if (!signal.aborted) await once(signal, "abort");
        },
      };
    },
  }));
  const body = { model, input: "hello", stream: true };
  const rejected = await api.generate("responses", post("responses", body));
  assert.equal(rejected.status, 502);
  assert.doesNotMatch(await rejected.text(), /private|secret/);
  fail = false;
  const response = await api.generate("responses", post("responses", body));
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /response\.created/);
  await reader.cancel();
  assert.equal(activeSignal.aborted, true);
});

test("all protocols use the configured Anthropic provider, with SSE tool calls and stateless follow-up", async (t) => {
  await setEnv(t);
  const dir = await mkdtemp(join(tmpdir(), "pi-web-model-api-"));
  const received = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      received.push({ url: req.url, key: req.headers["x-api-key"], body });
      const followup = body.messages.some(({ content }) => Array.isArray(content) && content.some(({ type }) => type === "tool_result"));
      res.writeHead(200, { "content-type": "text/event-stream" });
      function send(type, value) { res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`); }
      send("message_start", { message: { id: "msg_upstream", type: "message", role: "assistant", model: "mock/claude", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 11, output_tokens: 0 } } });
      let index = 0;
      if (body.thinking?.type === "enabled") {
        send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
        send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: "Native summary" } });
        send("content_block_delta", { index, delta: { type: "signature_delta", signature: "opaque-signature" } });
        send("content_block_stop", { index });
        index++;
      }
      if (followup) {
        send("content_block_start", { index, content_block: { type: "text", text: "" } });
        send("content_block_delta", { index, delta: { type: "text_delta", text: "Found it" } });
      } else {
        send("content_block_start", { index, content_block: { type: "tool_use", id: "toolu_native", name: "lookup", input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: '{"key":' } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: '"a"}' } });
      }
      send("content_block_stop", { index });
      send("message_delta", { delta: { stop_reason: followup ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 7 } });
      send("message_stop", {});
      res.end();
    } catch { res.writeHead(500).end(); }
  }).listen(0, "127.0.0.1");
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  await once(server, "listening");
  const modelsPath = join(dir, "models.json");
  await writeFile(modelsPath, JSON.stringify({ providers: { local: {
    api: "anthropic-messages", baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: "sk-ant-upstream-test",
    models: [{ id: "mock/claude", maxTokens: 8192, reasoning: true, thinkingLevelMap: { low: null, xhigh: "high" } },
      { id: "not-exported", maxTokens: 512 }],
  } } }));
  const runtime = await ModelRuntime.create({ agentDir: dir, modelsPath });
  const api = createModelApi(async () => runtime);
  const publicId = "assistant";
  delete process.env.PI_WEB_MODEL_API_MODELS;
  await writeFile(join(process.env.PI_CODING_AGENT_DIR, "model-api.json"), JSON.stringify({
    models: [model], aliases: { [model]: publicId }, keys: [],
  }));
  const listing = await api.list(new Request(base + "/v1/models", { headers: headers(apiKey) }));
  const catalog = await listing.json();
  assert.deepEqual(catalog.data.map(({ id, owned_by }) => [id, owned_by]), [[publicId, "pi-web"]]);
  assert.deepEqual(catalog.data[0].supported_efforts, ["minimal", "medium", "high", "xhigh"]);
  const [discovered] = parseDiscoveredModels(catalog);
  assert.deepEqual(discovered.thinkingLevelMap, { low: null, xhigh: "xhigh", max: null });

  for (const protocol of ["chat", "responses", "messages"]) {
    const system = "Use a tool if needed.";
    const user = { role: "user", content: "Find a" };
    const body = protocol === "chat" ? { messages: [{ role: "system", content: system }, user], stream_options: { include_usage: true },
      tools: [{ type: "function", function: { name: tools.name, description: tools.description, parameters: tools.schema } }] }
      : protocol === "responses" ? { input: [user], instructions: system, store: false,
        tools: [{ type: "function", name: tools.name, description: tools.description, parameters: tools.schema }] }
        : { messages: [user], system, max_tokens: 128,
          tools: [{ name: tools.name, description: tools.description, input_schema: tools.schema }] };
    assert.equal((await api.generate(protocol, post(protocol, { ...body, model, stream: true }))).status, 404);
    const first = await api.generate(protocol, post(protocol, { ...body, model: publicId, stream: true }));
    assert.equal(first.status, 200, protocol);
    assert.match(first.headers.get("content-type"), /text\/event-stream/);
    const frames = await first.text();
    assert.doesNotMatch(frames, /mock\/claude/);
    const events = sse(frames);
    assert.equal(events[0].model ?? events[0].message?.model ?? events[0].response?.model, publicId);
    let history;
    if (protocol === "chat") {
      const calls = events.flatMap((entry) => entry.choices?.[0]?.delta.tool_calls ?? []);
      assert.equal(calls.map((call) => call.function.arguments).join(""), '{"key":"a"}');
      assert.equal(events.at(-2).usage.completion_tokens, 7);
      assert.equal(events.at(-1), "[DONE]");
      const call = { ...calls[0], function: { name: calls[0].function.name, arguments: '{"key":"a"}' } };
      delete call.index;
      const common = { ...body };
      delete common.stream_options;
      history = { ...common, messages: [...body.messages, { role: "assistant", content: null, tool_calls: [call] }, { role: "tool", tool_call_id: call.id, content: "here" }] };
    } else if (protocol === "responses") {
      const terminal = events.at(-1);
      assert.equal(terminal.type, "response.completed");
      assert.equal(terminal.response.usage.output_tokens, 7);
      const call = terminal.response.output[0];
      assert.equal(call.arguments, '{"key":"a"}');
      assert.equal(events.find((entry) => entry.type === "response.output_item.added").item.call_id, call.call_id);
      history = { ...body, input: [user, call, { type: "function_call_output", call_id: call.call_id, output: "here" }] };
    } else {
      const tool = events.find((entry) => entry.type === "content_block_start").content_block;
      const args = events.filter((entry) => entry.type === "content_block_delta").map((entry) => entry.delta.partial_json).join("");
      assert.equal(args, '{"key":"a"}');
      assert.equal(events.at(-2).usage.output_tokens, 7);
      assert.equal(events.at(-1).type, "message_stop");
      history = { ...body, messages: [user, { role: "assistant", content: [{ ...tool, input: JSON.parse(args) }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: tool.id, content: "here" }] }] };
    }
    assert.equal(received.at(-1).body.system.map(({ text }) => text).join(""), system);
    const next = await api.generate(protocol, post(protocol, { model: publicId, ...history }));
    assert.equal(next.status, 200, protocol);
    const reply = await next.json();
    assert.equal(reply.model, publicId);
    assert.match(JSON.stringify(reply), /Found it/);
    const upstreamMessages = received.at(-1).body.messages;
    assert.equal(upstreamMessages.at(-2).content[0].id, upstreamMessages.at(-1).content[0].tool_use_id);
  }
  assert.equal(received.length, 6);
  for (const request of received) {
    assert.equal(new URL(request.url, base).pathname, "/v1/messages");
    assert.equal(request.body.model, "mock/claude");
    assert.equal(request.key, "sk-ant-upstream-test");
  }
  assert.equal((await api.generate("responses", post("responses", { model: publicId, input: "hi", previous_response_id: "resp_1" }))).status, 400);
  assert.equal(received.length, 6);

  // A second Pi Web uses the SDK's actual Responses wire format, not a hand-built request.
  const relayModel = { ...runtime.getModel("local", "mock/claude"), ...discovered, api: "openai-responses",
    provider: "tx-pi", id: publicId, baseUrl: `${base}/v1` };
  const options = { apiKey, reasoning: "xhigh", fetch: relayFetch(api, "responses") };
  const user = { role: "user", content: "Find a", timestamp: Date.now() };
  const context = { messages: [user], tools: [{ name: tools.name, description: tools.description, parameters: tools.schema }] };
  const first = await streamSimple(relayModel, context, options).result();
  assert.equal(first.stopReason, "toolUse", first.errorMessage);
  const call = first.content.find(({ type }) => type === "toolCall");
  assert.deepEqual(call.arguments, { key: "a" });
  const result = { role: "toolResult", toolCallId: call.id, toolName: call.name,
    content: [{ type: "text", text: "here" }], isError: false, timestamp: Date.now() };
  const next = await streamSimple(relayModel, { ...context, messages: [user, first, result] }, options).result();
  assert.equal(next.stopReason, "stop", next.errorMessage);
  assert.deepEqual(next.content.map(({ type, text }) => [type, text]), [["text", "Found it"]]);
  for (const { body } of received.slice(6)) assert.equal(body.thinking.type, "enabled");

  for (const extra of [
    { include: "reasoning.encrypted_content" }, { include: ["web_search_call.action.sources"] },
    { reasoning: { effort: "medium", summary: "unsupported" } }, { reasoning: { effort: "medium", unknown: true } },
    { reasoning: { effort: "low" } }, { top_p: 1.25 }, { tool_choice: { type: "function", name: "not-declared" } },
    { tools: [{ type: "function", name: tools.name, parameters: tools.schema, strict: true }] },
  ]) {
    const rejected = await api.generate("responses", post("responses", { model: publicId, input: "hi", ...extra }));
    assert.equal(rejected.status, 400);
  }
  assert.equal(received.length, 8);

  const claude = { ...relayModel, api: "anthropic-messages", baseUrl: base };
  const anthropic = { apiKey, reasoning: "medium", fetch: relayFetch(api, "messages") };
  const a = await streamSimple(claude, context, anthropic).result();
  assert.equal(a.stopReason, "toolUse", a.errorMessage);
  const native = a.content.find(({ type }) => type === "thinking");
  assert.equal(native.thinkingSignature, "opaque-signature");
  const tool = a.content.find(({ type }) => type === "toolCall");
  assert.equal(tool.id, "toolu_native");
  const b = await streamSimple(claude, { ...context, messages: [user, a, { ...result, toolCallId: tool.id }] }, anthropic).result();
  assert.equal(b.stopReason, "stop", b.errorMessage);
  assert.equal(b.content.at(-1).text, "Found it");
  const anthropicBody = received.at(-1).body;
  assert.equal(anthropicBody.thinking.type, "enabled");
  assert.ok(anthropicBody.thinking.budget_tokens < anthropicBody.max_tokens);
  assert.ok(anthropicBody.messages.some(({ content }) => content.some((part) => part.signature === "opaque-signature")));
  assert.equal(anthropicBody.messages.at(-1).content[0].tool_use_id, "toolu_native");

  const forced = await api.generate("chat", post("chat", {
    model: publicId, messages: [user], top_p: 0.25, parallel_tool_calls: false,
    tool_choice: { type: "function", function: { name: tools.name } },
    tools: [{ type: "function", function: { name: tools.name, parameters: tools.schema } }],
  }));
  assert.equal(forced.status, 200, await forced.clone().text());
  assert.deepEqual(received.at(-1).body.tool_choice, { type: "tool", name: tools.name, disable_parallel_tool_use: true });
  assert.equal(received.at(-1).body.top_p, 0.25);
});
