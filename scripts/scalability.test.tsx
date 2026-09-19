import assert from "node:assert/strict";
import test from "node:test";
import { performance } from "node:perf_hooks";
import {
  mergeDashboardSnapshotHistory,
  PRIME_TELEMETRY_RETENTION,
  type DashboardSnapshot,
} from "../app/lib/prime-telemetry";
import {
  calculateTimelineVirtualWindow,
  TIMELINE_ROW_HEIGHT,
  isDenseTopology,
} from "../app/lib/scalability";
import { projectDashboardSnapshot } from "../app/lib/telemetry-projection";
import { deriveAgentPoolHealth } from "../app/lib/agent-pool-health";

const AGENT_COUNT = 10_000;
const MAX_DEPTH = 600;
const startedAt = Date.parse("2026-08-12T08:00:00.000Z");

function agentDepth(index: number) {
  return index === 0 ? 0 : ((index - 1) % MAX_DEPTH) + 1;
}

function parentId(index: number) {
  const depth = agentDepth(index);
  if (depth === 0) return undefined;
  return depth === 1 ? "agent-0" : `agent-${index - 1}`;
}

function createSnapshot(revision = 0): DashboardSnapshot {
  const agents = Array.from({ length: AGENT_COUNT }, (_, index) => ({
    id: `agent-${index}`,
    parentAgentId: parentId(index),
    depth: agentDepth(index),
    kind: index === 0 ? ("root" as const) : ("subagent" as const),
    label: index === 0 ? "Recursive root" : `Research worker ${index}`,
    lifecycle: "live" as const,
  }));
  const statuses = agents.map((agent, index) => ({
    agentId: agent.id,
    mode: revision % 2 === 0
      ? index % 11 === 0 ? ("testing" as const) : ("coding" as const)
      : index % 11 === 0 ? ("coding" as const) : ("testing" as const),
    since: new Date(startedAt + revision * 60_000 + index).toISOString(),
    evidence: {
      source: "daemon" as const,
      confidence: "exact" as const,
      signals: ["stress-fixture"],
    },
  }));
  return {
    rootAgentId: "agent-0",
    agents,
    statuses,
    statusHistory: statuses,
    messages: agents.map((agent, index) => ({
      id: `message-${index}`,
      agentId: agent.id,
      role: "assistant" as const,
      at: new Date(startedAt + index).toISOString(),
      phase: "final" as const,
      text: `Observable result ${index}`,
      rawKind: "assistant.final",
    })),
    tools: [],
    tasks: [],
    usage: [],
  };
}

test("projects and merges a 10,000-agent, 600-layer run without quadratic collapse", () => {
  const first = createSnapshot(0);
  const second = createSnapshot(1);
  const started = performance.now();
  const merged = mergeDashboardSnapshotHistory(first, second);
  const projection = projectDashboardSnapshot(merged, {
    source: "daemon",
    rootSessionId: "stress-root",
    observedAt: "2026-08-12T09:00:00.000Z",
  });
  const poolHealth = deriveAgentPoolHealth(merged, "2026-08-12T09:00:00.000Z");
  const elapsed = performance.now() - started;

  assert.equal(merged.agents.length, AGENT_COUNT);
  assert.equal(merged.messages.length, AGENT_COUNT);
  // A wide live swarm keeps at least its newest observation per agent, even
  // when that population exceeds the ordinary recent-history budget.
  const retained = Math.max(AGENT_COUNT, Math.min(AGENT_COUNT * 2, PRIME_TELEMETRY_RETENTION.statusObservations));
  assert.equal(merged.statusHistory?.length, retained);
  assert.deepEqual(new Set(merged.statusHistory?.map(s=>s.agentId)), new Set(second.statuses.map(s=>s.agentId)));
  assert.deepEqual(merged.statuses,second.statuses);
  assert.equal(projection.agentNodes.length, AGENT_COUNT);
  assert.equal(Math.max(...projection.agentNodes.map((agent) => agent.depth)), MAX_DEPTH);
  assert.equal(projection.timelineSpans.length, retained);
  assert.equal(poolHealth.registry.length, AGENT_COUNT);
  assert.equal(poolHealth.counts.missingLeases, AGENT_COUNT);
  assert.ok(elapsed < 10_000, `stress projection took ${elapsed.toFixed(0)}ms`);
});

test("selects bounded rendering windows for dense topology and timeline views", () => {
  assert.equal(isDenseTopology(AGENT_COUNT), true);
  assert.equal(isDenseTopology(80), false);

  const top = calculateTimelineVirtualWindow(AGENT_COUNT, 0, 560);
  const middle = calculateTimelineVirtualWindow(
    AGENT_COUNT,
    TIMELINE_ROW_HEIGHT * 2_500,
    560,
  );
  assert.ok(top.last - top.first <= 30);
  assert.ok(middle.last - middle.first <= 32);
  assert.equal(
    middle.topSpace +
      (middle.last - middle.first) * TIMELINE_ROW_HEIGHT +
      middle.bottomSpace,
    AGENT_COUNT * TIMELINE_ROW_HEIGHT,
  );
});
