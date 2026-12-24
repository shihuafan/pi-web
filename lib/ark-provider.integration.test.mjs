import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

// Exercise extension discovery, Pi's persisted model store and real SDK wire
// formats. The fake Connector, IAM and gateway never leave this process.
test("Ark restores an offline catalog and scopes prompt caching to the Pi session", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-ark-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.PI_CODING_AGENT_DIR = dir;
  delete process.env.PI_OFFLINE;
  await mkdir(join(dir, "extensions"));
  await copyFile(new URL("../extensions/ark/index.ts", import.meta.url), join(dir, "extensions", "ark.ts"));
  const requests = [];
  let catalogs = 0;
  const server = createServer(async (req, res) => {
    if (req.url === "/api/plan/v3/models") {
      if (++catalogs > 1) return res.writeHead(503).end();
      return res.end(JSON.stringify({ data: [
        { id: "glm", context_window: 1048576, max_output_tokens: 131072, api_supported: { messages: true, "chat/completions": true, responses: false },
          effort: { supported_levels: ["low", "high", "max", "none"], default_level: "high" } },
        { id: "gpt", api_supported: { responses: true, messages: true, "chat/completions": true },
          modalities: { input_modalities: ["text", "image", "video", "audio"], output_modalities: ["text"] },
          token_limits: { context_window: 1050000, max_output_token_length: 128000 },
          effort: { supported_levels: ["low", "medium", "high", "xhigh", "max"], default_level: "medium" } },
        { id: "gpt-no-cache", api_supported: { responses: true }, features: { cache: { prefix_cache: false, session_cache: false } } },
        { id: "chat", api_supported: { "chat/completions": true } },
        { id: "image", api_supported: { "images/generations": true } },
      ] }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path: req.url.split("?")[0], session: req.headers["x-session-id"], body });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    if (body.model === "glm") {
      send("message_start", { message: { id: "msg_a", role: "assistant", model: "glm", content: [], usage: { input_tokens: 4, cache_read_input_tokens: 16, output_tokens: 0 } } });
      send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } });
      send("message_stop", {});
    } else if (["gpt", "gpt-no-cache"].includes(body.model)) {
      send("response.completed", { response: { id: "resp_a", status: "completed", output: [], usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 16 }, output_tokens: 1, total_tokens: 21 } } });
    } else {
      // Simulate a hit only on an exact prefix and key match.
      const prior = requests.slice(0, -1).find(r => r.body.model === body.model && r.session === req.headers["x-session-id"]);
      const hit = body.prompt_cache_key && prior && prior.body.prompt_cache_key === body.prompt_cache_key &&
        JSON.stringify(prior.body.messages) === JSON.stringify(body.messages.slice(0, prior.body.messages.length));
      const cached = hit ? 16 : 0;
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, prompt_tokens_details: { cached_tokens: cached }, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`);
    }
    res.end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const connector = "https://ark.bytedance.net/api/bff/ark-connector";
  const iam = "https://iam.bytedance.net/agentplan/v1/credential-resolve-with-delegation";
  const cn = "https://ark-cn-beijing.bytedance.net";
  const international = "https://ark-ap-southeast.byteintl.net";
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let exchanges = 0, rejectedAccess, base = international, pending = false;
  let nextExchange;
  const destinations = [];
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const auth = req.headers.get("authorization");
    assert.equal(req.redirect, "error");
    assert.equal(req.headers.get("x-ark-connector"), "1");
    if (req.url === `${connector}/login?cloud-locale=zh`) {
      assert.equal(auth, null);
      return Response.json({ authorization_url: "https://login.example.org/approve", poll_token: "fake-poll" });
    }
    if (req.url === `${connector}/poll`) {
      assert.equal(auth, "Bearer fake-poll");
      if (pending) return Response.json({ error: "authorization_pending" }, { status: 400 });
      return Response.json({ session_token: "fake-session" });
    }
    if (req.url === `${connector}/jwt`) {
      assert.equal(auth, "Bearer fake-session");
      return Response.json({ jwt: "fake-jwt" });
    }
    if (req.url === iam) {
      assert.equal(auth, "Bearer fake-jwt");
      assert.deepEqual(await req.json(), { agent_name: "asi-desktop" });
      const gate = nextExchange;
      if (gate) {
        nextExchange = undefined;
        gate.started.resolve();
        await gate.finish.promise;
        req.signal.throwIfAborted();
      }
      return Response.json({ credential: { token: `fake-asi-${++exchanges}` }, base_url: base });
    }
    const url = new URL(req.url);
    destinations.push(url.origin);
    assert.equal(req.headers.get("x-api-key"), null);
    assert.match(auth, /^Bearer fake-asi-\d+$/);
    if (url.origin === cn) return new Response("seat not found", { status: 403 });
    if (auth === `Bearer ${rejectedAccess}`) return new Response(null, { status: 401 });
    assert.equal(url.origin, international);
    return originalFetch(`http://127.0.0.1:${server.address().port}${url.pathname}`, init);
  };
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
  const { createModelRuntimeWithExtensions } = await jiti.import("./model-runtime.ts");
  const runtime = await createModelRuntimeWithExtensions();
  const provider = runtime.getProvider("ark");
  assert.ok(provider?.auth.oauth.login);
  const interaction = { notify(event) {
    assert.deepEqual(event, { type: "auth_url", url: "https://login.example.org/approve" });
  }, prompt: () => assert.fail("Ark does not require a pasted code") };
  const refresh = { providers: ["ark"], force: true };
  assert.deepEqual((await runtime.refresh(refresh)).errors, new Map());
  assert.equal(catalogs, 0);
  await runtime.login("ark", "oauth", interaction);
  assert.equal(exchanges, 1);
  assert.equal(catalogs, 0);
  assert.deepEqual((await runtime.refresh(refresh)).errors, new Map());
  assert.equal(catalogs, 1);
  assert.deepEqual(destinations, [international]);
  assert.doesNotMatch(await readFile(join(dir, "models-store.json"), "utf8"), /fake-(session|asi|jwt|poll)/);
  const restored = await createModelRuntimeWithExtensions();
  assert.equal(catalogs, 1);
  const models = (await restored.getAvailable()).filter(m => m.provider === "ark");
  assert.deepEqual(models.map(m => m.id).sort(), ["chat", "glm", "gpt", "gpt-no-cache"]);
  assert.equal(restored.getModel("ark", "glm").contextWindow, 1048576);
  assert.equal(restored.getModel("ark", "glm").maxTokens, 131072);
  assert.ok((await restored.refresh(refresh)).errors.has("ark"));
  assert.ok(restored.getModel("ark", "glm"));

  const paths = { glm: "/api/plan/v1/messages", gpt: "/api/plan/v3/responses", chat: "/api/plan/v3/chat/completions" };
  for (const model of models.filter(m => m.id !== "gpt-no-cache")) {
    const call = (rt, sessionId, cacheRetention = "short") => rt.completeSimple(rt.getModel("ark", model.id), {
      systemPrompt: "stable prefix", messages: [{ role: "user", content: "hello", timestamp: 1 }],
    }, { sessionId, cacheRetention, maxRetries: 0 });
    const results = await Promise.all([call(runtime, "first"), call(restored, "another")]);
    const repeat = await call(restored, "first");
    assert.equal(repeat.stopReason, "stop", repeat.errorMessage);
    assert.equal(repeat.usage.cacheRead, 16);
    await call(restored, "private", "none");
    for (const result of results) {
      assert.equal(result.stopReason, "stop", result.errorMessage);
      assert.equal(result.usage.cacheRead, model.id === "chat" ? 0 : 16);
    }
    const calls = requests.filter(r => r.body.model === model.id);
    assert.deepEqual(calls.map(c => c.session).slice(0, 2).sort(), ["another", "first"]);
    assert.equal(calls[2].session, "first");
    assert.equal(calls[3].session, undefined);
    for (const { path, session, body } of calls) {
      assert.equal(path, paths[model.id]);
      if (model.id === "glm") assert.equal(body.system[0].cache_control?.type, session ? "ephemeral" : undefined);
      else assert.equal(body.prompt_cache_key, session);
    }
  }

  await t.test("Ark advertises only its supported thinking levels and sends the selected effort", async () => {
    const gpt = restored.getModel("ark", "gpt");
    const glm = restored.getModel("ark", "glm");
    assert.deepEqual(getSupportedThinkingLevels(gpt), ["low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(getSupportedThinkingLevels(glm), ["off", "low", "high", "max"]);
    assert.equal(glm.thinkingLevelMap.off, "none");
    assert.deepEqual(getSupportedThinkingLevels(restored.getModel("ark", "chat")), ["off"]);

    assert.deepEqual(gpt.input, ["text", "image"]);
    assert.equal(gpt.contextWindow, 1050000);
    assert.equal(gpt.maxTokens, 128000);
    assert.deepEqual(restored.getModel("ark", "chat").input, ["text"]);
    const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/3u0AAAAASUVORK5CYII=";
    const result = await restored.completeSimple(gpt, {
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }, { type: "image", mimeType: "image/png", data: image }], timestamp: 1 }],
    }, { reasoning: "xhigh", maxRetries: 0 });
    assert.equal(result.stopReason, "stop", result.errorMessage);
    assert.equal(requests.at(-1).path, paths.gpt);
    assert.equal(requests.at(-1).body.reasoning?.effort, "xhigh");
    const input = requests.at(-1).body.input.flatMap(item => item.content ?? []);
    assert.ok(input.some(part => part.type === "input_image" && part.image_url === `data:image/png;base64,${image}`));
  });

  await t.test("Ark omits cache hints when the catalog explicitly disables them", async () => {
    const result = await restored.completeSimple(restored.getModel("ark", "gpt-no-cache"), {
      messages: [{ role: "user", content: "hello", timestamp: 1 }],
    }, { sessionId: "no-cache-capability", cacheRetention: "short", maxRetries: 0 });
    assert.equal(result.stopReason, "stop", result.errorMessage);
    assert.equal(requests.at(-1).session, undefined);
    assert.equal(requests.at(-1).body.prompt_cache_key, undefined);
  });

  await t.test("Model API keeps the Ark prefix and forwards cache usage on a follow-up", async () => {
    process.env.PI_WEB_MODEL_API_KEY = "test-only-client-key-01234567890123456789";
    process.env.PI_WEB_MODEL_API_MODELS = "ark/chat";
    const { createModelApi } = await jiti.import("./model-api/handler.ts");
    const api = createModelApi(async () => restored);
    const history = [{ role: "system", content: "fixed instructions" }, { role: "user", content: "hello" }];
    async function turn(id) {
      const response = await api.generate("chat", new Request("http://127.0.0.1:30141/v1/chat/completions", {
        method: "POST",
        headers: { host: "127.0.0.1:30141", "content-type": "application/json", "x-session-id": id,
          authorization: `Bearer ${process.env.PI_WEB_MODEL_API_KEY}` },
        body: JSON.stringify({ model: "ark/chat", messages: history, prompt_cache_key: "shared-template" }),
      }));
      assert.equal(response.status, 200);
      return response.json();
    }
    const first = await turn("one");
    assert.equal(first.usage.prompt_tokens_details.cached_tokens, 0);
    history.push(first.choices[0].message, { role: "user", content: "next" });
    const next = await turn("one");
    assert.equal(next.usage.prompt_tokens_details.cached_tokens, 16);
    assert.equal(next.usage.prompt_tokens, 20);
    assert.equal((await turn("two")).usage.prompt_tokens_details.cached_tokens, 0);
    const [a, b, c] = requests.slice(-3);
    assert.match(a.session, /^[a-f0-9]{64}$/);
    assert.equal(a.session, b.session);
    assert.notEqual(a.session, c.session);
    assert.equal(b.body.prompt_cache_key, b.session);
  });

  const call = (signal) => restored.completeSimple(restored.getModel("ark", "chat"), {
    messages: [{ role: "user", content: "hello", timestamp: 1 }],
  }, { sessionId: "retry", maxRetries: 0, signal });
  await t.test("canceling the first caller doesn't cancel a shared 401 refresh", async () => {
    rejectedAccess = "fake-asi-1";
    const gate = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
    nextExchange = gate;
    const abort = new AbortController();
    const first = call(abort.signal);
    await gate.started.promise;
    const second = call();
    abort.abort();
    assert.equal((await first).stopReason, "aborted");
    gate.finish.resolve();
    const result = await second;
    assert.equal(result.stopReason, "stop", result.errorMessage);
    assert.equal(exchanges, 2);
    assert.equal(requests.at(-1).body.prompt_cache_key, "retry");
  });
  await t.test("Pi renews expired OAuth under lock; without IAM routing, seat errors switch region", async () => {
    const authPath = join(dir, "auth.json");
    const auth = JSON.parse(await readFile(authPath, "utf8"));
    auth.ark.expires = 1;
    await writeFile(authPath, JSON.stringify(auth));
    base = undefined;
    rejectedAccess = "fake-asi-3";
    assert.equal((await call()).stopReason, "stop");
    assert.deepEqual(destinations.slice(-3), [cn, international, international]);
    assert.equal(exchanges, 4);
    // Scheduled renewal persisted under Pi's lock; the early 401 replacement
    // is reused by this runtime without changing the saved credential.
    assert.equal(JSON.parse(await readFile(authPath, "utf8")).ark.access, "fake-asi-3");
    assert.equal((await call()).stopReason, "stop");
    assert.deepEqual(destinations.slice(-2), [international, international]);
  });
  await t.test("a new login never inherits another account's models or sends credentials to arbitrary hosts", async () => {
    base = "https://ark.example.org";
    await assert.rejects(runtime.login("ark", "oauth", interaction), /Invalid Ark gateway/);
    base = cn;
    await runtime.login("ark", "oauth", interaction);
    assert.equal(runtime.getModel("ark", "chat"), undefined);
    assert.equal((await createModelRuntimeWithExtensions()).getModel("ark", "chat"), undefined);
    assert.equal(catalogs, 2);
  });
  await t.test("canceling a pending login stops polling", async () => {
    pending = true;
    const abort = new AbortController();
    const operation = provider.auth.oauth.login({ ...interaction, signal: abort.signal });
    setImmediate(() => abort.abort());
    await assert.rejects(operation, { name: "AbortError" });
  });
});
