import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PRIME_DASHBOARD_SCHEMA, type DashboardEnvelope, type DashboardSnapshot } from "../app/lib/prime-telemetry.js";
import { parseWorkspaceProjectFile } from "../app/lib/workspace-state.js";
import { telemetryUrlForRoot } from "../app/lib/use-prime-telemetry.js";
import {
  RECURSOPUS_RUN_SPEC_SCHEMA,
  createRunState,
  evaluateCleanupBarrier,
  evaluateCompactionWatchdog,
  isTransientDaemonWorkerError,
  mergeAgentRegistries,
  nextRosterPollDelay,
  resolveRootStart,
  transitionResultDelivery,
  validateRunSpecification,
} from "./run-controller-contract.js";
import { BridgeHistoryStore, readRunState, writeRunState } from "./run-state-store.js";

const observedAt = "2026-08-13T12:00:00.000Z";
const rootId = "root:chaos-fixture";
const snapshot: DashboardSnapshot = {
  rootAgentId: "agent:root",
  currentAgentIds: ["agent:root"],
  historySource: "live_observer",
  agents: [{
    id: "agent:root",
    depth: 0,
    kind: "root",
    label: "Coordinator",
    lifecycle: "live",
  }],
  statuses: [],
  messages: [],
  tools: [],
  tasks: [],
  usage: [],
};

test("P2 controller chaos gate recovers without duplicating work or losing replay", async () => {
  assert.equal(isTransientDaemonWorkerError(new Error("Session worker is recovering")), true);
  assert.equal(isTransientDaemonWorkerError(new Error("Session worker is not connected")), true);
  assert.equal(isTransientDaemonWorkerError(new Error("Duplicate snapshot abc did not match cached bytes")), true);
  assert.equal(
    isTransientDaemonWorkerError(new Error('Timed out after 30000ms waiting for the Prime Agent daemon response to "get_connection_state".')),
    true,
  );
  assert.equal(isTransientDaemonWorkerError(new Error("Permission denied")), false);
  const runtime = await mkdtemp(join(tmpdir(), "recursopus-chaos-"));
  const specification = validateRunSpecification({
    schema: RECURSOPUS_RUN_SPEC_SCHEMA,
    name: "Generic recovery fixture",
    promptFile: "prompt.md",
    cwd: ".",
    prime: {
      provider: "openai-codex",
      model: "gpt-5.6-luna",
      reasoning: "max",
      serviceTier: "default",
      maxDepth: 4,
      rootMode: "resume",
    },
    topology: {
      roles: [
        { id: "root", runtimeName: "Coordinator", parentRoleId: null, depth: 0, expectedChildCount: 1, assignmentTemplate: "Coordinate", requiredHarnessDigests: [] },
        { id: "worker", runtimeName: "Worker", parentRoleId: "root", depth: 1, expectedChildCount: 0, assignmentTemplate: "Execute", requiredHarnessDigests: [] },
      ],
    },
    phases: [
      { id: "prepare", topologyRoleIds: ["root", "worker"] },
      { id: "execute", topologyRoleIds: ["root", "worker"] },
      { id: "verify", topologyRoleIds: ["root", "worker"] },
    ],
    retention: {
      maxJournalBytes: 1_048_576,
      maxRunBytes: 2_097_152,
      maxTotalBytes: 4_194_304,
      minimumFreeBytes: 0,
      snapshotEveryEvents: 1,
      snapshotEveryMs: 250,
    },
  });

  const duplicate = [
    { sessionId: "one", activeSessionId: "active-one", runtimeName: specification.name, lifecycle: "live", activity: "idle" },
    { sessionId: "two", activeSessionId: "active-two", runtimeName: specification.name, lifecycle: "live", activity: "idle" },
  ];
  assert.throws(() => resolveRootStart(duplicate, specification.name, "resume"), /multiple compatible roots/);
  assert.deepEqual([0, 1, 4].map((failures) => nextRosterPollDelay(failures, 250, 4_000)), [250, 500, 4_000]);
  assert.equal(
    evaluateCompactionWatchdog(
      { compacting: true, startedAt: 0, lastProgressAt: 0, phaseBlocked: true, recoveryAttempts: 0 },
      20_000,
      1_000,
      1,
    ).action,
    "checkpoint_abort_resume",
  );

  const statePath = join(runtime, "run-state.json");
  const state = createRunState(specification, {
    runId: "chaos-run",
    runtimeName: specification.name,
    socketPath: "fixture-socket",
    bridgePort: 4319,
    now: observedAt,
  });
  state.currentPhase = 2;
  state.phases[0].status = "complete";
  state.phases[1].status = "complete";
  state.phases[2].status = "barrier";
  await writeRunState(statePath, state);
  assert.equal((await readRunState(statePath))?.currentPhase, 2);

  let delivery = transitionResultDelivery("running", "submit");
  assert.equal(evaluateCleanupBarrier([{
    id: "worker",
    logicalRoleId: "worker",
    runtimeName: "Worker",
    parentRoleId: "root",
    depth: 1,
    status: "done",
    leaseAttached: false,
    resultState: delivery,
    closing: true,
  }], specification.topology).ready, false);
  delivery = transitionResultDelivery(delivery, "acknowledge");
  delivery = transitionResultDelivery(delivery, "allow_cleanup");
  assert.equal(evaluateCleanupBarrier([{
    id: "worker",
    logicalRoleId: "worker",
    runtimeName: "Worker",
    parentRoleId: "root",
    depth: 1,
    status: "done",
    leaseAttached: false,
    resultState: delivery,
  }], specification.topology).ready, true);

  const registries = mergeAgentRegistries([
    { id: "agent:root", lifecycle: "current", firstObservedAt: observedAt, lastObservedAt: observedAt },
    { id: "agent:worker", lifecycle: "current", firstObservedAt: observedAt, lastObservedAt: observedAt },
  ], [{ id: "agent:root", firstObservedAt: observedAt, lastObservedAt: observedAt }]);
  assert.deepEqual(registries.current.map((record) => record.id), ["agent:root"]);
  assert.equal(registries.historical.length, 2);

  const store = new BridgeHistoryStore(join(runtime, "history"), specification.retention);
  await store.start();
  const envelope: DashboardEnvelope = {
    schema: PRIME_DASHBOARD_SCHEMA,
    eventId: "event:1",
    observedAt,
    rootSessionId: rootId,
    source: "daemon",
    payload: { type: "snapshot.replace", snapshot, reason: "attach" },
  };
  store.persist(rootId, envelope, snapshot);
  await store.close();
  assert.equal((await store.loadProjection(rootId))?.rootAgentId, "agent:root");
  const projectPath = await store.finalize(rootId, snapshot);
  assert.equal(parseWorkspaceProjectFile(await readFile(projectPath, "utf8")).payload.run.source.rootSessionId, rootId);

  const corrected = telemetryUrlForRoot("http://127.0.0.1:4319/events?token=fixture-token", rootId);
  assert.equal(new URL(corrected).searchParams.get("root"), rootId);
});
