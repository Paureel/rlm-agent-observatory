import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const PRIME_WORKSPACE_BUILD_ARTIFACTS = Object.freeze([
  "packages/tui/dist/index.js",
  "packages/ai/dist/index.js",
  "packages/agent/dist/index.js",
]);

export function missingPrimeWorkspaceBuildArtifacts(primeRoot, artifactExists = existsSync) {
  return PRIME_WORKSPACE_BUILD_ARTIFACTS.filter(
    (relativePath) => !artifactExists(resolve(primeRoot, relativePath)),
  );
}

function workflowBuildDigest(primeRoot) {
  return createHash("sha256").update(readFileSync(resolve(primeRoot, "packages/agent/src/agent-loop.ts"))).digest("hex");
}

export function primeWorkflowBuildIsCurrent(primeRoot) {
  try {
    return readFileSync(resolve(primeRoot, ".recursopus-workflow-build.sha256"), "utf8").trim() === workflowBuildDigest(primeRoot);
  } catch { return false; }
}

export function recordPrimeWorkflowBuild(primeRoot) {
  writeFileSync(resolve(primeRoot, ".recursopus-workflow-build.sha256"), workflowBuildDigest(primeRoot) + "\n");
}
