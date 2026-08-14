import { existsSync } from "node:fs";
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
