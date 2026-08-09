import assert from "node:assert/strict";
import test from "node:test";

import {
  applyDashboardPayload,
  makeEnvelope,
  mergeCursorWithoutRegression,
  normalizeConnectionEvent,
  normalizeRlmChildUpdate,
  normalizeSnapshot,
  opaqueId,
} from "./prime-daemon-contract.js";
import type { SessionSummary } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js";
import type { AgentConnectionSnapshot } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";

function fixture(): { summary: SessionSummary; snapshot: AgentConnectionSnapshot } {
  const summary = {
    id: "active-root",
    activeSessionId: "active-root",
    sessionId: "session-secret",
    sessionFile: "C:/secret/session.jsonl",
    cwd: "C:/secret/project",
    lifecycle: "live",
    activity: "working",
    isSessionActive: true,
    runtimeKind: "top-level",
    rlmDepth: 0,
    isStreaming: true,
    isCompacting: false,
    attachedClients: 0,
    messageCount: 1,
    sessionActions: { queuedCount: 0, steering: [], followUps: [] },
    firstMessage: "SECRET PROMPT",
  } as unknown as SessionSummary;
  const snapshot = {
    state: {
      activeSessionId: "active-root",
      cwd: "C:/secret/project",
      thinkingLevel: "max",
      serviceTier: "priority",
      availableThinkingLevels: [],
      isStreaming: true,
      isCompacting: false,
      isBashRunning: false,
      retryAttempt: 0,
      steeringMode: "all",
      followUpMode: "all",
      sessionFile: "C:/secret/session.jsonl",
      sessionId: "session-secret",
      leafId: null,
      autoCompactionEnabled: true,
      messageCount: 1,
      sessionActions: { queuedCount: 0, steering: [], followUps: [] },
      compactionCount: 0,
      goal: { status: "active", objective: "SECRET GOAL" },
      scopedModels: [],
      activeToolNames: ["ipython"],
    },
    messages: [{ role: "user", content: "SECRET PROMPT", timestamp: 1_700_000_000_000 }],
    children: [{
      id: "child-secret-id",
      activeSessionId: "active-child-secret",
      label: "SECRET CHILD PROMPT",
      status: "running",
      sessionDir: "C:/secret/child",
      activity: { kind: "executing", toolName: "ipython" },
    }],
    lastEventCursor: { generation: "prime-gen", sequence: 12 },
  } as unknown as AgentConnectionSnapshot;
  return { summary, snapshot };
}

test("snapshot is atomic, validly identified, and strictly redacted", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  assert.equal(normalized.rootPublicId, opaqueId("root", "session-secret"));
  assert.equal(normalized.snapshot.agents.length, 2);
  assert.equal(normalized.snapshot.messages[0].text, undefined);
  const serialized = JSON.stringify(normalized);
  for (const secret of ["SECRET", "C:/secret", "session-secret", "active-root", "active-child-secret", "child-secret-id"]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
});

test("tool events never serialize arguments or output", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const payloads = normalizeConnectionEvent(
    normalized.rootPublicId,
    normalized.snapshot.rootAgentId,
    {
      type: "session_event",
      event: {
        type: "tool_execution_end",
        toolCallId: "call-secret",
        toolName: "ipython",
        args: { code: "SECRET ARGUMENT" },
        result: { stdout: "SECRET OUTPUT" },
        isError: false,
      },
    } as never,
    "2026-08-09T20:01:00.000Z",
  );
  const serialized = JSON.stringify(payloads);
  assert.equal(serialized.includes("SECRET"), false);
  assert.equal(serialized.includes("call-secret"), false);
  assert.equal(payloads.length, 2);
});

test("adapter envelopes keep a contiguous projection", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const status = {
    ...normalized.snapshot.statuses[0],
    mode: "testing" as const,
    since: "2026-08-09T20:01:00.000Z",
  };
  const next = applyDashboardPayload(normalized.snapshot, { type: "status.upsert", status });
  assert.equal(next.statuses.find((item) => item.agentId === status.agentId)?.mode, "testing");
  const envelope = makeEnvelope(
    normalized.rootPublicId,
    { generation: "bridge-test", sequence: 1 },
    { type: "snapshot.replace", snapshot: next, reason: "attach" },
  );
  assert.equal(envelope.schema, "prime-dashboard.v1");
  assert.deepEqual(envelope.cursor, { generation: "bridge-test", sequence: 1 });
  assert.equal(envelope.source, "daemon");
});

test("an older refresh snapshot never regresses the observed Prime cursor", () => {
  assert.deepEqual(
    mergeCursorWithoutRegression(
      { generation: "prime-generation", sequence: 987 },
      { generation: "prime-generation", sequence: 12 },
    ),
    { generation: "prime-generation", sequence: 987 },
  );
});

test("a filtered public Prime sequence jump advances without inventing a gap reset", () => {
  assert.deepEqual(
    mergeCursorWithoutRegression(
      { generation: "prime-generation", sequence: 100 },
      { generation: "prime-generation", sequence: 247 },
    ),
    { generation: "prime-generation", sequence: 247 },
  );
});

test("rlm child updates are bounded upserts, not replacement snapshots", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const child = snapshot.children![0];
  const payloads = normalizeRlmChildUpdate(
    normalized.rootPublicId,
    normalized.snapshot.rootAgentId,
    normalized.snapshot,
    { ...child, status: "done", activity: undefined },
    "2026-08-09T20:02:00.000Z",
  );
  assert.deepEqual(payloads.map((payload) => payload.type), ["agent.upsert", "status.upsert"]);
  assert.equal(payloads.some((payload) => payload.type === "snapshot.replace"), false);
});
