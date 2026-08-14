import assert from "node:assert/strict";
import test from "node:test";

import {
  applyDashboardPayload,
  deriveAgentNameFromAssignment,
  makeEnvelope,
  mergeCursorWithoutRegression,
  normalizeConnectionEvent,
  normalizeRlmChildUpdate,
  normalizeSnapshot,
  opaqueId,
} from "./prime-daemon-contract.js";
import type { SessionSummary } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js";
import type { AgentConnectionSnapshot } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import {
  compactDashboardSnapshot,
  mergeDashboardSnapshotHistory,
  PRIME_TELEMETRY_RETENTION,
} from "../app/lib/prime-telemetry.js";
import { projectDashboardSnapshot } from "../app/lib/telemetry-projection.js";
import { deriveKnowledgeFromRun } from "../app/lib/run-knowledge.js";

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

test("snapshot exposes prompts while keeping daemon identities and goal internals private", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  assert.equal(normalized.rootPublicId, opaqueId("root", "session-secret"));
  assert.equal(normalized.snapshot.agents.length, 2);
  assert.equal(normalized.snapshot.messages[0].contentKind, "prompt");
  assert.equal(normalized.snapshot.messages[0].text, "SECRET PROMPT");
  assert.equal(normalized.snapshot.messages[0].sensitivity, "standard");
  assert.equal(normalized.snapshot.agents[1]?.label, "Subagent 1");
  const serialized = JSON.stringify(normalized);
  for (const secret of ["C:/secret", "session-secret", "active-root", "active-child-secret", "child-secret-id", "SECRET CHILD PROMPT", "SECRET GOAL"]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
});

test("subagents receive concise assignment-derived roles without exposing full prompts", () => {
  assert.equal(
    deriveAgentNameFromAssignment(
      "You are the exact depth-2 child named evidence-rule-discovery in the verification phase. PRIVATE TASK BODY",
    ),
    "Evidence-Rule-Discovery",
  );
  assert.equal(
    deriveAgentNameFromAssignment(
      "You are Branch A / Agent 2, Evidence Intake Coordinator (Depth 1). "
      + "Immediately spawn two children and inspect PRIVATE TASK DETAILS.",
    ),
    "Evidence Intake Coordinator",
  );
  assert.equal(
    deriveAgentNameFromAssignment(
      "You are Agent 13, a terminal adversarial prior-art analyst. "
      + "Search the confidential candidate list and return exact evidence.",
    ),
    "Adversarial Prior-Art Analyst",
  );
  assert.equal(
    deriveAgentNameFromAssignment(
      "Agent 11: Verification Analyst for the independent review phase.",
    ),
    "Verification Analyst for the Independent Review Phase",
  );
  assert.equal(deriveAgentNameFromAssignment("SECRET CHILD PROMPT"), undefined);

  const { summary, snapshot } = fixture();
  snapshot.children![0].label = "Agent 5: Regression Reproduction Specialist. PRIVATE TASK BODY";
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const serialized = JSON.stringify(normalized);
  assert.equal(normalized.snapshot.agents[1]?.label, "Regression Reproduction Specialist");
  assert.equal(serialized.includes("PRIVATE TASK BODY"), false);
});

test("explicit session names remain canonical when assignment heuristics disagree", () => {
  const { summary, snapshot } = fixture();
  snapshot.children![0].sessionName = "integration-harness-lead";
  snapshot.children![0].label = "Search pathway-oriented evidence for a prior task.";

  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const child = normalized.snapshot.agents[1];
  assert.equal(child?.label, "Integration-Harness-Lead");
  assert.equal(child?.role, "Integration-Harness-Lead");
  assert.equal(child?.identitySource, "session_name");
});

test("tool events expose labeled input/output while preserving opaque call identity", () => {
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
  assert.equal(serialized.includes("SECRET OUTPUT"), true);
  assert.equal(serialized.includes("call-secret"), false);
  assert.equal(payloads.length, 3);
  assert.equal(payloads[0]?.type, "message.upsert");
  assert.equal(payloads[0]?.type === "message.upsert" ? payloads[0].message.contentKind : undefined, "tool_result");
});

