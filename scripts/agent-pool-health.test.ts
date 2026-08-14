import assert from "node:assert/strict";
import test from "node:test";

import { deriveAgentPoolHealth } from "../app/lib/agent-pool-health.js";
import {
  mergeDashboardAgent,
  type DashboardAgent,
  type DashboardSnapshot,
  type DashboardStatus,
} from "../app/lib/prime-telemetry.js";

const observedAt = "2026-08-12T12:00:00.000Z";

function status(agentId: string, mode: DashboardStatus["mode"], since = observedAt): DashboardStatus {
  return {
    agentId,
    mode,
    since,
    evidence: { source: "daemon", confidence: "exact", signals: [mode] },
  };
}

function healthySnapshot(): DashboardSnapshot {
  return {
    rootAgentId: "root",
    agents: [
      {
        id: "root",
        activeSessionId: "lease-root",
        depth: 0,
        kind: "root",
        label: "Research coordinator",
        role: "Root coordinator",
        task: "Coordinate the run",
        registeredAt: "2026-08-12T11:00:00.000Z",
        lastSeenAt: observedAt,
        identitySource: "session_name",
        lifecycle: "live",
      },
      {
        id: "child",
        activeSessionId: "lease-child",
        parentAgentId: "root",
        depth: 1,
        kind: "subagent",
        label: "Evidence auditor",
        role: "Evidence auditor",
        task: "Audit the primary sources",
        registeredAt: "2026-08-12T11:01:00.000Z",
        lastSeenAt: observedAt,
        identitySource: "assignment",
        lifecycle: "live",
        childStatus: "running",
      },
    ],
    statuses: [status("root", "writing"), status("child", "executing")],
    messages: [],
    tools: [],
    tasks: [{
      id: "task-child",
      agentId: "root",
      kind: "rlm_task",
      state: "running",
      label: "Audit the primary sources",
      childAgentId: "child",
    }],
    usage: [],
  };
}

test("healthy pool reconciles planned and actual topology", () => {
  const health = deriveAgentPoolHealth(healthySnapshot(), observedAt);
  assert.equal(health.level, "healthy");
  assert.equal(health.issues.length, 0);
  assert.equal(health.counts.plannedRelationships, 1);
  assert.equal(health.counts.actualRelationships, 1);
  assert.equal(health.registry[1]?.role, "Evidence auditor");
  assert.equal(health.registry[1]?.leaseState, "attached");
});

test("verified controller lifecycle replaces creation-only runtime task state", () => {
  const snapshot = healthySnapshot();
  snapshot.tasks.push({
    id: "verified-task-child",
    agentId: "root",
    kind: "controller_assignment",
    state: "result_verified",
    label: "Evidence auditor: audit sources",
    childAgentId: "child",
    assignmentId: "assignment:child",
    attemptId: "attempt:child:1",
    attemptCount: 1,
    resultVerified: true,
  });
  const health = deriveAgentPoolHealth(snapshot, observedAt);
  assert.equal(health.registry.find((entry) => entry.agentId === "child")?.workLifecycle, "result_verified");
  assert.equal(health.counts.work.resultVerified, 1);
});

test("orphan, missing lease, stalled worker, and planned topology gaps are explicit", () => {
  const snapshot = healthySnapshot();
  snapshot.agents[1] = {
    ...snapshot.agents[1]!,
    activeSessionId: undefined,
    parentAgentId: "missing-parent",
    depth: 7,
  };
  snapshot.statuses[1] = status("child", "executing", "2026-08-12T11:30:00.000Z");
  const health = deriveAgentPoolHealth(snapshot, observedAt);
  assert.equal(health.level, "critical");
  assert.equal(health.counts.orphaned, 1);
  assert.equal(health.counts.missingLeases, 1);
  assert.equal(health.counts.stalled, 1);
  assert.ok(health.issues.some((issue) => issue.kind === "topology_mismatch"));
});

test("compaction is healthy inside its window and escalates only when it stops advancing", () => {
  const snapshot = healthySnapshot();
  snapshot.statuses[0] = status("root", "compacting", "2026-08-12T11:50:00.000Z");
  const active = deriveAgentPoolHealth(snapshot, observedAt);
  assert.equal(active.counts.compacting, 1);
  assert.equal(active.counts.stalledCompactions, 0);

  snapshot.statuses[0] = status("root", "compacting", "2026-08-12T11:40:00.000Z");
  const stalled = deriveAgentPoolHealth(snapshot, observedAt);
  assert.equal(stalled.counts.stalledCompactions, 1);
  assert.equal(stalled.level, "critical");
});

test("terminal registry conflicts are reported as cleanup failures", () => {
  const snapshot = healthySnapshot();
  snapshot.agents[1] = { ...snapshot.agents[1]!, lifecycle: "archived", childStatus: "running" };
  snapshot.tasks[0] = { ...snapshot.tasks[0]!, state: "done" } as DashboardSnapshot["tasks"][number];
  const health = deriveAgentPoolHealth(snapshot, observedAt);
  assert.equal(health.counts.cleanupFailures, 1);
});

test("Prime worker failures and cleanup diagnostics are surfaced directly", () => {
  const snapshot = healthySnapshot();
  snapshot.agents[0] = {
    ...snapshot.agents[0]!,
    workerState: "failed",
    diagnostics: [{ severity: "error", message: "Subagent resource cleanup failed after release" }],
  };
  const health = deriveAgentPoolHealth(snapshot, observedAt);
  assert.ok(health.issues.some((issue) => issue.kind === "stalled_worker" && issue.title === "Worker process failed"));
  assert.ok(health.issues.some((issue) => issue.kind === "cleanup_failure" && issue.detail.includes("cleanup failed")));
});

test("reconnect merge preserves meaningful names, roles, tasks, and first registration", () => {
  const current: DashboardAgent = healthySnapshot().agents[1]!;
  const merged = mergeDashboardAgent(current, {
    ...current,
    label: "Subagent 9",
    role: undefined,
    task: undefined,
    registeredAt: "2026-08-12T11:20:00.000Z",
    lastSeenAt: "2026-08-12T12:01:00.000Z",
  });
  assert.equal(merged.label, "Evidence auditor");
  assert.equal(merged.role, "Evidence auditor");
  assert.equal(merged.task, "Audit the primary sources");
  assert.equal(merged.registeredAt, "2026-08-12T11:01:00.000Z");
  assert.equal(merged.lastSeenAt, "2026-08-12T12:01:00.000Z");
});
