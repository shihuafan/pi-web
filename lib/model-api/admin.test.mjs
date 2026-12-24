import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createModelApi } = await jiti.import("./handler.ts");
const { createModelApiAdmin } = await jiti.import("./admin.ts");
const { environmentKeyId } = await jiti.import("./settings-types.ts");
const { createWebSessionToken } = await jiti.import("../web-auth.ts");
const base = "http://127.0.0.1:30141";
const password = "test-password";
const ref = "local/example/model";
const mockModel = { provider: "local", id: "example/model", name: "Example", input: ["text"], maxTokens: 128 };

async function configure(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-model-api-settings-"));
  const values = { PI_CODING_AGENT_DIR: dir, PI_WEB_PASSWORD: password, PI_WEB_MODEL_API_MODELS: undefined, PI_WEB_MODEL_API_KEY: undefined };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  const set = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  set(values);
  t.after(async () => { set(previous); await rm(dir, { recursive: true, force: true }); });
  return dir;
}

function adminRequest(method = "GET", body, { query = "", origin } = {}) {
  return new Request(`${base}/api/model-api${query}`, {
    method, headers: { host: new URL(base).host, ...(origin ? { origin } : {}), "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function list(api, key) {
  return api.list(new Request(`${base}/v1/models`, { headers: { host: new URL(base).host, authorization: `Bearer ${key}` } }));
}

test("the management API requires the browser session and rejects cross-origin requests", async (t) => {
  await configure(t);
  const admin = createModelApiAdmin(async () => { throw Error("Catalog must not load"); });
  const session = createWebSessionToken(password);
  assert.equal((await admin(adminRequest(), undefined)).status, 401);
  assert.equal((await admin(adminRequest("POST", { name: "test" }, { origin: "https://foreign.test" }), session)).status, 403);
  delete process.env.PI_WEB_PASSWORD;
  const response = await admin(adminRequest("POST", { name: "test" }), session);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).reason, "password_required");
});

test("managed keys are stored as hashes, appear only once, and revoke independently without restarting", async (t) => {
  const dir = await configure(t);
  const session = createWebSessionToken(password);
  const otherModel = { ...mockModel, id: "other/model", name: "Other" };
  const otherRef = "local/other/model";
  const catalog = [{ id: ref, name: mockModel.name }, { id: otherRef, name: otherModel.name }];
  const admin = createModelApiAdmin(async () => catalog);
  const api = createModelApi(async () => ({ getAvailable: async () => [mockModel, otherModel] }));
  const path = join(dir, "model-api.json");
  const manage = (method, body) => admin(adminRequest(method, body), session);
  assert.deepEqual(await (await admin(adminRequest("GET", undefined, { query: "?catalog=1" }), session)).json(), { models: catalog });
  assert.equal((await manage("PUT", { model: ref, allowed: true })).status, 400);
  assert.equal((await list(api, "anything")).status, 404);
  const [a, b] = await Promise.all([manage("POST", { name: "codex" }), manage("POST", { name: "claude" })]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(a.headers.get("cache-control"), "no-store");
  const first = await a.json();
  const second = await b.json();
  assert.match(first.key, /^piw_[a-f0-9]{64}$/);
  assert.notEqual(first.key, second.key);
  const stored = await readFile(path, "utf8");
  assert.ok(!stored.includes(first.key) && !stored.includes(second.key));
  assert.match(JSON.parse(stored).keys[0].hash, /^[a-f0-9]{64}$/);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o077, 0);
  assert.equal((await list(api, first.key)).status, 404);
  assert.equal((await manage("PUT", { id: first.info.id, model: "not/available", allowed: true })).status, 404);
  assert.equal((await manage("PUT", { id: first.info.id, model: ref, allowed: true })).status, 200);
  assert.equal((await list(api, second.key)).status, 404);
  assert.equal((await manage("PUT", { id: second.info.id, model: otherRef, allowed: true })).status, 200);
  const settings = await (await manage()).json();
  assert.equal(settings.enabled, true);
  assert.equal(settings.keys.length, 2);
  assert.ok(settings.keys.every((key) => !Object.hasOwn(key, "hash") && !Object.hasOwn(key, "key")));
  for (const [key, permitted] of [[first.key, ref], [second.key, otherRef]]) {
    const response = await list(api, key);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.map(({ id }) => id), [permitted]);
  }
  for (const protocol of ["chat", "responses", "messages"]) {
    const denied = await api.generate(protocol, new Request(`${base}/v1/test`, {
      method: "POST", headers: { host: new URL(base).host, "x-api-key": first.key, "content-type": "application/json" },
      body: JSON.stringify({ model: otherRef, messages: [{ role: "user", content: "Hello" }] }),
    }));
    assert.equal(denied.status, 404);
  }
  assert.equal((await manage("DELETE", { id: first.info.id })).status, 200);
  assert.equal((await list(api, first.key)).status, 401);
  assert.equal((await list(api, second.key)).status, 200);
  assert.equal((await manage("PUT", { id: second.info.id, model: otherRef, allowed: false })).status, 200);
  assert.equal((await list(api, second.key)).status, 404);
});