test("completed tool spans retain their original start time", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const startPayloads = normalizeConnectionEvent(
    normalized.rootPublicId,
    normalized.snapshot.rootAgentId,
    {
      type: "session_event",
      event: { type: "tool_execution_start", toolCallId: "call-1", toolName: "bash" },
    } as never,
    "2026-08-09T20:01:00.000Z",
  );
  const endPayloads = normalizeConnectionEvent(
    normalized.rootPublicId,
    normalized.snapshot.rootAgentId,
    {
      type: "session_event",
      event: { type: "tool_execution_end", toolCallId: "call-1", toolName: "bash", isError: false },
    } as never,
    "2026-08-09T20:02:00.000Z",
  );
  const completed = [...startPayloads, ...endPayloads].reduce(applyDashboardPayload, normalized.snapshot);
  const tool = completed.tools.find((item) => item.name === "bash");
  assert.equal(tool?.startedAt, "2026-08-09T20:01:00.000Z");
  assert.equal(tool?.endedAt, "2026-08-09T20:02:00.000Z");
  assert.equal(tool?.phase, "succeeded");
});

test("compaction_end immediately returns the workflow to progress", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const payloads = normalizeConnectionEvent(
    normalized.rootPublicId,
    normalized.snapshot.rootAgentId,
    {
      type: "session_event",
      event: {
        type: "compaction_end",
        reason: "threshold",
        result: undefined,
        aborted: false,
        willRetry: false,
      },
    } as never,
    "2026-08-09T20:03:00.000Z",
  );
  assert.equal(payloads[0]?.type, "status.upsert");
  assert.equal(payloads[0]?.type === "status.upsert" ? payloads[0].status.mode : undefined, "thinking");
});

test("the transcript labels prompts and tool arguments but protects raw reasoning", () => {
  const { summary, snapshot } = fixture();
  snapshot.messages.push({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "SECRET HIDDEN REASONING" },
      { type: "text", text: "Visible status: tests are running." },
      { type: "toolCall", id: "secret-call", name: "bash", arguments: { command: "SECRET COMMAND" } },
    ],
    timestamp: 1_700_000_000_100,
  } as never);
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const assistant = normalized.snapshot.messages.find((message) => message.role === "assistant");
  assert.equal(assistant?.text, "Visible status: tests are running.");
  const serialized = JSON.stringify(normalized.snapshot.messages);
  assert.equal(serialized.includes("SECRET HIDDEN REASONING"), false);
  assert.equal(serialized.includes("SECRET COMMAND"), true);
  assert.equal(serialized.includes("SECRET PROMPT"), true);
  assert.equal(normalized.snapshot.messages.some((message) => message.contentKind === "reasoning_protected"), true);
  assert.equal(normalized.snapshot.messages.some((message) => message.contentKind === "tool_arguments"), true);

  const payloads = normalizeConnectionEvent(
    normalized.rootPublicId,
    normalized.snapshot.rootAgentId,
    {
      type: "session_event",
      event: {
        type: "message_update",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Visible streaming partial" }],
          timestamp: 1_700_000_000_200,
        },
        assistantMessageEvent: { type: "text_delta", delta: "partial" },
      },
    } as never,
    "2026-08-09T20:01:00.000Z",
  );
  assert.equal(payloads[0]?.type, "message.upsert");
  assert.equal(payloads[0]?.type === "message.upsert" ? payloads[0].message.text : undefined, "Visible streaming partial");
  assert.equal(payloads[0]?.type === "message.upsert" ? payloads[0].message.phase : undefined, "partial");
});

