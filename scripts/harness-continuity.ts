import { createHash } from "node:crypto";

import {
  getGlobalHarnessStateDir,
  getHarnessStatePath,
  getLocalHarnessStateDir,
  loadHarnessState,
  type HarnessEntry,
  type HarnessRefinementEvent,
} from "../upstream/prime-agent/packages/coding-agent/src/core/refinement/index.js";
import {
  captureKnowledgeVersion,
  type ExecutionControlState,
  type ExecutionKnowledgeType,
} from "./execution-control.js";

export interface HarnessAgentBinding {
  roleId: string;
  runtimeName: string;
  sessionId: string;
  sessionArtifactDir?: string;
  assignmentId: string | null;
  attemptId: string | null;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function entryType(entry: HarnessEntry): ExecutionKnowledgeType | null {
  if (entry.kind === "memory") return "Memory";
  if (entry.kind === "skill") return "Skill";
  if (entry.kind === "prompt") return "Prompt Note";
  return null;
}

function metadataSource(entry: HarnessEntry): string | null {
  const value = entry.metadata.source_agent;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function refinementSource(event: HarnessRefinementEvent): string | null {
  const line = event.changes.find((change) => /^source agent\s*:/i.test(change));
  return line?.slice(line.indexOf(":") + 1).trim() || null;
}

function findBinding(source: string | null, bindings: readonly HarnessAgentBinding[]): HarnessAgentBinding {
  if (source) {
    const normalized = source.toLocaleLowerCase("en-US");
    const exact = bindings.find((binding) => (
      binding.roleId.toLocaleLowerCase("en-US") === normalized
      || binding.runtimeName.toLocaleLowerCase("en-US") === normalized
      || binding.sessionId.toLocaleLowerCase("en-US") === normalized
    ));
    if (exact) return exact;
  }
  const root = bindings.find((binding) => binding.roleId === "root") ?? bindings.find((binding) => binding.assignmentId !== null);
  if (!root) throw new Error("Cannot attach harness knowledge without an agent binding.");
  return root;
}

function captureEntries(
  control: ExecutionControlState,
  entries: Iterable<HarnessEntry>,
  scope: "local" | "global",
  nativePath: string,
  bindingFor: (entry: HarnessEntry) => HarnessAgentBinding,
): number {
  let captured = 0;
  for (const entry of entries) {
    const type = entryType(entry);
    if (!type) continue;
    const binding = bindingFor(entry);
    const before = control.knowledge.length;
    captureKnowledgeVersion(control, {
      id: entry.id,
      type,
      title: entry.title,
      content: entry.content,
      contentDigest: digest({
        kind: entry.kind,
        content: entry.content,
        reference: entry.reference,
        arguments: entry.arguments,
      }),
      version: `v${entry.version}`,
      scope,
      nativePath,
      sourceRoleId: binding.roleId,
      sourceSessionId: binding.sessionId,
      sourceAssignmentId: binding.assignmentId,
      sourceAttemptId: binding.attemptId,
      learnedAt: entry.updated_at,
    });
    if (control.knowledge.length > before) captured += 1;
  }
  return captured;
}

function captureRefinements(
  control: ExecutionControlState,
  refinements: Iterable<HarnessRefinementEvent>,
  scope: "local" | "global",
  nativePath: string,
  bindingFor: (event: HarnessRefinementEvent) => HarnessAgentBinding,
): number {
  let captured = 0;
  for (const refinement of refinements) {
    const binding = bindingFor(refinement);
    const content = [
      `Trigger: ${refinement.trigger}`,
      `Outcome: ${refinement.outcome}`,
      ...refinement.changes,
      `Evidence: ${refinement.evidence}`,
    ].join("\n");
    const before = control.knowledge.length;
    captureKnowledgeVersion(control, {
      id: refinement.id,
      type: "Refinement",
      title: refinement.id.replaceAll(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
      content,
      contentDigest: digest(refinement),
      version: `event-${refinement.created_at}`,
      scope,
      nativePath,
      sourceRoleId: binding.roleId,
      sourceSessionId: binding.sessionId,
      sourceAssignmentId: binding.assignmentId,
      sourceAttemptId: binding.attemptId,
      learnedAt: refinement.created_at,
    });
    if (control.knowledge.length > before) captured += 1;
  }
  return captured;
}

function allEntries(state: ReturnType<typeof loadHarnessState>): HarnessEntry[] {
  return Object.values(state.entries).flatMap((entries) => Object.values(entries));
}

/**
 * Capture only Prime's native structured continual-harness state. Local entries
 * are owned by the exact agent session directory; global entries retain their
 * declared source-agent metadata and otherwise fall back to the root owner.
 */
export function capturePrimeHarnessKnowledge(
  control: ExecutionControlState,
  bindings: readonly HarnessAgentBinding[],
  runStartedAt?: string,
): number {
  if (bindings.length === 0) return 0;
  let captured = 0;
  for (const binding of bindings) {
    const localDirectory = getLocalHarnessStateDir(binding.sessionArtifactDir);
    if (!localDirectory) continue;
    const state = loadHarnessState(localDirectory, "local");
    const nativePath = getHarnessStatePath(localDirectory);
    captured += captureEntries(control, allEntries(state), "local", nativePath, () => binding);
    captured += captureRefinements(control, state.refinements, "local", nativePath, () => binding);
  }

  const globalDirectory = getGlobalHarnessStateDir();
  const global = loadHarnessState(globalDirectory, "global");
  const globalPath = getHarnessStatePath(globalDirectory);
  const earliest = runStartedAt ? Date.parse(runStartedAt) - 1_000 : Number.NEGATIVE_INFINITY;
  const runEntries = allEntries(global).filter((entry) => Date.parse(entry.created_at) >= earliest);
  const runRefinements = global.refinements.filter((event) => Date.parse(event.created_at) >= earliest);
  captured += captureEntries(
    control,
    runEntries,
    "global",
    globalPath,
    (entry) => findBinding(metadataSource(entry), bindings),
  );
  captured += captureRefinements(
    control,
    runRefinements,
    "global",
    globalPath,
    (event) => findBinding(refinementSource(event), bindings),
  );
  return captured;
}
