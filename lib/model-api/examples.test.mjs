import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { createJiti } from "jiti";
import { modelApiExample } from "./examples.ts";

const { decodeRequest } = await createJiti(import.meta.url).import("./request.ts");
const origin = "https://pi.example:9999";
const model = `provider/org/model's-"id"-$(echo test)`;

// Capture the arguments that a POSIX shell would pass to curl, without making an HTTP request.
function curlArgs(example) {
  return execFileSync("sh", ["-c", `curl() { printf '%s\\0' "$@"; }\n${example.curl}`], {
    encoding: "utf8", env: { PI_WEB_MODEL_API_KEY: "example-key" },
  }).split("\0").slice(0, -1);
}

for (const [protocol, path, sdkMethod] of [
  ["chat", "/v1/chat/completions", "chat.completions.create"],
  ["responses", "/v1/responses", "responses.create"],
  ["messages", "/v1/messages", "messages.create"],
  ["models", "/v1/models", "models.list"],
]) {
  test(`connection guide: ${protocol} URL, authentication and request`, { skip: process.platform === "win32" }, () => {
    const example = modelApiExample(origin, protocol, model);
    const args = curlArgs(example);
    assert.equal(example.baseUrl, protocol === "messages" ? origin : `${origin}/v1`);
    assert.ok(args.includes(origin + path));
    assert.ok(args.includes(protocol === "messages" ? "x-api-key: example-key" : "Authorization: Bearer example-key"));
    assert.ok(example.python.includes(`base_url="${example.baseUrl}"`));
    assert.ok(example.python.includes(`client.${sdkMethod}(`));
    if (protocol === "models") {
      assert.ok(!args.includes("-d"));
      return;
    }
    assert.ok(args.includes("Content-Type: application/json"));
    const body = JSON.parse(args[args.indexOf("-d") + 1]);
    assert.equal(body.model, model);
    assert.ok(example.python.includes(JSON.stringify(model)));
    const decoded = decodeRequest(protocol, body, { input: ["text"], maxTokens: 512 });
    assert.deepEqual(decoded.context.messages[0].content, [{ type: "text", text: "Hello" }]);
    if (protocol === "responses") assert.equal(body.store, false);
    if (protocol === "messages") assert.equal(decoded.options.maxTokens, 64);
  });
}