test("Knowledge uses only structured Prime harness records, never transcript prose", () => {
  const { summary, snapshot } = fixture();
  snapshot.messages.push({
    role: "assistant",
    content: [{ type: "text", text: "**Skills**\nmade-up: This prose must not become knowledge." }],
    timestamp: 1_700_000_000_300,
  } as never);
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const state = {
    snapshot: normalized.snapshot,
    rootSessionId: normalized.rootPublicId,
  } as never;
  assert.deepEqual(deriveKnowledgeFromRun(state), []);

  normalized.snapshot.knowledge = [{
    id: "harness:global:skill:real",
    type: "Skill",
    title: "Native skill",
    sourceAgent: "Prime harness",
    sourceRun: normalized.rootPublicId,
    trigger: "refine_complete",
    outcome: "Persisted",
    content: "Structured record",
    tags: ["prime-harness"],
    version: "v1",
    updatedAt: "2026-08-09T20:01:00.000Z",
  }];
  assert.equal(deriveKnowledgeFromRun(state)[0]?.title, "Native skill");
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

test("status transitions remain queryable as closed historical spans", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z");
  const rootAgentId = normalized.snapshot.rootAgentId;
  const testing = {
    ...normalized.snapshot.statuses[0],
    mode: "testing" as const,
    since: "2026-08-09T20:01:00.000Z",
  };
  const waiting = {
    ...testing,
    mode: "waiting_on_model" as const,
    since: "2026-08-09T20:02:00.000Z",
  };
  const afterTesting = applyDashboardPayload(normalized.snapshot, { type: "status.upsert", status: testing });
  const afterWaiting = applyDashboardPayload(afterTesting, { type: "status.upsert", status: waiting });

  assert.deepEqual(
    afterWaiting.statusHistory?.filter((status) => status.agentId === rootAgentId).map((status) => status.mode),
    ["executing", "testing", "waiting_on_model"],
  );
  const spans = projectDashboardSnapshot(afterWaiting).timelineSpans.filter(
    (span) => span.agentId === rootAgentId && span.kind === "status",
  );
  assert.equal(spans.length, 3);
  assert.equal(spans[0].end.iso, "2026-08-09T20:01:00.000Z");
  assert.equal(spans[1].end.iso, "2026-08-09T20:02:00.000Z");
  assert.equal(spans[2].end.knowledge, "open");
});

test("same-state replacement snapshots retain the original start and history", () => {
  const { summary, snapshot } = fixture();
  const first = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z").snapshot;
  const replacement = normalizeSnapshot(summary, snapshot, "2026-08-09T20:05:00.000Z").snapshot;
  const merged = mergeDashboardSnapshotHistory(first, replacement);

  assert.equal(merged.statuses[0].since, "2026-08-09T20:00:00.000Z");
  assert.equal(
    merged.statusHistory?.filter((status) => status.agentId === merged.rootAgentId).length,
    1,
  );
});

test("authoritative idle run state suppresses stale active-tool telemetry", () => {
  const { summary, snapshot } = fixture();
  summary.activity = "idle";
  summary.isSessionActive = false;

  // Deliberately leave every lower-level working flag contradictory. This is
  // the real completed-run failure mode: the roster is idle while the attach
  // snapshot still reports streaming and an active ipython call.
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:05:00.000Z").snapshot;
  const rootStatus = normalized.statuses.find((status) => status.agentId === normalized.rootAgentId);

  assert.equal(rootStatus?.mode, "idle");
  assert.equal(rootStatus?.toolName, undefined);
  assert.deepEqual(normalized.tools, []);
  assert.equal(rootStatus?.evidence.signals.includes("runActivity=idle"), true);
  assert.equal(rootStatus?.evidence.signals.includes("staleActiveToolsSuppressed=true"), true);
});

test("idle replacement removes an untrustworthy open tool without deleting completed history", () => {
  const { summary, snapshot } = fixture();
  const working = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z").snapshot;
  working.tools.push({
    id: "completed-tool",
    agentId: working.rootAgentId,
    name: "bash",
    phase: "succeeded",
    startedAt: "2026-08-09T19:58:00.000Z",
    endedAt: "2026-08-09T19:59:00.000Z",
    semanticKind: "shell",
    evidence: { source: "daemon", confidence: "exact", signals: ["fixture"] },
  });
  summary.activity = "idle";
  summary.isSessionActive = false;
  const idle = normalizeSnapshot(summary, snapshot, "2026-08-09T20:05:00.000Z").snapshot;
  const merged = mergeDashboardSnapshotHistory(working, idle);

  assert.equal(merged.statuses.find((status) => status.agentId === merged.rootAgentId)?.mode, "idle");
  assert.equal(merged.tools.some((tool) => tool.name === "ipython"), false);
  assert.equal(merged.tools.find((tool) => tool.id === "completed-tool")?.phase, "succeeded");
  assert.deepEqual(
    merged.statusHistory?.filter((status) => status.agentId === merged.rootAgentId).map((status) => status.mode),
    ["executing", "idle"],
  );
});

test("daemon reconnect keeps observed child history while accepting the authoritative idle root", () => {
  const { summary, snapshot } = fixture();
  const beforeDisconnect = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z").snapshot;
  const childId = beforeDisconnect.agents.find((agent) => agent.id !== beforeDisconnect.rootAgentId)?.id;
  assert.ok(childId);

  summary.activity = "idle";
  summary.isSessionActive = false;
  snapshot.children = [];
  snapshot.state.isStreaming = false;
  snapshot.state.activeToolNames = [];
  const afterReconnect = normalizeSnapshot(summary, snapshot, "2026-08-09T20:05:00.000Z").snapshot;
  const merged = mergeDashboardSnapshotHistory(beforeDisconnect, afterReconnect);

  assert.equal(merged.statuses.find((status) => status.agentId === merged.rootAgentId)?.mode, "idle");
  assert.equal(merged.agents.some((agent) => agent.id === childId), true);
  assert.equal(merged.agents.length, 2);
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
    {
      ...child,
      label: "You are Agent 4, terminal Verification Specialist. PRIVATE ASSIGNMENT BODY",
      status: "done",
      activity: undefined,
    },
    "2026-08-09T20:02:00.000Z",
  );
  assert.deepEqual(payloads.map((payload) => payload.type), ["agent.upsert", "status.upsert", "task.upsert"]);
  assert.equal(payloads.some((payload) => payload.type === "snapshot.replace"), false);
  assert.equal(payloads[0]?.type === "agent.upsert" ? payloads[0].agent.label : undefined, "Verification Specialist");
  assert.equal(JSON.stringify(payloads).includes("PRIVATE ASSIGNMENT BODY"), false);
});

test("large transcript projections are bounded by estimated heap bytes and keep every agent's newest row", () => {
  const { summary, snapshot } = fixture();
  const normalized = normalizeSnapshot(summary, snapshot, "2026-08-09T20:00:00.000Z").snapshot;
  const agents = Array.from({ length: 64 }, (_value, index) => `agent-${index}`);
  const messages = Array.from({ length: 900 }, (_value, index) => ({
    id: `large-${index}`,
    agentId: agents[index % agents.length],
    role: "tool" as const,
    at: new Date(1_700_000_000_000 + index).toISOString(),
    phase: "final" as const,
    text: "x".repeat(48_000),
    rawKind: "tool-result",
    contentKind: "tool_result" as const,
    sensitivity: "sensitive" as const,
  }));
  const compacted = compactDashboardSnapshot({ ...normalized, messages });
  assert.ok(compacted.messages.length < messages.length);
  assert.ok(compacted.messages.length <= PRIME_TELEMETRY_RETENTION.messages);
  for (const agentId of agents) {
    const expected = messages.findLast((message) => message.agentId === agentId)?.id;
    const actual = compacted.messages.findLast((message) => message.agentId === agentId)?.id;
    assert.equal(actual, expected);
  }
});
