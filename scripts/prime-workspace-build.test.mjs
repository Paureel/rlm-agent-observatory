import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";

import {
  PRIME_WORKSPACE_BUILD_ARTIFACTS,
  missingPrimeWorkspaceBuildArtifacts,
} from "./prime-workspace-build.mjs";

test("fresh Prime checkouts require every workspace runtime artifact", () => {
  const primeRoot = resolve("fixture-prime");
  const missing = missingPrimeWorkspaceBuildArtifacts(primeRoot, () => false);

  assert.deepEqual(missing, [...PRIME_WORKSPACE_BUILD_ARTIFACTS]);
});

test("a partially built Prime checkout reports only absent runtime artifacts", () => {
  const primeRoot = resolve("fixture-prime");
  const present = new Set(
    PRIME_WORKSPACE_BUILD_ARTIFACTS.slice(0, -1).map((path) => resolve(primeRoot, path)),
  );

  assert.deepEqual(
    missingPrimeWorkspaceBuildArtifacts(primeRoot, (path) => present.has(path)),
    ["packages/agent/dist/index.js"],
  );
});

test("a complete Prime workspace does not trigger a redundant build", () => {
  assert.deepEqual(missingPrimeWorkspaceBuildArtifacts(resolve("fixture-prime"), () => true), []);
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { primeWorkflowBuildIsCurrent, recordPrimeWorkflowBuild } from "./prime-workspace-build.mjs";

test("source patches installed before setup still invalidate compiled agent runtime", () => {
  const dir = mkdtempSync(resolve(tmpdir(), "prime-build-stamp-"));
  try {
    mkdirSync(resolve(dir, "packages/agent/src"), {recursive:true});
    const file = resolve(dir, "packages/agent/src/agent-loop.ts");
    writeFileSync(file, "original runtime");
    assert.equal(primeWorkflowBuildIsCurrent(dir), false);
    recordPrimeWorkflowBuild(dir); assert.equal(primeWorkflowBuildIsCurrent(dir), true);
    writeFileSync(file, "patched runtime"); assert.equal(primeWorkflowBuildIsCurrent(dir), false);
    recordPrimeWorkflowBuild(dir); assert.equal(primeWorkflowBuildIsCurrent(dir), true);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
