import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  assertNoForbiddenLabelColumns,
  freezeArtifacts,
  validateArtifactBoundary,
} from "./artifact-integrity.js";
import {
  RECURSOPUS_RUN_SPEC_SCHEMA,
  createRunState,
  evaluateCleanupBarrier,
  evaluateCompactionWatchdog,
  mergeAgentRegistries,
  nextRosterPollDelay,
  resolveRootStart,
  transitionResultDelivery,
  validateRunSpecification,
  validateTopologyManifest,
  type ChildBarrierObservation,
} from "./run-controller-contract.js";
import {
  preflightJournalDirectory,
  readRunState,
  writeRunState,
} from "./run-state-store.js";

function topology() {
  return validateTopologyManifest({
    roles: [
      { id: "root", runtimeName: "Root", parentRoleId: null, depth: 0, expectedChildCount: 2, assignmentTemplate: "Coordinate", requiredHarnessDigests: [] },
      { id: "left", runtimeName: "Left analyst", parentRoleId: "root", depth: 1, expectedChildCount: 0, assignmentTemplate: "Analyze left", requiredHarnessDigests: ["skill:left"] },
      { id: "right", runtimeName: "Right analyst", parentRoleId: "root", depth: 1, expectedChildCount: 0, assignmentTemplate: "Analyze right", requiredHarnessDigests: ["skill:right"] },
    ],
  });
}

function specification() {
  return validateRunSpecification({
    schema: RECURSOPUS_RUN_SPEC_SCHEMA,
    name: "Generic fixture",
    promptFile: "prompt.md",
    cwd: ".",
    prime: {
      provider: "openai-codex",
      model: "gpt-5.6-luna",
      reasoning: "max",
      serviceTier: "default",
      maxDepth: 3,
      rootMode: "resume",
    },
    topology: topology(),
    phases: [{ id: "observe", topologyRoleIds: ["root", "left", "right"], requiredArtifacts: [] }],
  });
}

test("P0 root resolution is explicit and idempotent", () => {
  const existing = [{ sessionId: "session-1", activeSessionId: "active-1", runtimeName: "Generic fixture", lifecycle: "live", activity: "idle" }];
  assert.equal(resolveRootStart(existing, "Generic fixture", "resume").action, "resume");
  assert.equal(resolveRootStart(existing, "Generic fixture", "replace").action, "replace");
  const fresh = resolveRootStart(existing, "Generic fixture", "new", Date.parse("2026-08-13T10:20:30.000Z"));
  assert.equal(fresh.action, "create");
  assert.match(fresh.runtimeName, /^Generic-fixture-20260813102030$/);
});

test("P0 run state writes atomically and survives restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recursopus-state-"));
  await preflightJournalDirectory(directory);
  const state = createRunState(specification(), {
    runId: "fixture-run",
    runtimeName: "Generic fixture",
    socketPath: "fixture-socket",
    bridgePort: 4319,
    now: "2026-08-13T10:00:00.000Z",
  });
  const path = join(directory, "run-state.json");
  await writeRunState(path, state);
  assert.deepEqual(await readRunState(path), state);
  assert.equal((await readFile(path, "utf8")).endsWith("\n"), true);
});

test("P1 report acknowledgement and cleanup barrier are deterministic", () => {
  let result = transitionResultDelivery("running", "submit");
  result = transitionResultDelivery(result, "acknowledge");
  const observations: ChildBarrierObservation[] = [
    { id: "a", logicalRoleId: "left", runtimeName: "Left analyst", parentRoleId: "root", depth: 1, status: "done", leaseAttached: false, resultState: result },
    { id: "b", logicalRoleId: "right", runtimeName: "Right analyst", parentRoleId: "root", depth: 1, status: "done", leaseAttached: false, resultState: result },
  ];
  assert.equal(evaluateCleanupBarrier(observations, topology()).ready, true);
  observations[1] = { ...observations[1], leaseAttached: true };
  assert.deepEqual(evaluateCleanupBarrier(observations, topology()).reasons, ["Right analyst: attachment lease is still held"]);
});

test("P1 compaction recovery is bounded and roster polling backs off", () => {
  const observation = { compacting: true, startedAt: 0, lastProgressAt: 10, phaseBlocked: true, recoveryAttempts: 0 };
  assert.equal(evaluateCompactionWatchdog(observation, 20_000, 1_000, 1).action, "checkpoint_abort_resume");
  assert.equal(evaluateCompactionWatchdog({ ...observation, recoveryAttempts: 1 }, 20_000, 1_000, 1).action, "escalate");
  assert.deepEqual([0, 1, 2, 9].map((failures) => nextRosterPollDelay(failures, 100, 2_000)), [100, 200, 400, 2_000]);
});

test("P1 current and historical registries remain separate", () => {
  const previous = [{ id: "root", lifecycle: "current" as const, firstObservedAt: "2026-01-01T00:00:00.000Z", lastObservedAt: "2026-01-01T00:00:01.000Z" }, { id: "child", lifecycle: "current" as const, firstObservedAt: "2026-01-01T00:00:00.500Z", lastObservedAt: "2026-01-01T00:00:01.000Z" }];
  const merged = mergeAgentRegistries(previous, [{ id: "root", firstObservedAt: previous[0].firstObservedAt, lastObservedAt: "2026-01-01T00:00:02.000Z" }]);
  assert.deepEqual(merged.current.map((entry) => entry.id), ["root"]);
  assert.equal(merged.historical.find((entry) => entry.id === "child")?.lifecycle, "historical");
});

test("P2 artifact boundary blocks leakage and freezes immutable inputs", async () => {
  const visible = await mkdtemp(join(tmpdir(), "recursopus-visible-"));
  const truth = await mkdtemp(join(tmpdir(), "recursopus-truth-"));
  validateArtifactBoundary({ visibleRoot: visible, heldOutRoot: truth, immutableBeforeHeldOut: ["rubric.md"] });
  assert.throws(() => validateArtifactBoundary({ visibleRoot: visible, heldOutRoot: join(visible, "truth") }), /outside/);
  await writeFile(join(visible, "rubric.md"), "frozen\n");
  const [digest] = await freezeArtifacts(visible, ["rubric.md"]);
  assert.equal(digest.sha256.length, 64);
  const heldOut = join(truth, "input.csv");
  await writeFile(heldOut, "sample,label\nA,1\n");
  await assert.rejects(() => assertNoForbiddenLabelColumns(heldOut, ["label"]), /forbidden/);
});
