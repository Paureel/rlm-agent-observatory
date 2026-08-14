import { createHash } from "node:crypto";
import { chmod, readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type { ArtifactBoundaryPolicy, ArtifactDigest } from "./run-controller-contract.js";

function isInside(parent: string, candidate: string): boolean {
  const path = relative(resolve(parent), resolve(candidate));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

function parseDelimitedHeader(line: string): string[] {
  const delimiter = line.includes("\t") && !line.includes(",") ? "\t" : ",";
  const values: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (character === delimiter && !quoted) {
      values.push(value.trim());
      value = "";
      continue;
    }
    value += character;
  }
  values.push(value.trim());
  return values;
}

export function validateArtifactBoundary(policy: ArtifactBoundaryPolicy): void {
  const visibleRoot = resolve(policy.visibleRoot);
  if (policy.heldOutRoot && isInside(visibleRoot, policy.heldOutRoot)) {
    throw new Error("Held-out truth must live outside the Prime-visible artifact root.");
  }
  for (const logicalPath of policy.immutableBeforeHeldOut ?? []) {
    const candidate = resolve(visibleRoot, logicalPath);
    if (!isInside(visibleRoot, candidate)) {
      throw new Error(`Immutable artifact escapes the visible root: ${logicalPath}.`);
    }
  }
  if (policy.predictions) {
    const candidate = resolve(visibleRoot, policy.predictions);
    if (!isInside(visibleRoot, candidate)) {
      throw new Error("Predictions path must stay inside the visible artifact root.");
    }
  }
}

export async function sha256Artifact(path: string, logicalPath = path): Promise<ArtifactDigest> {
  const bytes = await readFile(path);
  const details = await stat(path);
  if (!details.isFile()) throw new Error(`Artifact is not a regular file: ${logicalPath}.`);
  return {
    logicalPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: details.size,
    frozenAt: new Date().toISOString(),
  };
}

export async function assertNoForbiddenLabelColumns(
  path: string,
  forbiddenColumns: readonly string[],
): Promise<void> {
  if (forbiddenColumns.length === 0) return;
  const text = await readFile(path, "utf8");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const normalized = new Set(parseDelimitedHeader(firstLine).map((column) => column.trim().toLowerCase()));
  const found = forbiddenColumns.filter((column) => normalized.has(column.trim().toLowerCase()));
  if (found.length > 0) {
    throw new Error(`Held-out input exposes forbidden label columns: ${found.join(", ")}.`);
  }
}

export async function freezeArtifacts(
  visibleRoot: string,
  logicalPaths: readonly string[],
): Promise<ArtifactDigest[]> {
  const root = resolve(visibleRoot);
  const digests: ArtifactDigest[] = [];
  for (const logicalPath of logicalPaths) {
    const path = resolve(root, logicalPath);
    if (!isInside(root, path)) throw new Error(`Artifact escapes the visible root: ${logicalPath}.`);
    const digest = await sha256Artifact(path, logicalPath);
    await chmod(path, 0o444);
    digests.push(digest);
  }
  return digests;
}

/** Hash a declared result contract without changing file permissions. */
export async function digestArtifacts(
  visibleRoot: string,
  logicalPaths: readonly string[],
): Promise<ArtifactDigest[]> {
  const root = resolve(visibleRoot);
  const digests: ArtifactDigest[] = [];
  for (const logicalPath of logicalPaths) {
    const path = resolve(root, logicalPath);
    if (!isInside(root, path)) throw new Error(`Artifact escapes the visible root: ${logicalPath}.`);
    digests.push(await sha256Artifact(path, logicalPath));
  }
  return digests;
}

export async function prepareHeldOutEvaluation(
  policy: ArtifactBoundaryPolicy,
  heldOutInput?: string,
): Promise<ArtifactDigest[]> {
  validateArtifactBoundary(policy);
  if (heldOutInput) {
    if (!policy.heldOutRoot || !isInside(policy.heldOutRoot, heldOutInput)) {
      throw new Error("Held-out input must be contained by the configured held-out root.");
    }
    await assertNoForbiddenLabelColumns(heldOutInput, policy.forbiddenLabelColumns ?? []);
  }
  return freezeArtifacts(policy.visibleRoot, policy.immutableBeforeHeldOut ?? []);
}

export async function freezePredictions(
  policy: ArtifactBoundaryPolicy,
): Promise<ArtifactDigest> {
  validateArtifactBoundary(policy);
  if (!policy.predictions) throw new Error("Artifact policy does not define a predictions path.");
  const path = resolve(policy.visibleRoot, policy.predictions);
  const digest = await sha256Artifact(path, policy.predictions);
  await chmod(path, 0o444);
  return digest;
}
