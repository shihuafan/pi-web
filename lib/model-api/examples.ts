import type { Protocol } from "./request";

export const exampleEndpoints = {
  chat: { label: "OpenAI Chat Completions", path: "/v1/chat/completions" },
  responses: { label: "OpenAI Responses", path: "/v1/responses" },
  messages: { label: "Anthropic Messages", path: "/v1/messages" },
  models: { label: "GET /v1/models", path: "/v1/models" },
} as const;

export type ExampleEndpoint = Protocol | "models";

// Model IDs come from providers and can contain shell metacharacters.
function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function modelApiExample(origin: string, endpoint: ExampleEndpoint, model: string) {
  const anthropic = endpoint === "messages";
  const baseUrl = anthropic ? origin : `${origin}/v1`;
  const url = origin + exampleEndpoints[endpoint].path;
  const auth = anthropic ? "x-api-key: $PI_WEB_MODEL_API_KEY" : "Authorization: Bearer $PI_WEB_MODEL_API_KEY";
  const messages = [{ role: "user", content: "Hello" }];
  const body = endpoint === "models" ? null
    : endpoint === "responses" ? { model, input: "Hello", store: false }
    : anthropic ? { model, messages, max_tokens: 64 } : { model, messages };
  const curl = [
    `curl -sS ${shellQuote(url)}`,
    `-H "${auth}"`,
    ...(anthropic ? ["-H 'anthropic-version: 2023-06-01'"] : []),
    ...(body ? ["-H 'Content-Type: application/json'", `-d ${shellQuote(JSON.stringify(body))}`] : []),
  ].join(" \\\n  ");

  const client = anthropic ? "Anthropic" : "OpenAI";
  const pkg = anthropic ? "anthropic" : "openai";
  const args = `model=${JSON.stringify(model)}, messages=${JSON.stringify(messages)}`;
  const call = endpoint === "models" ? "client.models.list()"
    : endpoint === "responses" ? `client.responses.create(model=${JSON.stringify(model)}, input="Hello", store=False)`
    : anthropic ? `client.messages.create(${args}, max_tokens=64)` : `client.chat.completions.create(${args})`;
  const python = `# pip install -U ${pkg}
import os
from ${pkg} import ${client}

client = ${client}(
    base_url=${JSON.stringify(baseUrl)},
    api_key=os.environ["PI_WEB_MODEL_API_KEY"],
)
print(${call})`;
  return { baseUrl, url, auth, curl, python };
}
