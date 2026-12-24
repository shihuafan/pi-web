import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { isRecord } from "../is-record";
import { ModelApiError } from "./request";
import {
  environmentKeyId, publicModelId, type ModelApiAccess, type ModelApiEdit,
  type ModelApiKeyCreated, type ModelApiKeyInfo, type ModelApiSettings,
} from "./settings-types";

type StoredKey = ModelApiKeyInfo & { hash: string };
type StoredSettings = ModelApiAccess & { keys: StoredKey[] };
const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

function modelList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) throw new Error("Invalid model-api.json");
  return [...new Set(value)];
}

function validAlias(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value === value.trim() && !/\p{Cc}/u.test(value);
}

// Include temporarily unavailable models in collision checks: they can reappear at any time.
function modelRoutes(access: ModelApiAccess) {
  return new Map(access.modelIds.map((id) => [publicModelId(access, id), id]));
}

function readAccess(modelIds: string[], aliases: unknown = {}): ModelApiAccess {
  if (!isRecord(aliases)) throw new Error("Invalid model-api.json");
  const ids = new Set(modelIds);
  for (const [id, alias] of Object.entries(aliases)) {
    if (!ids.has(id) || !validAlias(alias)) throw new Error("Invalid model-api.json");
  }
  const access = { modelIds, aliases: aliases as Record<string, string> };
  if (modelRoutes(access).size !== modelIds.length) throw new Error("Duplicate public model ID in model-api.json");
  return access;
}

function readStore(path: string): StoredSettings {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { modelIds: [], aliases: {}, keys: [] };
    throw error;
  }
  if (!isRecord(raw) || !Array.isArray(raw.keys)) throw new Error("Invalid model-api.json");
  // The former shared list remains the environment key's list. Take a snapshot
  // for each legacy key before any edit, including an edit to the environment key.
  const access = readAccess(modelList(raw.models), raw.aliases);
  const keys = raw.keys.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === environmentKeyId || typeof entry.name !== "string"
      || typeof entry.prefix !== "string" || typeof entry.createdAt !== "number"
      || typeof entry.hash !== "string" || !/^[a-f0-9]{64}$/.test(entry.hash)) throw new Error("Invalid model-api.json");
    return { id: entry.id, name: entry.name, prefix: entry.prefix, createdAt: entry.createdAt, hash: entry.hash,
      ...readAccess(entry.modelIds === undefined ? [...access.modelIds] : modelList(entry.modelIds), entry.aliases) };
  });
  return { ...access, keys };
}

function environmentModels() {
  const override = process.env.PI_WEB_MODEL_API_MODELS;
  return override === undefined ? undefined : modelList(override.split(",").map((id) => id.trim()).filter(Boolean));
}

function environmentKeyHash() {
  const key = process.env.PI_WEB_MODEL_API_KEY?.trim();
  return key && key.length >= 32 && !/\s/.test(key) ? hashKey(key) : undefined;
}

function effective(agentDir: string) {
  const store = readStore(join(agentDir, "model-api.json"));
  const override = environmentModels();
  const environmentHash = environmentKeyHash();
  const access = override ? { modelIds: override, aliases: {} } : { modelIds: store.modelIds, aliases: store.aliases };
  const keys = override ? store.keys.map((entry) => ({ ...entry, ...access })) : store.keys;
  const enabled = keys.some((key) => key.modelIds.length > 0) || (!!environmentHash && access.modelIds.length > 0);
  return { keys, ...access, enabled, environmentHash, environmentModels: override !== undefined };
}

export function authorizedModelRoutes(key: string | null | undefined, agentDir = getAgentDir()) {
  const policy = effective(agentDir);
  if (!policy.enabled) throw new ModelApiError(404, "Model API is not enabled");
  const supplied = Buffer.from(hashKey(key ?? ""), "hex");
  let allowed: ModelApiAccess | undefined;
  // Check every hash, without combining permissions from different clients.
  for (const entry of policy.keys) {
    if (timingSafeEqual(supplied, Buffer.from(entry.hash, "hex"))) allowed = entry;
  }
  if (policy.environmentHash && timingSafeEqual(supplied, Buffer.from(policy.environmentHash, "hex"))) allowed = policy;
  if (!key || !allowed) throw new ModelApiError(401, "Invalid model API key");
  if (!allowed.modelIds.length) throw new ModelApiError(404, "Model API is not enabled for this key");
  return modelRoutes(allowed);
}

export function readModelApiSettings(agentDir = getAgentDir()): ModelApiSettings {
  const { modelIds, aliases, enabled, environmentModels, environmentHash, keys } = effective(agentDir);
  return { modelIds, aliases, enabled, environmentModels, environmentKey: !!environmentHash,
    keys: keys.map(({ id, name, prefix, createdAt, modelIds, aliases }) => ({ id, name, prefix, createdAt, modelIds, aliases })) };
}

async function mutate<T>(update: (settings: StoredSettings) => T, agentDir: string): Promise<T> {
  const path = join(agentDir, "model-api.json");
  mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(path, { realpath: false, retries: { retries: 8, minTimeout: 20, maxTimeout: 250 } });
  try {
    const settings = readStore(path);
    const result = update(settings);
    const { modelIds: models, aliases, keys } = settings;
    writePrivateFileAtomicSync(path, `${JSON.stringify({ models, aliases, keys }, null, 2)}\n`);
    return result;
  } finally { await release(); }
}

export function setModelApiModel(keyId: string, id: string, edit: ModelApiEdit, agentDir = getAgentDir()) {
  return mutate((settings) => {
    if (process.env.PI_WEB_MODEL_API_MODELS !== undefined) throw new ModelApiError(409, "Model allowlist is set by the environment");
    const key = settings.keys.find((entry) => entry.id === keyId);
    if (!key && !(keyId === environmentKeyId && environmentKeyHash())) throw new ModelApiError(404, "API key not found");
    const access = key ?? settings;
    if ("alias" in edit) {
      // A stale rename must never grant access after another administrator revoked it.
      if (!access.modelIds.includes(id)) throw new ModelApiError(404, "Model is not enabled for this key");
      const alias = edit.alias.trim();
      if (!alias || alias === id) delete access.aliases[id];
      else {
        if (!validAlias(alias)) throw new ModelApiError(400, "Invalid public model ID");
        access.aliases[id] = alias;
      }
    } else if (edit.allowed) {
      if (!access.modelIds.includes(id)) access.modelIds.push(id);
    } else {
      access.modelIds = access.modelIds.filter((model) => model !== id);
      delete access.aliases[id];
    }
    if (modelRoutes(access).size !== access.modelIds.length) throw new ModelApiError(409, "Public model ID already in use for this key");
  }, agentDir);
}

export function createModelApiKey(name: string, agentDir = getAgentDir()): Promise<ModelApiKeyCreated> {
  return mutate((settings) => {
    if (settings.keys.length >= 100) throw new ModelApiError(409, "At most 100 API keys can be created");
    const key = `piw_${randomBytes(32).toString("hex")}`;
    const info = { id: randomUUID(), name, prefix: key.slice(0, 12), createdAt: Date.now(), modelIds: environmentModels() ?? [], aliases: {} };
    settings.keys.push({ ...info, modelIds: [], hash: hashKey(key) });
    return { key, info };
  }, agentDir);
}

export function deleteModelApiKey(id: string, agentDir = getAgentDir()) {
  return mutate((settings) => {
    const index = settings.keys.findIndex((entry) => entry.id === id);
    if (index === -1) throw new ModelApiError(404, "API key not found");
    settings.keys.splice(index, 1);
  }, agentDir);
}
