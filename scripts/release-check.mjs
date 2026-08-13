import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.RECURSOPUS_RELEASE_PORT ?? process.env.RLM_OBSERVATORY_RELEASE_PORT ?? 4397);
const origin = `http://127.0.0.1:${port}`;
const entrypoint = resolve(root, "scripts/start-production.mjs");

if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new Error("RECURSOPUS_RELEASE_PORT must be an unprivileged TCP port.");
if (!existsSync(resolve(root, "dist/server/index.js"))) throw new Error("Production output is missing. Run `npm run build` first.");

const child = spawn(process.execPath, [entrypoint], {
  cwd: root,
  env: { ...process.env, NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
let diagnostics = "";
child.stdout.on("data", (chunk) => { diagnostics = `${diagnostics}${chunk}`.slice(-8_000); });
child.stderr.on("data", (chunk) => { diagnostics = `${diagnostics}${chunk}`.slice(-8_000); });

async function waitForReady() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Production server exited early.\n${diagnostics}`);
    try {
      const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(800) });
      if (response.ok) return;
    } catch {
      // The server may still be binding; retry within the fixed readiness window.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  throw new Error(`Production server did not become ready.\n${diagnostics}`);
}

async function verify() {
  await waitForReady();
  const [overview, knowledge, health, notice] = await Promise.all([
    fetch(`${origin}/`),
    fetch(`${origin}/?tab=knowledge`),
    fetch(`${origin}/api/health`),
    fetch(`${origin}/third-party-notices.txt`),
  ]);
  for (const response of [overview, knowledge, health, notice]) assert.equal(response.status, 200, `${response.url} must return 200`);

  const [overviewHtml, knowledgeHtml, healthJson, noticeText] = await Promise.all([
    overview.text(),
    knowledge.text(),
    health.json(),
    notice.text(),
  ]);
  assert.match(overviewHtml, /RECURSOPUS/);
  assert.match(knowledgeHtml, /KNOWLEDGE MAP/);
  assert.deepEqual(healthJson, { status: "ok", service: "recursopus", version: "1.0.0", persistence: "browser-indexeddb" });
  assert.match(noticeText, /MIT License/);
  assert.match(overview.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(overview.headers.get("x-frame-options"), "DENY");
  assert.equal(overview.headers.get("x-content-type-options"), "nosniff");
  assert.equal(overview.headers.get("referrer-policy"), "no-referrer");
  process.stdout.write(`Production release check passed at ${origin}.\n`);
}

try {
  await verify();
} finally {
  if (child.exitCode === null) child.kill();
}
