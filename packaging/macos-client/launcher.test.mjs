import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = fileURLToPath(new URL("./", import.meta.url));
const run = promisify(execFile);

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-macos-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the offline shell bundles the shared Pi Web themes, controls and icon", (t) => {
  const dir = temp(t);
  execFileSync(process.execPath, [join(here, "build-shell.mjs"), dir]);
  const html = readFileSync(join(dir, "index.html"), "utf8");
  for (const [, resource] of html.matchAll(/ (?:src|href)="([^"]+)"/g)) {
    assert.match(resource, /^[a-z.-]+$/u, "the offline shell must not use network URLs");
    assert.ok(readFileSync(join(dir, resource)).length > 0, resource);
  }
  const css = readFileSync(join(dir, "pi-web.css"), "utf8");
  for (const selector of ['[data-theme="light"]', '[data-theme="dark"]', ".config-add-source-input", ".config-button-primary", ".config-button-danger"]) {
    assert.ok(css.includes(selector), selector);
  }
});

test("the macOS launcher handles install locations, server profiles and release zips", {
  skip: process.platform !== "darwin", timeout: 45_000,
}, async (t) => {
  try {
    execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" });
  } catch {
    t.skip("requires the macOS Swift command line tools");
    return;
  }
  const dir = temp(t);
  const binary = join(dir, "launcher-checks");
  const shared = join(here, "../macos/launcher");
  await run("swiftc", ["-o", binary, join(here, "tests/launcher-checks.swift"),
    join(here, "launcher/application-location.swift"), join(here, "launcher/server-url.swift"),
    join(shared, "updater.swift"), join(shared, "bundled-runtime.swift")], { timeout: 30_000 });

  const server = createServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    const asset = (name, path) => ({ name, browser_download_url: origin + path, digest: `sha256:${"0".repeat(64)}` });
    res.setHeader("Content-Type", "application/json");
    const assets = ["arm64", "x64"].flatMap((arch) => [
      asset(`Pi-Web-macos-${arch}.zip`, "/menu-bar"),
      asset(`Pi-Web-macos-client-${arch}`, "/without-extension"),
      asset(`Pi-Web-macos-client-${arch}.zip`, "/client"),
    ]);
    res.end(JSON.stringify({ tag_name: "v99.0.0", assets }));
  });
  t.after(() => server.close());
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  await run(binary, [], { timeout: 10_000, env: { ...process.env, PI_WEB_UPDATE_URL: `http://127.0.0.1:${server.address().port}/feed` } });
});