test("public IDs are unique per key, never grant access and are removed on revoke", async (t) => {
  await configure(t);
  const session = createWebSessionToken(password);
  const other = "local/other";
  const admin = createModelApiAdmin(async () => [ref, other].map((id) => ({ id, name: id })));
  const api = createModelApi(async () => ({ getAvailable: async () => [mockModel, { ...mockModel, id: "other" }] }));
  const manage = (method, body) => admin(adminRequest(method, body), session);
  const { key, info: { id } } = await (await manage("POST", { name: "client" })).json();
  const edit = (model, change) => manage("PUT", { id, model, ...change });
  const ids = async (key) => (await (await list(api, key)).json()).data.map((model) => model.id);
  const envKey = process.env.PI_WEB_MODEL_API_KEY = "test-env-api-key-at-least-32-characters";
  assert.equal((await manage("PUT", { id: environmentKeyId, model: ref, allowed: true })).status, 200);
  assert.equal((await manage("PUT", { id: environmentKeyId, model: ref, alias: "env" })).status, 200);
  assert.equal((await edit(ref, { alias: "client" })).status, 404);
  assert.equal((await edit(ref, { allowed: true })).status, 200);
  for (const alias of [true, null, "a\nb", "a".repeat(257)]) assert.equal((await edit(ref, { alias })).status, 400);
  assert.equal((await edit(ref, { alias: "client", allowed: true })).status, 400);
  assert.equal((await edit(ref, { alias: other })).status, 200);
  assert.equal((await edit(other, { allowed: true })).status, 409);
  assert.deepEqual(await ids(key), [other]);
  const saved = await (await edit(ref, { alias: "  client  " })).json();
  assert.deepEqual(saved.keys[0].aliases, { [ref]: "client" });
  assert.deepEqual(saved.aliases, { [ref]: "env" });
  assert.equal((await edit(other, { allowed: true })).status, 200);
  assert.equal((await edit(other, { alias: "client" })).status, 409);
  assert.equal((await edit(ref, { alias: other })).status, 409);
  assert.deepEqual(await ids(key), ["client", other]);
  assert.deepEqual(await ids(envKey), ["env"]);
  process.env.PI_WEB_MODEL_API_MODELS = ref;
  assert.deepEqual(await ids(key), [ref]);
  assert.deepEqual(await ids(envKey), [ref]);
  assert.equal((await edit(ref, { alias: "override" })).status, 409);
  delete process.env.PI_WEB_MODEL_API_MODELS;
  assert.deepEqual(await ids(key), ["client", other]);
  assert.equal((await edit(ref, { alias: "" })).status, 200);
  assert.deepEqual(await ids(key), [ref, other]);
  assert.equal((await edit(ref, { alias: "client" })).status, 200);
  assert.equal((await edit(ref, { allowed: false })).status, 200);
  assert.equal((await edit(ref, { alias: "stale" })).status, 404);
  assert.deepEqual(await ids(key), [other]);
  assert.equal((await edit(ref, { allowed: true })).status, 200);
  assert.deepEqual(await ids(key), [ref, other]);
});

test("legacy keys retain independent copies of the shared list, but new keys start empty", async (t) => {
  const dir = await configure(t);
  const admin = createModelApiAdmin(async () => [{ id: ref, name: mockModel.name }]);
  const session = createWebSessionToken(password);
  const manage = (method, body) => admin(adminRequest(method, body), session);
  const api = createModelApi(async () => ({ getAvailable: async () => [mockModel] }));
  const create = async (name) => (await manage("POST", { name })).json();
  const first = await create("first");
  const second = await create("second");
  const path = join(dir, "model-api.json");
  const store = JSON.parse(await readFile(path, "utf8"));
  store.models = [ref];
  for (const key of store.keys) delete key.modelIds;
  await writeFile(path, JSON.stringify(store));
  assert.equal((await list(api, first.key)).status, 200);
  process.env.PI_WEB_MODEL_API_KEY = "test-env-api-key-at-least-32-characters";
  assert.equal((await manage("PUT", { id: environmentKeyId, model: ref, allowed: false })).status, 200);
  assert.equal((await list(api, first.key)).status, 200);
  assert.equal((await manage("PUT", { id: first.info.id, model: ref, allowed: false })).status, 200);
  assert.equal((await list(api, first.key)).status, 404);
  assert.equal((await list(api, second.key)).status, 200);
  assert.equal((await list(api, (await create("third")).key)).status, 404);
});

test("an environment allowlist overrides saved lists; the environment key has a separate list and cannot be deleted", async (t) => {
  await configure(t);
  const session = createWebSessionToken(password);
  const admin = createModelApiAdmin(async () => [{ id: ref, name: mockModel.name }]);
  const api = createModelApi(async () => ({ getAvailable: async () => [mockModel] }));
  const manage = (method, body) => admin(adminRequest(method, body), session);
  const { key, info } = await (await manage("POST", { name: "browser" })).json();
  const environmentKey = "test-env-api-key-at-least-32-characters";
  process.env.PI_WEB_MODEL_API_KEY = environmentKey;
  const allow = (id) => manage("PUT", { id, model: ref, allowed: true });
  assert.equal((await allow(info.id)).status, 200);
  assert.equal((await list(api, environmentKey)).status, 404);
  process.env.PI_WEB_MODEL_API_MODELS = ref;
  assert.equal((await list(api, environmentKey)).status, 200);
  process.env.PI_WEB_MODEL_API_MODELS = "";
  const state = await (await manage()).json();
  assert.equal(state.environmentModels, true);
  assert.equal(state.environmentKey, true);
  assert.equal(state.enabled, false);
  assert.deepEqual(state.modelIds, []);
  assert.deepEqual(state.keys, [info]);
  assert.equal((await allow(info.id)).status, 409);
  assert.equal((await allow(environmentKeyId)).status, 409);
  assert.equal((await list(api, key)).status, 404);
  delete process.env.PI_WEB_MODEL_API_MODELS;
  assert.equal((await list(api, key)).status, 200);
  assert.equal((await list(api, environmentKey)).status, 404);
  assert.equal((await allow(environmentKeyId)).status, 200);
  assert.equal((await manage("DELETE", { id: environmentKeyId })).status, 404);
  assert.equal((await manage("DELETE", { id: info.id })).status, 200);
  assert.equal((await list(api, key)).status, 401);
  assert.equal((await list(api, environmentKey)).status, 200);
});
