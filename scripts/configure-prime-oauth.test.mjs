import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  configurePrimeOAuthCompatibility,
  mergePrimeOAuthCompatibility,
} from "./configure-prime-oauth.mjs";

test("merges the OAuth protocol header without replacing user providers", () => {
  const existing = {
    providers: {
      anthropic: { baseUrl: "https://example.invalid" },
      "openai-codex": { headers: { "x-local-header": "kept" } },
    },
  };

  const result = mergePrimeOAuthCompatibility(existing, "0.146.0");
  assert.equal(result.changed, true);
  assert.equal(result.config.providers.anthropic.baseUrl, "https://example.invalid");
  assert.deepEqual(result.config.providers["openai-codex"].headers, {
    "x-local-header": "kept",
    version: "0.146.0",
  });
  assert.equal(existing.providers["openai-codex"].headers.version, undefined);
});

test("writes a backup and is idempotent", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "recursopus-prime-oauth-"));
  const modelsPath = join(agentDir, "models.json");
  writeFileSync(modelsPath, '{\n  // local configuration\n  "providers": {"example": {"headers": {"x-test": "kept"}}}\n}\n');

  const output = { write() {} };
  const first = configurePrimeOAuthCompatibility({ agentDir, protocolVersion: "0.146.0", output });
  assert.equal(first.changed, true);
  assert.ok(first.backupPath);
  assert.match(readFileSync(first.backupPath, "utf8"), /local configuration/);

  const saved = JSON.parse(readFileSync(modelsPath, "utf8"));
  assert.equal(saved.providers.example.headers["x-test"], "kept");
  assert.equal(saved.providers["openai-codex"].headers.version, "0.146.0");

  const second = configurePrimeOAuthCompatibility({ agentDir, protocolVersion: "0.146.0", output });
  assert.equal(second.changed, false);
  assert.equal(second.backupPath, undefined);
});
