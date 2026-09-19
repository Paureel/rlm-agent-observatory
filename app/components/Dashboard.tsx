"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import styles from "./Dashboard.module.css";
import ExecutionTimeline, {
  type ExecutionActivityType,
  type ExecutionAgentStatus,
  type ExecutionTimelineAgent,
  type ExecutionTimelineEvent,
} from "./ExecutionTimeline";
import AgentTopology, { type AgentNode } from "./AgentTopology";
import AgentPoolHealthPanel from "./AgentPoolHealthPanel";
import {
  activitySeed,
  agentById,
  agents,
  goals,
  type ActivityKind,
  type AgentRunStatus,
} from "../lib/demo-data";
import { usePrimeTelemetry } from "../lib/use-prime-telemetry";
import { createPrimeTelemetryState, type DashboardMessage } from "../lib/prime-telemetry";
import { deriveKnowledgeFromRun } from "../lib/run-knowledge";
import type { RunViewState } from "../lib/workspace-state";
import {
  projectPrimeTelemetryState,
  type TelemetryActivityEvent,
  type TelemetryAgentNode,
  type TelemetryTimelineSpan,
  type TelemetryUsageObservation,
} from "../lib/telemetry-projection";
import WorkspaceStateVault from "./WorkspaceStateVault";
import { useUnifiedProject } from "./UnifiedProjectContext";
import RecursopusBrand from "./RecursopusBrand";
import { deriveAgentPoolHealth } from "../lib/agent-pool-health";
import { summarizeTimelineSpans } from "../lib/timeline-spans";

const statusLabel = {
  working: "Working",
  testing: "Testing",
  waiting: "Waiting",
  blocked: "Blocked",
  complete: "Complete",
  idle: "Idle",
};

type InspectorTab = "overview" | "output" | "trace" | "context";

type DeclaredTopologyRole = {
  id: string;
  runtimeName: string;
  parentRoleId: string | null;
  depth: number;
};

function objectRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function declaredTopologyRoles(manifest: unknown): DeclaredTopologyRole[] {
  const topology = objectRecord(objectRecord(manifest)?.topology);
  const roles = topology?.roles;
  if (!Array.isArray(roles)) return [];
  const parsed: DeclaredTopologyRole[] = [];
  for (const value of roles) {
    const role = objectRecord(value);
    if (
      !role
      || typeof role.id !== "string"
      || typeof role.runtimeName !== "string"
      || (role.parentRoleId !== null && typeof role.parentRoleId !== "string")
      || typeof role.depth !== "number"
    ) continue;
    parsed.push({
      id: role.id,
      runtimeName: role.runtimeName,
      parentRoleId: role.parentRoleId,
      depth: role.depth,
    });
  }
  return parsed;
}

function topologyRepresentativeScore(node: TelemetryAgentNode): number {
  const failed = node.childStatus === "error" || node.currentStatus.mode === "failed";
  if (failed) return node.identity.activeSessionId ? 10 : 0;
  if (node.identity.activeSessionId) return 100;
  if (node.lifecycle === "live") return 80;
  if (node.childStatus === "done" || node.currentStatus.mode === "completed") return 60;
  return 20;
}

const kindGlyph: Record<ActivityKind, string> = {
  code: "±",
  read: "↳",
  test: "✓",
  message: "→",
  wait: "·",
  error: "!",
  complete: "✓",
};

const spark = [28, 42, 31, 54, 38, 66, 52, 74, 46, 63, 81, 58, 72, 91, 67, 84, 61, 76, 88, 69, 94, 83];

const runStartedAt = Date.UTC(2026, 7, 9, 19, 0, 0);
const activityCycle: ExecutionActivityType[] = ["reading", "coding", "testing", "reviewing", "waiting"];
const activityStatus: Record<ExecutionActivityType, AgentRunStatus> = {
  coding: "working",
  reading: "working",
  testing: "testing",
  reviewing: "working",
  waiting: "waiting",
  blocked: "blocked",
  completed: "complete",
};

const demoTimelineAgents: ExecutionTimelineAgent[] = agents.map((agent) => {
  const statusMap: Record<typeof agent.status, ExecutionAgentStatus> = {
    working: "active",
    testing: "active",
    waiting: "waiting",
    blocked: "blocked",
    complete: "completed",
    idle: "idle",
  };
  return {
    id: agent.id,
    name: agent.name,
    role: `L${agent.depth} · ${agent.role}`,
    status: statusMap[agent.status],
    shortLabel: agent.depth === 0 ? "P" : `L${agent.depth}`,
  };
});

const demoTimelineEvents: ExecutionTimelineEvent[] = agents.flatMap((agent, index) => {
  const agentBase = runStartedAt + 18_000 + index * 9_500;
  const primaryType = activityCycle[index % activityCycle.length];
  const lastType: ExecutionActivityType = agent.status === "blocked"
    ? "blocked"
    : agent.status === "complete"
      ? "completed"
      : agent.status === "waiting"
        ? "waiting"
        : agent.status === "testing"
          ? "testing"
          : "coding";
  return [
    {
      id: `${agent.id}-read`,
      agentId: agent.id,
      type: "reading" as const,
      label: "inspect",
      startTime: agentBase,
      endTime: agentBase + 38_000 + (index % 4) * 6_000,
      description: `Inspecting ${agent.role.toLowerCase()} sources`,
      attributes: { depth: agent.depth, branch: agent.branch },
    },
    {
      id: `${agent.id}-work`,
      agentId: agent.id,
      type: primaryType,
      label: agent.activity,
      startTime: agentBase + 52_000,
      endTime: agentBase + 155_000 + (index % 5) * 11_000,
      description: agent.activity,
      attributes: { model: agent.model, tokens: agent.tokens },
    },
    {
      id: `${agent.id}-verify`,
      agentId: agent.id,
      type: "testing" as const,
      label: "verify",
      startTime: agentBase + 178_000,
      endTime: agentBase + 224_000 + (index % 3) * 13_000,
      description: "Focused verification pass",
      attributes: { latency_ms: agent.latency },
    },
    {
      id: `${agent.id}-current`,
      agentId: agent.id,
      type: lastType,
      label: statusLabel[agent.status],
      startTime: agentBase + 244_000 + (index % 4) * 17_000,
      endTime: agent.status === "complete" ? agentBase + 391_000 : null,
      description: agent.activity,
      attributes: { progress: `${agent.progress}%`, context: `${agent.context}%` },
    },
  ];
});

const demoTimelineEventById = new Map(demoTimelineEvents.map((event) => [event.id, event]));
const timelineAgents = demoTimelineAgents;
const timelineEvents = demoTimelineEvents;
const timelineEventById = demoTimelineEventById;
const utcTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  hour12: false,
  timeZone: "UTC",
});

const eventTime = (value: ExecutionTimelineEvent["startTime"]) =>
  typeof value === "number" ? value : Date.parse(String(value));

const traceOperationByType: Record<ExecutionActivityType, string> = {
  coding: "tool.patch",
  reading: "tool.read",
  testing: "tool.test",
  reviewing: "agent.review",
  waiting: "runtime.wait",
  blocked: "protocol.validate",
  completed: "tool.commit",
};

const traceOperationByKind: Record<ActivityKind, string> = {
  code: "tool.patch",
  read: "tool.read",
  test: "tool.test",
  message: "agent.message",
  wait: "runtime.wait",
  error: "protocol.validate",
  complete: "tool.commit",
};

const terminalModes = new Set(["completed", "closed"]);
const emptyTelemetryState = createPrimeTelemetryState();
const subscribeToLocation = () => () => undefined;
const getBrowserSearch = () => window.location.search;
const getServerSearch = () => "";

function statusFromMode(mode: string): AgentRunStatus {
  if (mode === "testing") return "testing";
  if (mode === "failed") return "blocked";
  if (mode === "completed" || mode === "closed") return "complete";
  if (
    mode === "waiting_between_tools" ||
    mode === "waiting_for_input" ||
    mode === "waiting_on_model" ||
    mode === "queued" ||
    mode === "idle"
  ) return mode === "idle" ? "idle" : "waiting";
  if (mode === "unknown") return "idle";
  return "working";
}

function titleFromMode(mode: string) {
  return mode === "unknown"
    ? "Unknown activity"
    : mode.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

function statusToTimeline(status: AgentRunStatus): ExecutionAgentStatus {
  if (status === "waiting") return "waiting";
  if (status === "blocked") return "blocked";
  if (status === "complete") return "completed";
  if (status === "idle") return "idle";
  return "active";
}

function timelineTypeFromSpan(span: TelemetryTimelineSpan): ExecutionActivityType {
  if (span.kind === "tool" || span.kind === "task") {
    if (span.state === "queued") return "waiting";
    if (span.state === "failed") return "blocked";
    if (span.state === "succeeded") return "completed";
    if (span.semanticKind === "test") return "testing";
    if (span.semanticKind === "read") return "reading";
    if (span.semanticKind === "code" || span.semanticKind === "shell") return "coding";
    return "reviewing";
  }
  const mode = String(span.state);
  if (mode === "testing") return "testing";
  if (mode === "failed") return "blocked";
  if (mode === "completed" || mode === "closed") return "completed";
  if (mode.startsWith("waiting") || mode === "idle" || mode === "queued") return "waiting";
  if (mode === "coding" || mode === "writing" || mode === "bash") return "coding";
  if (mode === "thinking") return "reviewing";
  return "reading";
}

function timelineEventFromSpan(span: TelemetryTimelineSpan): ExecutionTimelineEvent {
  const count = span.observationCount ?? 1;
  return {
    id: span.key, agentId: span.agentId, type: timelineTypeFromSpan(span),
    label: span.label ?? titleFromMode(String(span.state)),
    startTime: span.start.epochMs as number, endTime: span.end.epochMs,
    description: span.kind === "task" ? `Native task attempt · ${span.state}`
      : span.kind === "tool" ? `${span.semanticKind ?? "unknown"} · ${span.state}`
      : `${span.state}${count > 1 ? ` · ${count} consecutive observations` : ""}`,
    attributes: { source_key: span.sourceKey, source_id: span.sourceId,
      evidence_records: span.evidenceKeys.length, observations: count },
  };
}

function activityKindFromTelemetry(event: TelemetryActivityEvent): ActivityKind {
  if (event.kind === "message") return "message";
  if (event.kind === "task_observed") {
    if (event.taskState === "error") return "error";
    if (event.taskState === "done" || event.taskState === "complete" || event.taskState === "completed") return "complete";
    return "message";
  }
  if (event.kind === "status_since") {
    const status = statusFromMode(event.mode);
    if (status === "testing") return "test";
    if (status === "waiting" || status === "idle") return "wait";
    if (status === "blocked") return "error";
    if (status === "complete") return "complete";
    return event.mode === "coding" || event.mode === "writing" || event.mode === "bash" ? "code" : "read";
  }
  if (event.phase === "failed") return "error";
  if (event.phase === "succeeded") return "complete";
  if (event.semanticKind === "test") return "test";
  if (event.semanticKind === "read") return "read";
  if (event.semanticKind === "code" || event.semanticKind === "shell") return "code";
  return "message";
}

function selectUsage(node: TelemetryAgentNode): TelemetryUsageObservation | null {
  const priority = [
    ["session", "own"],
    ["response", "own"],
    ["context", "own"],
    ["session", "inclusive"],
    ["subtree", "inclusive"],
  ] as const;
  for (const [scope, accounting] of priority) {
    const observation = node.usage.find((entry) => entry.scope === scope && entry.accounting === accounting);
    if (observation) return observation;
  }
  return node.usage[0] ?? null;
}

function usageTokens(usage: TelemetryUsageObservation | null): number | null {
  if (!usage) return null;
  return usage.totalTokens ?? usage.inputTokens + usage.outputTokens;
}

function modelLabel(node: TelemetryAgentNode): string | null {
  if (!node.model) return null;
  return [node.model.provider, node.model.id, node.model.selector].filter(Boolean).join(" / ");
}

function formatDuration(milliseconds: number | null) {
  if (milliseconds === null) return "unknown";
  if (milliseconds < 1_000) return `${Math.round(milliseconds)}ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1_000).toFixed(1)}s`;
  return `${(milliseconds / 60_000).toFixed(1)}m`;
}

function activityTitle(event: TelemetryActivityEvent) {
  if (event.kind === "status_since") return `Mode: ${titleFromMode(event.mode)}`;
  if (event.kind === "message") return `${event.role} message · ${event.phase}`;
  if (event.kind === "task_observed") return event.label;
  return `${event.name} · ${event.phase}`;
}

function activityDetail(event: TelemetryActivityEvent) {
  if (event.kind === "status_since") {
    return event.toolCallId ? `tool call ${event.toolCallId}` : "Agent state transition";
  }
  if (event.kind === "message") return event.text ?? event.rawKind;
  if (event.kind === "task_observed") return `${event.taskKind} · ${event.taskState}`;
  return event.outputSummary ?? event.argumentSummary ?? event.semanticKind;
}

function spanAtTime(
  spans: readonly TelemetryTimelineSpan[],
  time: number,
): TelemetryTimelineSpan | null {
  for (let index = spans.length - 1; index >= 0; index -= 1) {
    const span = spans[index];
    if (span.start.epochMs === null || span.start.epochMs > time) continue;
    const active =
      span.end.knowledge === "open" ||
      (span.end.epochMs !== null && span.end.epochMs >= time);
    if (active) return span;
  }
  return null;
}

function safeTelemetryLocator(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value, window.location.href);
    for (const key of [...url.searchParams.keys()]) {
      if (/token|secret|key|auth|credential/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return null;
  }
}

function traceInputSummary(event: TelemetryActivityEvent | null) {
  if (!event) return "not emitted";
  if (event.kind === "status_since") return event.toolCallId ? `linked tool ${event.toolCallId}` : "state transition · no input payload";
  if (event.kind === "message") return event.text ?? `[${event.role} message body redacted]`;
  if (event.kind === "task_observed") return `${event.taskKind} · ${event.label}`;
  return event.argumentSummary ?? `[${event.semanticKind} arguments redacted]`;
}

function traceOutputSummary(event: TelemetryActivityEvent | null) {
  if (!event) return "not emitted";
  if (event.kind === "status_since") return `mode=${event.mode}`;
  if (event.kind === "message") return `phase=${event.phase} · kind=${event.rawKind}`;
  if (event.kind === "task_observed") return `state=${event.taskState}`;
  return event.outputSummary ?? `phase=${event.phase} · output redacted`;
}

function traceErrorSummary(event: TelemetryActivityEvent | null) {
  if (!event) return "unknown · no exact activity selected";
  if (event.kind === "task_observed") return event.taskState === "error" ? "error · details redacted" : "none emitted";
  if (event.kind === "status_since") return event.mode === "failed" ? "failed · details redacted" : "none emitted";
  if (event.kind === "message") return "none emitted";
  return event.phase === "failed" ? "failed · details redacted" : "none emitted";
}

function outputKindLabel(message: DashboardMessage): string {
  switch (message.contentKind) {
    case "prompt": return "PROMPT";
    case "assistant_output": return message.phase === "partial" ? "ASSISTANT · LIVE" : "ASSISTANT · FINAL";
    case "reasoning_protected": return "REASONING · PROTECTED";
    case "tool_arguments": return `TOOL INPUT · ${message.label ?? "TOOL"}`;
    case "tool_result": return `TOOL RESULT · ${message.label ?? "TOOL"}`;
    case "agent_event": return "AGENT EVENT";
    case "system": return "SYSTEM";
    default: return `${message.role.toUpperCase()} · ${message.phase.toUpperCase()}`;
  }
}

function outputKindClass(message: DashboardMessage): string {
  switch (message.contentKind) {
    case "prompt": return styles.outputPrompt;
    case "reasoning_protected": return styles.outputProtected;
    case "tool_arguments": return styles.outputToolInput;
    case "tool_result": return styles.outputToolResult;
    default: return "";
  }
}

function Metric({ label, value, unit, alert }: { label: string; value: string; unit?: string; alert?: boolean }) {
  return (
    <div className={styles.metric}>
      <span>{label}</span>
      <strong className={alert ? styles.alertText : undefined}>{value}</strong>
      {unit && <small>{unit}</small>}
    </div>
  );
}

export function Dashboard() {
  const {
    setActiveSurface,
    loadedProject,
    hasProject,
    publishLiveProject,
    publishRunUi,
    createProjectState,
    loadProject,
    unloadProject,
  } = useUnifiedProject();
  const [selectedId, setSelectedId] = useState("runtime");
  const [live, setLive] = useState(true);
  const [elapsed, setElapsed] = useState(787);
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<InspectorTab>("overview");
  const [topologyView, setTopologyView] = useState<"map" | "health">("map");
  const [investigationTime, setInvestigationTime] = useState<number | null>(null);
  const [investigationLabel, setInvestigationLabel] = useState<string | null>(null);
  const [investigationEventId, setInvestigationEventId] = useState<string | null>(null);
  const [outputAutoFollow, setOutputAutoFollow] = useState(true);
  const [outputUnseenCount, setOutputUnseenCount] = useState(0);
  const [outputWindow, setOutputWindow] = useState({ agentId: "", limit: 500 });
  const [healthNow, setHealthNow] = useState(() => Date.now());
  const restoredProjectRef = useRef<string | null>(null);
  const outputScrollRef = useRef<HTMLDivElement | null>(null);
  const outputAutoFollowRef = useRef(true);
  const outputAgentRef = useRef<string | null>(null);
  const outputRevisionRef = useRef("");
  const outputCountRef = useRef(0);
  const locationSearch = useSyncExternalStore(
    subscribeToLocation,
    getBrowserSearch,
    getServerSearch,
  );
  const telemetryUrl = useMemo(
    () => new URLSearchParams(locationSearch).get("telemetry"),
    [locationSearch],
  );

  const telemetry = usePrimeTelemetry({
    url: telemetryUrl,
    enabled: telemetryUrl !== null,
    renderIntervalMs: 180,
  });
  const loadedRunState = loadedProject?.payload.run ?? null;
  const isSavedReplay = loadedRunState !== null;
  const effectiveTelemetryState = loadedRunState ? loadedRunState.telemetryState ?? emptyTelemetryState : telemetry.state;
  const telemetryProjection = useMemo(
    () => projectPrimeTelemetryState(effectiveTelemetryState),
    [effectiveTelemetryState],
  );
  const hasDaemonProjection = telemetryProjection !== null && (
    isSavedReplay
      ? loadedRunState?.telemetryState?.snapshot != null
      : telemetry.isDaemonData && telemetry.state.snapshot !== null
  );
  const savedHealthObservedAt = loadedRunState?.source.observedAt ?? loadedProject?.payload.capturedAt ?? null;
  const agentPoolHealth = useMemo(() => {
    const snapshot = effectiveTelemetryState.snapshot;
    if (!snapshot) return null;
    const observedAt = isSavedReplay
      ? savedHealthObservedAt ?? new Date(healthNow).toISOString()
      : new Date(healthNow).toISOString();
    return deriveAgentPoolHealth(snapshot, observedAt);
  }, [effectiveTelemetryState.snapshot, healthNow, isSavedReplay, savedHealthObservedAt]);
  const daemonNodes = useMemo(
    () => telemetryProjection?.agentNodes ?? [],
    [telemetryProjection],
  );
  const topologyManifestRoles = useMemo(
    () => declaredTopologyRoles(effectiveTelemetryState.snapshot?.runControl?.manifest),
    [effectiveTelemetryState.snapshot?.runControl?.manifest],
  );
  const daemonNodeById = useMemo(
    () => new Map(daemonNodes.map((node) => [node.id, node])),
    [daemonNodes],
  );
  const daemonChildrenByParent = useMemo(() => {
    const grouped = new Map<string, TelemetryAgentNode[]>();
    for (const node of daemonNodes) {
      if (!node.parentAgentId) continue;
      const children = grouped.get(node.parentAgentId) ?? [];
      children.push(node);
      grouped.set(node.parentAgentId, children);
    }
    return grouped;
  }, [daemonNodes]);
  const daemonSpansByAgent = useMemo(() => {
    const grouped = new Map<string, TelemetryTimelineSpan[]>();
    for (const span of telemetryProjection?.timelineSpans ?? []) {
      const spans = grouped.get(span.agentId) ?? [];
      spans.push(span);
      grouped.set(span.agentId, spans);
    }
    return grouped;
  }, [telemetryProjection]);
  const daemonSpanBySourceKey = useMemo(
    () => new Map(
      (telemetryProjection?.timelineSpans ?? []).map((span) => [span.sourceKey, span]),
    ),
    [telemetryProjection],
  );
  const daemonActivitiesByAgent = useMemo(() => {
    const grouped = new Map<string, TelemetryActivityEvent[]>();
    for (const event of telemetryProjection?.activityEvents ?? []) {
      const events = grouped.get(event.agentId) ?? [];
      events.push(event);
      grouped.set(event.agentId, events);
    }
    return grouped;
  }, [telemetryProjection]);
  const daemonMessagesByAgent = useMemo(() => {
    const grouped = new Map<string, DashboardMessage[]>();
    for (const message of effectiveTelemetryState.snapshot?.messages ?? []) {
      const messages = grouped.get(message.agentId) ?? [];
      messages.push(message);
      grouped.set(message.agentId, messages);
    }
    return grouped;
  }, [effectiveTelemetryState.snapshot?.messages]);
  const daemonRootId = telemetryProjection?.metadata.rootAgentId ?? "";
  const daemonTopologyAgents = useMemo<AgentNode[]>(() => {
    const projectNode = (node: TelemetryAgentNode): AgentNode => {
      const usage = selectUsage(node);
      const historicalSpan = investigationTime === null
        ? null
        : spanAtTime(daemonSpansByAgent.get(node.id) ?? [], investigationTime);
      const historicalStatus = historicalSpan
        ? activityStatus[timelineTypeFromSpan(historicalSpan)]
        : "idle" as const;
      return {
        id: node.id,
        parentId: node.parentAgentId,
        name: node.label,
        role: node.role ?? (node.kind === "root" ? "Root agent" : "Subagent"),
        status: investigationTime === null ? statusFromMode(node.currentStatus.mode) : historicalStatus,
        activity: investigationTime === null
          ? titleFromMode(node.currentStatus.mode)
          : historicalSpan?.label ?? (historicalSpan ? titleFromMode(String(historicalSpan.state)) : "No activity at cursor"),
        model: modelLabel(node) ?? undefined,
        tokens: usageTokens(usage) ?? undefined,
        started: node.currentStatus.since.iso ?? undefined,
      };
    };
    if (topologyManifestRoles.length === 0) return daemonNodes.map(projectNode);

    const nodesBySessionName = new Map<string, TelemetryAgentNode[]>();
    for (const node of daemonNodes) {
      if (!node.sessionName) continue;
      const candidates = nodesBySessionName.get(node.sessionName) ?? [];
      candidates.push(node);
      nodesBySessionName.set(node.sessionName, candidates);
    }
    const representativeByRoleId = new Map<string, TelemetryAgentNode>();
    for (const role of topologyManifestRoles) {
      const candidates = role.parentRoleId === null
        ? daemonNodes.filter((node) => node.kind === "root")
        : nodesBySessionName.get(role.id) ?? nodesBySessionName.get(role.runtimeName) ?? [];
      const representative = candidates.slice().sort((left, right) => (
        topologyRepresentativeScore(right) - topologyRepresentativeScore(left)
        || (right.lastSeenAt.epochMs ?? 0) - (left.lastSeenAt.epochMs ?? 0)
        || right.id.localeCompare(left.id)
      ))[0];
      if (representative) representativeByRoleId.set(role.id, representative);
    }
    const runIdentity = effectiveTelemetryState.snapshot?.runControl?.runId ?? daemonRootId;
    const idByRoleId = new Map(topologyManifestRoles.map((role) => [
      role.id,
      representativeByRoleId.get(role.id)?.id ?? `planned:${runIdentity}:${role.id}`,
    ]));
    return topologyManifestRoles.map((role): AgentNode => {
      const representative = representativeByRoleId.get(role.id);
      const projected = representative ? projectNode(representative) : null;
      return {
        id: idByRoleId.get(role.id)!,
        parentId: role.parentRoleId ? idByRoleId.get(role.parentRoleId) ?? null : null,
        name: role.runtimeName,
        role: role.id,
        status: projected?.status ?? "waiting",
        activity: projected?.activity ?? "Awaiting topology admission",
        model: projected?.model,
        tokens: projected?.tokens,
        started: projected?.started,
      };
    });
  }, [
    daemonNodes,
    daemonRootId,
    daemonSpansByAgent,
    effectiveTelemetryState.snapshot?.runControl?.runId,
    investigationTime,
    topologyManifestRoles,
  ]);
  const daemonTopologyAgentById = useMemo(
    () => new Map(daemonTopologyAgents.map((agent) => [agent.id, agent])),
    [daemonTopologyAgents],
  );
  const topologyLayerCount = topologyManifestRoles.length > 0
    ? Math.max(0, ...topologyManifestRoles.map((role) => role.depth))
    : Math.max(0, ...daemonNodes.map((node) => node.depth));
  const daemonTimelineAgents = useMemo<ExecutionTimelineAgent[]>(() => daemonNodes.map((node) => {
    const projectedNode = daemonTopologyAgentById.get(node.id);
    return {
      id: node.id,
      name: node.label,
      role: `L${node.depth} · ${node.kind}`,
      status: statusToTimeline(projectedNode?.status ?? statusFromMode(node.currentStatus.mode)),
      shortLabel: node.depth === 0 ? "P" : `L${node.depth}`,
    };
  }), [daemonNodes, daemonTopologyAgentById]);
  const daemonTimelineSpans = useMemo(() => (
    telemetryProjection?.timelineSpans
      .filter((span) => span.start.epochMs !== null && (span.end.epochMs !== null || span.end.knowledge === "open"))
      ?? []
  ), [telemetryProjection]);
  const daemonTimelineEvents = useMemo(() => daemonTimelineSpans.map(timelineEventFromSpan), [daemonTimelineSpans]);
  const hasNativeTimeline = effectiveTelemetryState.snapshot?.workflow?.timeline !== undefined;
  const daemonTimelineSummary = useMemo(() => summarizeTimelineSpans(
    hasNativeTimeline ? daemonTimelineSpans.filter((s) => s.kind !== 'status') : daemonTimelineSpans,
  ).map(timelineEventFromSpan), [daemonTimelineSpans, hasNativeTimeline]);
  const workflowSource = effectiveTelemetryState.snapshot?.workflowSource;
  const workflow = effectiveTelemetryState.snapshot?.workflow;
  const daemonNow = useMemo(() => {
    const observed = telemetryProjection?.metadata.observedAt.epochMs;
    if (observed !== null && observed !== undefined) return observed;
    const times = daemonTimelineEvents.flatMap((event) => [
      typeof event.startTime === "number" ? event.startTime : Date.parse(String(event.startTime)),
      typeof event.endTime === "number" ? event.endTime : Number.NaN,
    ]).filter(Number.isFinite);
    return times.length ? Math.max(...times) : runStartedAt;
  }, [daemonTimelineEvents, telemetryProjection]);
  const daemonActivities = useMemo(() => (
    telemetryProjection?.activityEvents
      .filter((event) => investigationTime === null || (event.at.epochMs !== null && event.at.epochMs <= investigationTime))
      .slice()
      .reverse()
      .slice(0, 12) ?? []
  ), [investigationTime, telemetryProjection]);
  const daemonActiveCount = daemonNodes.filter((node) => !terminalModes.has(node.currentStatus.mode) && node.currentStatus.mode !== "idle" && node.currentStatus.mode !== "unknown").length;
  const daemonSignalCount = daemonNodes.filter((node) => node.currentStatus.mode === "failed").length;
  const daemonRoot = daemonNodeById.get(daemonRootId) ?? daemonNodes[0];
  const daemonRootUsage = daemonRoot ? selectUsage(daemonRoot) : null;
  const daemonTokenTotal = usageTokens(daemonRootUsage);
  const telemetryStatusLabel = isSavedReplay ? "SAVED REPLAY" : telemetry.status.toUpperCase();
  const sourceBadge = isSavedReplay
    ? `SAVED · ${(loadedProject?.name ?? "CHECKPOINT").toUpperCase()}`
    : !telemetryUrl
    ? "NO TELEMETRY"
    : hasDaemonProjection
      ? telemetry.status === "live" ? "DAEMON LIVE" : `DAEMON ${telemetry.status.toUpperCase()}`
      : `NO LIVE DATA · ${telemetry.status.toUpperCase()}`;
  const selectedDaemonNode = daemonNodeById.get(selectedId) ?? daemonRoot ?? null;
  const selectedDaemonUsage = selectedDaemonNode ? selectUsage(selectedDaemonNode) : null;
  const selectedDaemonChildren = selectedDaemonNode
    ? daemonChildrenByParent.get(selectedDaemonNode.id) ?? []
    : [];
  const selectedDaemonHistoricalSpan = investigationTime === null || !selectedDaemonNode
    ? null
    : spanAtTime(
        daemonSpansByAgent.get(selectedDaemonNode.id) ?? [],
        investigationTime,
      );
  const selectedDaemonHistoricalEvidenceKeys = new Set(
    investigationTime === null || !selectedDaemonNode
      ? []
      : [
          ...(daemonActivitiesByAgent.get(selectedDaemonNode.id) ?? [])
            .filter((event) => event.at.epochMs !== null && event.at.epochMs <= investigationTime)
            .flatMap((event) => event.evidenceKeys),
          ...(daemonSpansByAgent.get(selectedDaemonNode.id) ?? [])
            .filter((span) => span.start.epochMs !== null && span.start.epochMs <= investigationTime)
            .flatMap((span) => span.evidenceKeys),
        ],
  );
  const selectedDaemonEvidence = telemetryProjection?.causalEvidence.filter((record) =>
    (record.subject.agentId === selectedDaemonNode?.id || record.object?.agentId === selectedDaemonNode?.id) &&
    (investigationTime === null || selectedDaemonHistoricalEvidenceKeys.has(record.key)),
  ) ?? [];
  const selectedDaemonTasks = investigationTime === null
    ? effectiveTelemetryState.snapshot?.tasks.filter((task) => task.agentId === selectedDaemonNode?.id) ?? []
    : [];
  const selectedDaemonOutput = useMemo(() => (
    (selectedDaemonNode ? daemonMessagesByAgent.get(selectedDaemonNode.id) ?? [] : [])
      .filter((message) => {
        if (!message.text) return false;
        const at = Date.parse(message.at);
        return investigationTime === null || (Number.isFinite(at) && at <= investigationTime);
      })
      .slice()
      .sort((left, right) => Date.parse(left.at) - Date.parse(right.at))
  ), [daemonMessagesByAgent, investigationTime, selectedDaemonNode]);
  const selectedDaemonOutputRevision = useMemo(() => {
    const tail = selectedDaemonOutput.at(-1);
    return tail
      ? `${selectedDaemonNode?.id ?? "none"}:${selectedDaemonOutput.length}:${tail.id}:${tail.phase}:${tail.text?.length ?? 0}`
      : `${selectedDaemonNode?.id ?? "none"}:0`;
  }, [selectedDaemonNode?.id, selectedDaemonOutput]);
  const outputRenderLimit = outputWindow.agentId === selectedDaemonNode?.id
    ? outputWindow.limit
    : 500;
  const visibleSelectedDaemonOutput = useMemo(
    () => selectedDaemonOutput.slice(-outputRenderLimit),
    [outputRenderLimit, selectedDaemonOutput],
  );
  const hiddenSelectedDaemonOutputCount = Math.max(
    0,
    selectedDaemonOutput.length - visibleSelectedDaemonOutput.length,
  );
  const timelineNow = runStartedAt + elapsed * 1000;
  const activeTimelineNow = hasDaemonProjection ? daemonNow : timelineNow;
  const daemonViewActiveCount = investigationTime === null
    ? daemonActiveCount
    : daemonTopologyAgents.filter((agent) => agent.status !== "idle" && agent.status !== "complete").length;
  const daemonViewSignalCount = investigationTime === null
    ? daemonSignalCount
    : daemonTopologyAgents.filter((agent) => agent.status === "blocked").length;
  const selectedDaemonViewStatus = investigationTime === null
    ? statusFromMode(selectedDaemonNode?.currentStatus.mode ?? "unknown")
    : selectedDaemonHistoricalSpan
      ? activityStatus[timelineTypeFromSpan(selectedDaemonHistoricalSpan)]
      : "idle";
  const selectedDaemonViewActivity = investigationTime === null
    ? titleFromMode(selectedDaemonNode?.currentStatus.mode ?? "unknown")
    : selectedDaemonHistoricalSpan?.label ?? (selectedDaemonHistoricalSpan
      ? titleFromMode(String(selectedDaemonHistoricalSpan.state))
      : "No activity at cursor");
  const selectedDaemonViewSince = investigationTime === null
    ? selectedDaemonNode?.currentStatus.since.iso ?? "time unknown"
    : selectedDaemonHistoricalSpan?.start.iso ?? `${utcTimeFormatter.format(new Date(investigationTime))} UTC`;
  const selectedDaemonRelatedSpans = (selectedDaemonNode ? daemonSpansByAgent.get(selectedDaemonNode.id) ?? [] : [])
    .filter((span) => span.start.epochMs !== null && (investigationTime === null || span.start.epochMs <= investigationTime))
    .slice()
    .sort((left, right) => (right.start.epochMs ?? 0) - (left.start.epochMs ?? 0))
    .slice(0, 8);
  const selectedDaemonTraceSpan = selectedDaemonRelatedSpans.find((span) => span.key === investigationEventId)
    ?? selectedDaemonHistoricalSpan
    ?? selectedDaemonRelatedSpans[0]
    ?? null;
  const selectedDaemonTraceActivity = (selectedDaemonNode ? daemonActivitiesByAgent.get(selectedDaemonNode.id) ?? [] : []).find((event) =>
    (event.key === investigationEventId || event.sourceKey === selectedDaemonTraceSpan?.sourceKey),
  ) ?? null;
  const selectedDaemonTraceEvidenceKeys = new Set([
    ...(selectedDaemonTraceSpan?.evidenceKeys ?? []),
    ...(selectedDaemonTraceActivity?.evidenceKeys ?? []),
  ]);
  const selectedDaemonTraceEvidence = (telemetryProjection?.causalEvidence ?? [])
    .filter((record) => selectedDaemonTraceEvidenceKeys.has(record.key));
  const activeSelectedId = hasDaemonProjection && selectedDaemonNode ? selectedDaemonNode.id : selectedId;
  const viewAgents = useMemo(() => {
    if (investigationTime === null) return agents;
    return agents.map((agent) => {
      const activeEvent = timelineEvents
        .filter((event) => event.agentId === agent.id)
        .find((event) => {
          const start = typeof event.startTime === "number" ? event.startTime : Date.parse(String(event.startTime));
          const end = event.endTime == null
            ? timelineNow
            : typeof event.endTime === "number"
              ? event.endTime
              : Date.parse(String(event.endTime));
          return start <= investigationTime && end >= investigationTime;
        });
      return activeEvent
        ? { ...agent, status: activityStatus[activeEvent.type], activity: activeEvent.label }
        : { ...agent, status: "idle" as const, activity: "No activity at cursor" };
    });
  }, [investigationTime, timelineNow]);
  const selected = viewAgents.find((agent) => agent.id === selectedId) ?? agentById(selectedId);
  const childAgents = viewAgents.filter((agent) => agent.parentId === selected.id);
  const linkedTraceEvent = investigationEventId === null
    ? null
    : timelineEventById.get(investigationEventId) ?? null;
  const sourceActivity = linkedTraceEvent?.agentId === selectedId
    ? activitySeed.find((item) => item.timelineEventId === investigationEventId) ?? null
    : null;
  const selectedTraceEvent = investigationTime === null
    ? null
    : linkedTraceEvent?.agentId === selectedId
      ? linkedTraceEvent
      : timelineEvents.find((event) => {
          if (event.agentId !== selectedId) return false;
          const start = eventTime(event.startTime);
          const end = event.endTime == null ? timelineNow : eventTime(event.endTime);
          return start <= investigationTime && end >= investigationTime;
        }) ?? null;
  const traceOperation = sourceActivity
    ? traceOperationByKind[sourceActivity.kind]
    : selectedTraceEvent
      ? traceOperationByType[selectedTraceEvent.type]
      : "timeline.cursor";
  const traceIsError = sourceActivity?.kind === "error" || selected.status === "blocked";
  const traceSource = sourceActivity
    ? `activity:${sourceActivity.id} → ${sourceActivity.timelineEventId}`
    : selectedTraceEvent
      ? `timeline:${selectedTraceEvent.id}`
      : "manual timeline cursor";
  const traceEventDuration = selectedTraceEvent
    ? Math.max(
        0,
        eventTime(selectedTraceEvent.endTime ?? investigationTime ?? timelineNow) - eventTime(selectedTraceEvent.startTime),
      )
    : 0;
  const traceDuration = sourceActivity?.duration && sourceActivity.duration !== "now"
    ? sourceActivity.duration
    : traceEventDuration >= 60_000
      ? `${(traceEventDuration / 60_000).toFixed(1)}m`
      : `${(traceEventDuration / 1000).toFixed(1)}s`;
  const traceAnchorLabel = sourceActivity
    ? investigationLabel ?? sourceActivity.title
    : selectedTraceEvent?.label ?? "Timeline cursor";
  const traceInput = sourceActivity?.detail ?? selectedTraceEvent?.description ?? selected.activity;

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  useEffect(() => {
    if (isSavedReplay) return;
    const timer = window.setInterval(() => setHealthNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, [isSavedReplay]);

  useEffect(() => {
    const agentId = selectedDaemonNode?.id ?? null;
    if (outputAgentRef.current === agentId) return;
    outputAgentRef.current = agentId;
    outputAutoFollowRef.current = true;
    outputRevisionRef.current = selectedDaemonOutputRevision;
    outputCountRef.current = selectedDaemonOutput.length;
    const timer = window.setTimeout(() => {
      setOutputAutoFollow(true);
      setOutputUnseenCount(0);
      if (activeTab === "output") {
        const stream = outputScrollRef.current;
        if (stream) stream.scrollTop = stream.scrollHeight;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeTab, selectedDaemonNode?.id, selectedDaemonOutput.length, selectedDaemonOutputRevision]);

  useEffect(() => {
    if (activeTab !== "output" || !outputAutoFollowRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      const stream = outputScrollRef.current;
      if (stream) stream.scrollTop = stream.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab]);

  useEffect(() => {
    if (selectedDaemonOutputRevision === outputRevisionRef.current) return;
    const added = Math.max(0, selectedDaemonOutput.length - outputCountRef.current);
    outputRevisionRef.current = selectedDaemonOutputRevision;
    outputCountRef.current = selectedDaemonOutput.length;
    if (activeTab !== "output") return;

    if (!outputAutoFollowRef.current) {
      setOutputUnseenCount((count) => count + Math.max(1, added));
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const stream = outputScrollRef.current;
      if (stream) stream.scrollTop = stream.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, selectedDaemonOutput.length, selectedDaemonOutputRevision]);

  const resumeOutputFollow = () => {
    outputAutoFollowRef.current = true;
    setOutputAutoFollow(true);
    setOutputUnseenCount(0);
    window.requestAnimationFrame(() => {
      const stream = outputScrollRef.current;
      if (stream) stream.scrollTop = stream.scrollHeight;
    });
  };

  const toggleOutputFollow = () => {
    if (!outputAutoFollowRef.current) {
      resumeOutputFollow();
      return;
    }
    outputAutoFollowRef.current = false;
    setOutputAutoFollow(false);
  };

  const elapsedText = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  const visibleActivity = useMemo(() => {
    const term = query.trim().toLowerCase();
    return activitySeed
      .map((item) => ({
        item,
        eventTime: eventTime(timelineEventById.get(item.timelineEventId)?.startTime ?? timelineNow),
      }))
      .filter(({ item, eventTime }) => {
        if (investigationTime !== null && eventTime > investigationTime) return false;
        if (!term) return true;
        const agent = agentById(item.agentId);
        return `${item.title} ${item.detail} ${agent.name}`.toLowerCase().includes(term);
      });
  }, [investigationTime, query, timelineNow]);

  const returnLive = () => {
    setLive(true);
    setInvestigationTime(null);
    setInvestigationLabel(null);
    setInvestigationEventId(null);
  };

  const investigateAt = (time: number, label?: string, sourceEventId?: string) => {
    setLive(false);
    setInvestigationTime(time);
    setInvestigationLabel(label ?? "Manual time selection");
    setInvestigationEventId(sourceEventId ?? null);
  };

  const cursorLabel = investigationTime === null
    ? ""
    : utcTimeFormatter.format(new Date(investigationTime));

  const liveRunState = useMemo<RunViewState | null>(() => (
    telemetry.isDaemonData && telemetry.state.snapshot ? {
      source: {
        mode: "daemon",
        telemetryUrl: safeTelemetryLocator(telemetryUrl),
        rootSessionId: telemetry.state.rootSessionId ?? null,
        observedAt: telemetry.state.lastObservedAt ?? null,
      },
      telemetryState: telemetry.state,
      ui: { selectedId, live, query, activeTab, investigationTime, investigationLabel, investigationEventId },
    } : null
  ), [activeTab, investigationEventId, investigationLabel, investigationTime, live, query, selectedId, telemetry.isDaemonData, telemetry.state, telemetryUrl]);
  const liveKnowledge = useMemo(
    () => liveRunState ? deriveKnowledgeFromRun(telemetry.state) : [],
    [liveRunState, telemetry.state],
  );

  useEffect(() => {
    publishLiveProject(liveRunState, liveKnowledge);
  }, [liveKnowledge, liveRunState, publishLiveProject]);

  useEffect(() => {
    publishRunUi({ selectedId, live, query, activeTab, investigationTime, investigationLabel, investigationEventId });
  }, [activeTab, investigationEventId, investigationLabel, investigationTime, live, publishRunUi, query, selectedId]);

  useEffect(() => {
    if (!loadedProject) {
      if (!restoredProjectRef.current) return;
      restoredProjectRef.current = null;
      const timer = window.setTimeout(() => {
        setSelectedId(telemetry.state.snapshot?.rootAgentId ?? "runtime");
        setLive(true);
        setQuery("");
        setActiveTab("overview");
        setInvestigationTime(null);
        setInvestigationLabel(null);
        setInvestigationEventId(null);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    restoredProjectRef.current = loadedProject.id;
    const restored = loadedProject.payload.run.ui;
    const timer = window.setTimeout(() => {
      setSelectedId(restored.selectedId);
      setLive(false);
      setQuery(restored.query);
      setActiveTab(restored.activeTab);
      setInvestigationTime(restored.investigationTime);
      setInvestigationLabel(restored.investigationLabel);
      setInvestigationEventId(restored.investigationEventId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadedProject, telemetry.state.snapshot?.rootAgentId]);

  const resumeLiveStream = () => {
    unloadProject();
    returnLive();
  };

  return (
    <div className={styles.appShell}>
      <header className={styles.topbar}>
        <RecursopusBrand />
        <div className={styles.runCrumb}>
          <span className={hasDaemonProjection ? styles.liveDot : styles.offlineDot} />
          <b>{hasDaemonProjection ? effectiveTelemetryState.rootSessionId ?? "unknown session" : "NO RUN"}</b>
          <span>{hasDaemonProjection ? daemonRoot?.label ?? "Prime Agent run" : "Attach telemetry or load a saved project"}</span>
          <em
            className={`${styles.sourceBadge} ${hasDaemonProjection || isSavedReplay ? styles.sourceBadgeDaemon : styles.sourceBadgeOffline}`}
          >{sourceBadge}</em>
          <kbd>⌄</kbd>
        </div>
        <div className={styles.topMetrics}>
          <Metric label="ELAPSED" value={hasDaemonProjection ? "unknown" : "—"} />
          <Metric label="AGENTS" value={hasDaemonProjection ? String(daemonTopologyAgents.length) : "—"} />
          <Metric label="ACTIVE" value={hasDaemonProjection ? String(daemonViewActiveCount) : "—"} />
          <Metric label="TOKENS" value={hasDaemonProjection ? daemonTokenTotal === null ? "unknown" : (daemonTokenTotal / 1000).toFixed(1) : "—"} unit={hasDaemonProjection && daemonTokenTotal !== null ? "K" : undefined} />
          <Metric label="SIGNALS" value={hasDaemonProjection ? String(daemonViewSignalCount) : "—"} alert={hasDaemonProjection && daemonViewSignalCount > 0} />
          <div className={styles.sparkline} aria-label={hasDaemonProjection ? "Token rate not emitted by daemon" : "Token throughput sparkline"}>
            {hasDaemonProjection && !isSavedReplay ? spark.map((height, index) => <span key={index} style={{ height: `${height}%` }} />) : <small>RATE N/A</small>}
          </div>
        </div>
        <div className={styles.topActions}>
          <WorkspaceStateVault createState={createProjectState} onLoad={loadProject} canSave={hasProject} saveDisabledReason="Connect live telemetry or load a project before saving." triggerClassName={styles.topStateButton} />
          <button aria-label="Search dashboard" disabled={!hasDaemonProjection} onClick={() => document.getElementById("activity-search")?.focus()}>⌕</button>
          <button aria-label="Open alerts" className={styles.alertButton}>{hasDaemonProjection ? daemonViewSignalCount : 0}</button>
          <button
            className={styles.liveToggle}
            aria-pressed={hasDaemonProjection && !isSavedReplay}
            disabled
            onClick={() => live ? investigateAt(activeTimelineNow, "Stream paused") : returnLive()}
          >
            <i />{isSavedReplay ? "REPLAY" : hasDaemonProjection ? "STREAM" : "OFFLINE"}
          </button>
        </div>
      </header>

      <nav className={styles.rail} aria-label="Dashboard sections">
        <div className={styles.railTop}>
          <button className={styles.railActive} aria-label="Run overview"><span>OV</span></button>
          <button onClick={() => setActiveSurface("knowledge")} aria-label="Knowledge"><span>KN</span></button>
        </div>
      </nav>

      <main className={styles.main}>
        {workflowSource && workflowSource.status !== "ready" && (
          <section aria-label="Workflow connection status" className={styles.workflowStatus} role="status">
            <strong>{workflowSource.status === "waiting_for_state" ? "Workflow: waiting to start" : "Workflow status unavailable"}</strong>
            <span>{workflowSource.message}</span>
            {workflowSource.lastGoodAt && <small>Last confirmed at {workflowSource.lastGoodAt}</small>}
          </section>
        )}
        {effectiveTelemetryState.snapshot?.workflow && (
          <section aria-label="Native workflow status" className={styles.workflowStatus}>
            <strong>{workflowSource?.status === "unavailable" ? "Last confirmed workflow" : "Workflow"}: {effectiveTelemetryState.snapshot.workflow.status.replaceAll("_", " ")}</strong>
            <span>{effectiveTelemetryState.snapshot.workflow.completedTasks}/{effectiveTelemetryState.snapshot.workflow.totalTasks} tasks completed · {effectiveTelemetryState.snapshot.workflow.skippedTasks} skipped</span>
            <span>{effectiveTelemetryState.snapshot.workflow.roles.filter((r) => r.admitted).length} admitted roles · deepest L{Math.max(0, ...effectiveTelemetryState.snapshot.workflow.roles.filter((r) => r.admitted).map((r) => r.depth))}</span>
            {effectiveTelemetryState.snapshot.workflow.capabilities.filter((c) => !c.available).map((c) => <span key={c.id}>Capability {c.id}: {c.retryable ? "retrying" : "unavailable"} — {c.reason}</span>)}
            <small>Task delivery is separate from result quality. Skipped work is not completed research.</small>
          </section>
        )}
        {!hasDaemonProjection ? (
          <section className={styles.emptyRunState} aria-label="No live run connected">
            <div className={styles.emptyRunOrb}><i /><span>NO SOURCE</span></div>
            <p>INDEPENDENT / PRIME AGENT COMPATIBILITY</p>
            <h1>No live telemetry or project loaded</h1>
            <span>Attach the local Prime daemon stream to observe a run, or load a durable checkpoint to resume its exact visualization.</span>
            <WorkspaceStateVault createState={createProjectState} onLoad={loadProject} canSave={false} saveDisabledReason="There is no run state to save yet." triggerClassName={styles.emptyStateButton} />
            <small>{telemetryUrl ? `${telemetryStatusLabel} · waiting for a validated snapshot` : "No telemetry endpoint configured"}</small>
          </section>
        ) : (
          <>
        <section className={styles.runHeader}>
          <div>
            <p>LIVE RUN / <span>PRIME-AGENT</span></p>
            <h1>{hasDaemonProjection ? daemonRoot?.label ?? "Prime Agent run" : "Protocol observability rollout"}</h1>
          </div>
          <div className={styles.runHealth}>
            <div><span>RUN HEALTH</span><strong>{hasDaemonProjection ? "unknown" : "93"}</strong>{!hasDaemonProjection && <small>/100</small>}</div>
            {!hasDaemonProjection && <div className={styles.healthBar}><i style={{ width: "93%" }} /></div>}
            <p>{hasDaemonProjection ? "not emitted by daemon" : <><b>2</b> signals need attention</>}</p>
          </div>
          <div className={styles.runButtons}>
            <button className={styles.stopButton} disabled={hasDaemonProjection}>{hasDaemonProjection ? "READ ONLY" : "■ STOP RUN"}</button>
          </div>
        </section>

        {(telemetryUrl || isSavedReplay) && (
          <section className={styles.telemetryRibbon} aria-label="Prime daemon telemetry provenance">
            <span><i className={hasDaemonProjection ? styles.telemetryOk : styles.telemetryPending} />{telemetryStatusLabel}</span>
            <span>SOURCE <b>{telemetryProjection.metadata.source}</b></span>
            <span>CURSOR <b>{telemetryProjection?.metadata.cursor ? `${telemetryProjection.metadata.cursor.generation}:${telemetryProjection.metadata.cursor.sequence}` : "unknown"}</b></span>
            <span>EVENT ID <b>{effectiveTelemetryState.lastEventId ?? "unknown"}</b></span>
            <span>OBSERVED <b>{telemetryProjection?.metadata.observedAt.iso ?? "unknown"}</b></span>
            {!isSavedReplay && telemetry.error && <span className={styles.telemetryError}>{telemetry.error.message}</span>}
          </section>
        )}

        {isSavedReplay && (
          <section className={styles.savedStateBar} aria-label="Saved workspace state">
            <div><i /><b>LOADED PROJECT</b><span>{loadedProject?.name ?? "Checkpoint"}</span><time>{loadedProject ? new Date(loadedProject.createdAt).toLocaleString() : ""}</time><em>run + knowledge · immutable replay</em></div>
            <button onClick={resumeLiveStream}>{telemetryUrl ? "UNLOAD PROJECT · RETURN LIVE" : "UNLOAD PROJECT"}</button>
          </section>
        )}

        {investigationTime !== null && (
          <section className={styles.causalBar} aria-label="Historical investigation controls">
            <div><i /><b>INVESTIGATION MODE</b><time>{cursorLabel} UTC</time><span>{investigationLabel}</span></div>
            <div>
              <button onClick={() => investigateAt(investigationTime - 10_000, "Timeline cursor")} aria-label="Move investigation cursor back 10 seconds">−10s</button>
              <button onClick={() => investigateAt(Math.min(activeTimelineNow, investigationTime + 10_000), "Timeline cursor")} aria-label="Move investigation cursor forward 10 seconds">+10s</button>
              <button className={styles.returnLive} onClick={returnLive}>RETURN LIVE</button>
            </div>
          </section>
        )}

        <section className={styles.topologyPanel}>
          <div className={styles.panelHeader}>
            <div><span className={styles.sectionIndex}>01</span><b>{topologyView === "health" ? "AGENT POOL HEALTH" : "AGENT TOPOLOGY"}</b><em>{topologyView === "health" && agentPoolHealth ? `${agentPoolHealth.counts.plannedRelationships} PLANNED · ${agentPoolHealth.counts.actualRelationships} ACTUAL` : hasDaemonProjection ? `${daemonTopologyAgents.length} ${topologyManifestRoles.length > 0 ? "LOGICAL ROLES" : "NODES"} · ${topologyLayerCount} LAYERS` : "20 NODES · 5 LAYERS"}</em></div>
            <div className={styles.headerControls}>
              <span><i className={styles.workingSwatch} />{hasDaemonProjection ? daemonViewActiveCount : 12} active</span>
              <span><i className={styles.waitingSwatch} />{hasDaemonProjection ? daemonTopologyAgents.filter((node) => node.status === "waiting").length : 3} waiting</span>
              <span><i className={styles.errorSwatch} />{hasDaemonProjection ? daemonViewSignalCount : 2} signals</span>
              <button type="button" className={topologyView === "map" ? styles.segmentActive : undefined} onClick={() => setTopologyView("map")}>LIVE MAP</button>
              <button type="button" className={topologyView === "health" ? styles.segmentActive : undefined} onClick={() => setTopologyView("health")}>POOL HEALTH</button>
            </div>
          </div>
          {topologyView === "map" || !agentPoolHealth ? (
            <AgentTopology
              agents={hasDaemonProjection ? daemonTopologyAgents : viewAgents}
              rootId={hasDaemonProjection ? daemonRootId : "prime"}
              selectedId={activeSelectedId}
              onSelect={setSelectedId}
              className={styles.embeddedTopology}
              ariaLabel="Circular Prime Agent topology with recursive subagent layers"
            />
          ) : (
            <AgentPoolHealthPanel
              health={agentPoolHealth}
              currentAgentIds={effectiveTelemetryState.snapshot?.currentAgentIds}
              selectedAgentId={activeSelectedId}
              onSelectAgent={(agentId) => {
                setSelectedId(agentId);
                setActiveTab("overview");
              }}
            />
          )}
          <div className={styles.mapFooter}>
            {topologyView === "map" || !agentPoolHealth ? (
              <><span><kbd>CLICK</kbd> inspect agent</span><span><kbd>⌘ K</kbd> search</span><span className={styles.mapHint}>Drag to pan · Wheel to zoom · FIT to reset</span></>
            ) : (
              <><span><kbd>RECONCILED</kbd> daemon roster + task registry</span><span className={styles.mapHint}>Lease means an attachable active-session identity · compaction is allowed 15m before escalation</span></>
            )}
          </div>
        </section>

        <section className={styles.lowerGrid}>
          <ExecutionTimeline
            agents={hasDaemonProjection ? daemonTimelineAgents : timelineAgents}
            events={hasDaemonProjection ? daemonTimelineSummary : timelineEvents}
            detailedEvents={hasDaemonProjection ? daemonTimelineEvents : undefined}
            summaryDescription={hasNativeTimeline ? "SOURCE: NATIVE WORKFLOW / TASK ATTEMPTS + TOOLS" : undefined}
            now={workflow?.status === "complete" ? workflow.observedAt : hasDaemonProjection && !isSavedReplay && live && telemetry.status === "live" ? undefined : hasDaemonProjection ? daemonNow : timelineNow}
            live={!isSavedReplay && live && (!hasDaemonProjection || telemetry.status === "live")}
            cursorTime={investigationTime}
            onCursorTimeChange={(time) => {
              if (time === null) returnLive();
              else investigateAt(time, "Timeline cursor");
            }}
            selectedAgentId={activeSelectedId}
            onSelectedAgentChange={setSelectedId}
            defaultTimeWindowMs={60 * 60_000}
            onEventActivate={(event) => {
              const start = typeof event.startTime === "number" ? event.startTime : Date.parse(String(event.startTime));
              setSelectedId(event.agentId);
              setActiveTab("trace");
              investigateAt(start, event.label, event.id);
            }}
            maxHeight={181}
            className={styles.embeddedTimeline}
            ariaLabel="Live execution trace for the Prime Agent run"
          />

          <div className={styles.activityPanel}>
            <div className={styles.panelHeader}>
              <div><span className={styles.sectionIndex}>03</span><b>ACTIVITY</b><em>{hasDaemonProjection ? daemonActivities.length : visibleActivity.length} EVENTS · UTC</em></div>
              {!hasDaemonProjection && <input id="activity-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter events…" aria-label="Filter activity events" />}
            </div>
            <div className={styles.activityList}>
              {hasDaemonProjection && daemonActivities.map((event) => {
                const agent = daemonNodeById.get(event.agentId);
                const linkedSpan = daemonSpanBySourceKey.get(event.sourceKey);
                const kind = activityKindFromTelemetry(event);
                const exactTime = event.at.epochMs;
                return (
                  <button
                    key={event.key}
                    className={`${styles.activityItem} ${investigationEventId === (linkedSpan?.key ?? event.key) ? styles.activityItemSelected : ""}`}
                    onClick={() => {
                      setSelectedId(event.agentId);
                      if (exactTime !== null) {
                        setActiveTab("trace");
                        investigateAt(exactTime, activityTitle(event), linkedSpan?.key ?? event.key);
                      }
                    }}
                  >
                    <span className={`${styles.kindIcon} ${styles[`kind_${kind}`]}`}>{kindGlyph[kind]}</span>
                    <time dateTime={event.at.iso ?? undefined}>{exactTime === null ? "unknown" : utcTimeFormatter.format(new Date(exactTime))}</time>
                    <span className={styles.activityCopy}>
                      <b>{activityTitle(event)}</b>
                      <small>{agent?.label ?? event.agentId} · {linkedSpan ? `${linkedSpan.kind}:${linkedSpan.label ?? linkedSpan.state} · ${linkedSpan.temporalState === "open" ? "open" : formatDuration(linkedSpan.durationMs)}` : activityDetail(event)}</small>
                    </span>
                    <em>{linkedSpan?.temporalState === "open" ? "open" : formatDuration(linkedSpan?.durationMs ?? null)}</em>
                  </button>
                );
              })}
              {!hasDaemonProjection && visibleActivity.map(({ item, eventTime }) => {
                const agent = agentById(item.agentId);
                return (
                  <button
                    key={item.id}
                    className={`${styles.activityItem} ${!live && investigationEventId === item.timelineEventId ? styles.activityItemSelected : ""}`}
                    onClick={() => {
                      setSelectedId(item.agentId);
                      setActiveTab("trace");
                      investigateAt(Math.max(runStartedAt, eventTime), item.title, item.timelineEventId);
                    }}
                  >
                    <span className={`${styles.kindIcon} ${styles[`kind_${item.kind}`]}`}>{kindGlyph[item.kind]}</span>
                    <time dateTime={new Date(eventTime).toISOString()}>{utcTimeFormatter.format(new Date(eventTime))}</time>
                    <span className={styles.activityCopy}><b>{item.title}</b><small>{agent.name} · {item.detail}</small></span>
                    <em>{item.duration}</em>
                  </button>
                );
              })}
              {((hasDaemonProjection && daemonActivities.length === 0) || (!hasDaemonProjection && visibleActivity.length === 0)) && (
                <p className={styles.emptyState}>
                  {hasDaemonProjection
                    ? investigationTime === null ? "No activity records were emitted by the daemon." : "No exact-time activity at or before this cursor."
                    : query.trim() ? "No events match this filter." : "No activity at or before this cursor."}
                </p>
              )}
            </div>
          </div>
        </section>
          </>
        )}
      </main>

      <aside className={styles.inspector}>
        {!hasDaemonProjection ? (
          <div className={styles.emptyInspector}>
            <span>AGENT INSPECTOR</span>
            <i />
            <b>No agent selected</b>
            <p>The inspector activates when live telemetry or a saved project is loaded.</p>
          </div>
        ) : selectedDaemonNode ? (
          <>
            <div className={styles.inspectorHeader}>
              <div><span>{isSavedReplay ? "STATE INSPECTOR" : "DAEMON INSPECTOR"}</span><kbd>{telemetryStatusLabel}</kbd></div>
              <p><i className={styles[selectedDaemonViewStatus]} />{selectedDaemonViewActivity} · L{selectedDaemonNode.depth}</p>
              <h2>{selectedDaemonNode.label}</h2>
              <span className={styles.role}>{selectedDaemonNode.role ?? selectedDaemonNode.kind}</span>
            </div>
            <div className={styles.inspectorTabs} role="tablist" aria-label="Daemon agent details">
              {(["overview", "output", "trace", "context"] as const).map((tab) => (
                <button key={tab} role="tab" aria-selected={activeTab === tab} onClick={() => setActiveTab(tab)}>{tab}</button>
              ))}
            </div>
            <div className={styles.inspectorScroll}>
              {activeTab === "overview" && (
                <>
                  <section className={styles.currentTask}>
                    <div className={styles.asideLabel}><span>{investigationTime === null ? "CURRENT MODE" : "MODE AT CURSOR"}</span><em>{selectedDaemonViewSince}</em></div>
                    <h3>{selectedDaemonNode.task ?? selectedDaemonViewActivity}</h3>
                    <p><b>{investigationTime === null ? selectedDaemonNode.currentStatus.evidenceKeys.length : selectedDaemonEvidence.length}</b><span>evidence records at or before cursor</span></p>
                  </section>
                  <section className={styles.statGrid}>
                    <div><span>TOKENS</span><b>{usageTokens(selectedDaemonUsage)?.toLocaleString() ?? "unknown"}</b><small>{investigationTime === null ? selectedDaemonUsage ? `${selectedDaemonUsage.scope} · ${selectedDaemonUsage.accounting}` : "not emitted" : "latest reported · not replayed"}</small></div>
                    <div><span>CONTEXT</span><b>{selectedDaemonUsage?.contextPercent == null ? "unknown" : `${selectedDaemonUsage.contextPercent.toFixed(1)}%`}</b><small>{investigationTime === null ? selectedDaemonUsage?.contextWindow == null ? "not emitted" : `${selectedDaemonUsage.contextWindow.toLocaleString()} window` : "latest reported · not replayed"}</small></div>
                    <div><span>COST</span><b>{selectedDaemonUsage?.costUsd == null ? "unknown" : `$${selectedDaemonUsage.costUsd.toFixed(4)}`}</b><small>{investigationTime === null ? "reported usage" : "latest reported · not replayed"}</small></div>
                    <div><span>LATENCY</span><b>unknown</b><small>not emitted</small></div>
                  </section>
                  <section className={styles.detailSection}>
                    <div className={styles.asideLabel}><span>RUNTIME</span></div>
                    <dl>
                      <div><dt>Agent ID</dt><dd>{selectedDaemonNode.id}</dd></div>
                      <div><dt>Parent</dt><dd>{selectedDaemonNode.parentAgentId ?? "Run root"}</dd></div>
                      <div><dt>Model</dt><dd>{modelLabel(selectedDaemonNode) ?? "unknown"}</dd></div>
                      <div><dt>Session</dt><dd>{selectedDaemonNode.identity.activeSessionId ?? selectedDaemonNode.identity.sessionId ?? "unknown"}</dd></div>
                      <div><dt>Lifecycle</dt><dd>{selectedDaemonNode.lifecycle}</dd></div>
                    </dl>
                  </section>
                  <section className={styles.detailSection}>
                    <div className={styles.asideLabel}><span>DIRECT SUBAGENTS</span><em>{selectedDaemonChildren.length}</em></div>
                    <div className={styles.childList}>
                      {selectedDaemonChildren.length ? selectedDaemonChildren.map((node) => {
                        const projectedChild = daemonTopologyAgentById.get(node.id);
                        return (
                        <button key={node.id} onClick={() => setSelectedId(node.id)}><i className={styles[projectedChild?.status ?? statusFromMode(node.currentStatus.mode)]} /><span><b>{node.label}</b><small>{projectedChild?.activity ?? titleFromMode(node.currentStatus.mode)}</small></span><em>→</em></button>
                        );
                      }) : <p>No direct descendants emitted</p>}
                    </div>
                  </section>
                </>
              )}
              {activeTab === "output" && (
                <section className={styles.outputDetail} aria-label={`Agent transcript for ${selectedDaemonNode.label}`}>
                  <div className={styles.asideLabel}>
                    <span>AGENT TRANSCRIPT</span>
                    {investigationTime === null && !isSavedReplay ? (
                      <button
                        type="button"
                        className={`${styles.outputFollowControl} ${outputAutoFollow ? styles.outputFollowing : styles.outputPaused}`}
                        onClick={toggleOutputFollow}
                        aria-label={outputAutoFollow ? "Pause transcript following" : `Resume transcript following${outputUnseenCount ? `, ${outputUnseenCount} unseen updates` : ""}`}
                      >
                        <i />{outputAutoFollow ? "FOLLOWING" : outputUnseenCount ? `${outputUnseenCount} NEW · RESUME` : "PAUSED · RESUME"}
                      </button>
                    ) : (
                      <em>{investigationTime === null ? "RECORDED" : "AT CURSOR"}</em>
                    )}
                  </div>
                  <div
                    className={styles.outputStream}
                    ref={outputScrollRef}
                    aria-live={outputAutoFollow ? "polite" : "off"}
                    aria-relevant="additions text"
                  >
                    {hiddenSelectedDaemonOutputCount > 0 && (
                      <button
                        type="button"
                        className={styles.outputLoadEarlier}
                        onClick={() => setOutputWindow((current) => ({
                          agentId: selectedDaemonNode.id,
                          limit:
                            current.agentId === selectedDaemonNode.id
                              ? current.limit + 500
                              : 1_000,
                        }))}
                      >
                        LOAD 500 EARLIER · {hiddenSelectedDaemonOutputCount.toLocaleString()} HIDDEN
                      </button>
                    )}
                    {visibleSelectedDaemonOutput.length ? visibleSelectedDaemonOutput.map((message) => (
                      <article key={`${message.agentId}:${message.id}`} className={`${styles.outputEntry} ${outputKindClass(message)}`}>
                        <div className={styles.outputMeta}>
                          <time dateTime={message.at}>{utcTimeFormatter.format(new Date(message.at))} UTC</time>
                          <span>{outputKindLabel(message)}</span>
                          {message.contentKind !== "prompt" && message.sensitivity && message.sensitivity !== "standard" && <em>{message.sensitivity === "protected" ? "PRIVATE · NOT EXPOSED" : "LOCAL SENSITIVE DATA"}</em>}
                        </div>
                        <pre>{message.text}</pre>
                      </article>
                    )) : (
                      <div className={styles.outputEmpty}>
                        <i />
                        <b>No transcript content emitted for this agent yet.</b>
                        <span>Prompts, visible answers, protected-reasoning markers, and tool input/output will appear here as Prime emits them.</span>
                      </div>
                    )}
                  </div>
                  <p className={styles.outputNotice}>Authenticated loopback transcript. Prompts are shown in full. Credential-filtered tool payloads are marked as local sensitive data. Raw private chain-of-thought is never exposed; its presence is marked explicitly.</p>
                </section>
              )}
              {activeTab === "trace" && (
                <>
                  <section className={styles.detailSection}>
                    <div className={styles.asideLabel}><span>CAUSAL CALL GRAPH</span><em>{selectedDaemonTraceSpan ? "1 SELECTED" : "NO SPAN"}</em></div>
                    <ol className={styles.traceGraph} aria-label="Selected daemon call graph">
                      <li><span>RUN</span><button onClick={() => setSelectedId(daemonRootId)}>{effectiveTelemetryState.rootSessionId ?? "unknown root"}</button></li>
                      <li><span>AGENT</span><button onClick={() => setSelectedId(selectedDaemonNode.id)}>{selectedDaemonNode.label} · {selectedDaemonNode.id}</button></li>
                      <li><span>SPAN</span><b>{selectedDaemonTraceSpan ? `${selectedDaemonTraceSpan.kind}:${selectedDaemonTraceSpan.label ?? selectedDaemonTraceSpan.state}` : "no exact span at cursor"}</b></li>
                      <li><span>OUTCOME</span><b>{selectedDaemonTraceSpan ? `${selectedDaemonTraceSpan.state} · ${formatDuration(selectedDaemonTraceSpan.durationMs)}` : "unknown"}</b></li>
                    </ol>
                    <dl>
                      <div><dt>Input</dt><dd>{traceInputSummary(selectedDaemonTraceActivity)}</dd></div>
                      <div><dt>Output</dt><dd>{traceOutputSummary(selectedDaemonTraceActivity)}</dd></div>
                      <div><dt>Error</dt><dd>{traceErrorSummary(selectedDaemonTraceActivity)}</dd></div>
                      <div><dt>Timing</dt><dd>{selectedDaemonTraceSpan ? `${selectedDaemonTraceSpan.start.iso ?? "unknown"} → ${selectedDaemonTraceSpan.end.iso ?? selectedDaemonTraceSpan.end.knowledge}` : "not emitted"}</dd></div>
                      <div><dt>Identifiers</dt><dd>{selectedDaemonTraceSpan ? `${selectedDaemonTraceSpan.sourceKey} · ${selectedDaemonTraceSpan.sourceId}` : selectedDaemonTraceActivity?.sourceKey ?? "unknown"}</dd></div>
                    </dl>
                    <p className={styles.traceNotice}>Prompt bodies and credential-filtered tool payloads are available in Output on the authenticated loopback feed. Raw private chain-of-thought remains protected; type, timing, error state, and opaque identifiers stay correlatable here.</p>
                  </section>
                  <section className={styles.detailSection}>
                    <div className={styles.asideLabel}><span>RELATED SPANS</span><em>{selectedDaemonRelatedSpans.length}</em></div>
                    <div className={styles.childList}>
                      {selectedDaemonRelatedSpans.length ? selectedDaemonRelatedSpans.map((span) => (
                        <button
                          key={span.key}
                          className={span.key === selectedDaemonTraceSpan?.key ? styles.traceSpanSelected : undefined}
                          onClick={() => {
                            if (span.start.epochMs === null) return;
                            setActiveTab("trace");
                            investigateAt(span.start.epochMs, span.label ?? String(span.state), span.key);
                          }}
                        >
                          <i className={styles[activityStatus[timelineTypeFromSpan(span)]]} />
                          <span><b>{span.label ?? `${span.kind}:${span.state}`}</b><small>{span.kind} · {span.semanticKind ?? "state"} · {formatDuration(span.durationMs)}</small></span>
                          <em>→</em>
                        </button>
                      )) : <p>No exact-time spans emitted</p>}
                    </div>
                  </section>
                  <section className={styles.detailSection}>
                    <div className={styles.asideLabel}><span>CAUSAL EVIDENCE</span><em>{selectedDaemonTraceEvidence.length}</em></div>
                    <dl>
                      {selectedDaemonTraceEvidence.length ? selectedDaemonTraceEvidence.slice(0, 12).map((record) => (
                        <div key={record.key}><dt>{record.relation}</dt><dd>{record.subject.key} → {record.object?.key ?? (record.signals.join(", ") || "declared")} · {record.confidence}</dd></div>
                      )) : <div><dt>Evidence</dt><dd>unknown · no linked record emitted</dd></div>}
                    </dl>
                  </section>
                </>
              )}
              {activeTab === "context" && (
                <section className={styles.contextDetail}>
                  <div className={styles.asideLabel}><span>USAGE ACCOUNTING</span><em>{selectedDaemonUsage?.accounting ?? "unknown"}</em></div>
                  <dl>
                    <div><dt>Input tokens</dt><dd>{selectedDaemonUsage?.inputTokens.toLocaleString() ?? "unknown"}</dd></div>
                    <div><dt>Output tokens</dt><dd>{selectedDaemonUsage?.outputTokens.toLocaleString() ?? "unknown"}</dd></div>
                    <div><dt>Cache read</dt><dd>{selectedDaemonUsage?.cacheReadTokens.toLocaleString() ?? "unknown"}</dd></div>
                    <div><dt>Cache write</dt><dd>{selectedDaemonUsage?.cacheWriteTokens.toLocaleString() ?? "unknown"}</dd></div>
                  </dl>
                </section>
              )}
              <section className={styles.goalSection}>
                <div className={styles.asideLabel}><span>AGENT TASKS</span><em>{selectedDaemonTasks.length}</em></div>
                {selectedDaemonTasks.length ? selectedDaemonTasks.map((task) => <button key={task.id}>{task.label}<span>{task.state}</span></button>) : <p className={styles.emptyState}>{investigationTime === null ? "No task records emitted." : "Task history is not replayable from the daemon."}</p>}
              </section>
            </div>
            <div className={styles.inspectorFooter}><button onClick={telemetry.reconnect}>RECONNECT STREAM <span>↻</span></button></div>
          </>
        ) : (
          <>
        <div className={styles.inspectorHeader}>
          <div><span>AGENT INSPECTOR</span><kbd>ESC</kbd></div>
          <p><i className={styles[selected.status]} />{statusLabel[selected.status]} · L{selected.depth}</p>
          <h2>{selected.name}</h2>
          <span className={styles.role}>{selected.role}</span>
        </div>

        <div className={styles.inspectorTabs} role="tablist" aria-label="Agent details">
          {(["overview", "output", "trace", "context"] as const).map((tab) => (
            <button key={tab} role="tab" aria-selected={activeTab === tab} onClick={() => setActiveTab(tab)}>{tab}</button>
          ))}
        </div>

        <div className={styles.inspectorScroll}>
          {activeTab === "overview" && (
            <>
              <section className={styles.currentTask}>
                <div className={styles.asideLabel}>
                  <span>{investigationTime === null ? "CURRENT ACTIVITY" : "ACTIVITY AT CURSOR"}</span>
                  <em>{investigationTime === null ? "IN PROGRESS" : cursorLabel}</em>
                </div>
                <h3>{selected.activity}</h3>
                <div className={styles.progressTrack}><i style={{ width: `${selected.progress}%` }} /></div>
                <p><b>{selected.progress}%</b><span>{investigationTime === null ? "updated 2s ago" : "historical projection"}</span></p>
              </section>

              <section className={styles.statGrid}>
                <div><span>TOKENS</span><b>{(selected.tokens / 1000).toFixed(1)}k</b><small>+1.8k/min</small></div>
                <div><span>CONTEXT</span><b>{selected.context}%</b><small>of 128k</small></div>
                <div><span>COST</span><b>${selected.cost.toFixed(2)}</b><small>this agent</small></div>
                <div><span>P95 LATENCY</span><b>{selected.latency}</b><small>ms</small></div>
              </section>

              <section className={styles.detailSection}>
                <div className={styles.asideLabel}><span>RUNTIME</span></div>
                <dl>
                  <div><dt>Agent ID</dt><dd>{selected.id}</dd></div>
                  <div><dt>Parent</dt><dd>{selected.parentId ?? "Run root"}</dd></div>
                  <div><dt>Model</dt><dd>{selected.model}</dd></div>
                  <div><dt>Started</dt><dd>{selected.started}</dd></div>
                  <div><dt>Branch</dt><dd>{selected.branch}</dd></div>
                </dl>
              </section>

              <section className={styles.detailSection}>
                <div className={styles.asideLabel}><span>DIRECT SUBAGENTS</span><em>{childAgents.length}</em></div>
                <div className={styles.childList}>
                  {childAgents.length ? childAgents.map((agent) => (
                    <button key={agent.id} onClick={() => setSelectedId(agent.id)}>
                      <i className={styles[agent.status]} /><span><b>{agent.name}</b><small>{agent.activity}</small></span><em>→</em>
                    </button>
                  )) : <p>No direct descendants</p>}
                </div>
              </section>
            </>
          )}

          {activeTab === "output" && (
            <section className={styles.outputDetail}>
              <div className={styles.asideLabel}><span>ASSISTANT OUTPUT</span><em>NO LIVE SOURCE</em></div>
              <div className={styles.outputEmpty}>
                <i />
                <b>Output requires daemon telemetry or a saved live project.</b>
                <span>Select a connected run to inspect its labeled prompt, answer, reasoning-protection, and tool transcript.</span>
              </div>
            </section>
          )}

          {activeTab === "trace" && (
            <section className={styles.traceDetail}>
              <div className={styles.asideLabel}>
                <span>{investigationTime === null ? "SPAN WATERFALL" : "CAUSAL TRACE"}</span>
                <em>{investigationTime === null ? "7 SPANS" : "4 LINKED SPANS"}</em>
              </div>
              {investigationTime !== null && (
                <>
                  <div className={styles.traceAnchor}>
                    <span>CURSOR ANCHOR</span>
                    <b>{traceAnchorLabel}</b>
                    <em>{cursorLabel} UTC</em>
                  </div>
                  <div className={styles.causalTree} aria-label="Nested agent and tool trace">
                    {[
                      { depth: 0, label: "run.root", detail: "Prime Agent run", meta: elapsedText, state: "ok" },
                      { depth: 1, label: `agent.${selected.id}`, detail: selected.model, meta: selected.started.replace(" ago", ""), state: traceIsError ? "error" : "ok" },
                      { depth: 2, label: traceOperation, detail: selectedTraceEvent?.description ?? "timeline operation", meta: traceDuration, state: traceIsError ? "error" : "ok" },
                      { depth: 3, label: traceAnchorLabel, detail: sourceActivity ? "activity event" : "cursor sample", meta: linkedTraceEvent?.agentId === selectedId ? "event" : "cursor", state: traceIsError ? "error" : "active" },
                    ].map((span, index) => (
                      <button key={`${span.label}-${index}`} className={index === 3 ? styles.causalSelected : undefined} style={{ paddingLeft: `${10 + span.depth * 16}px` }}>
                        <i className={styles[`causal_${span.state}`]} /><span><b>{span.label}</b><small>{span.detail}</small></span><em>{span.meta}</em>
                      </button>
                    ))}
                  </div>
                  <div className={styles.leafDetail}>
                    <div><span>SELECTED LEAF</span><em>{traceIsError ? "ERROR" : "SPAN"}</em></div>
                    <dl>
                      <div><dt>Input</dt><dd>{traceInput}</dd></div>
                      <div><dt>Output</dt><dd>{traceIsError ? `Protocol validation failed: ${traceInput}` : `Captured ${selectedTraceEvent?.type ?? "agent"} state at cursor`}</dd></div>
                      <div><dt>Model</dt><dd>{selected.model}</dd></div>
                      <div><dt>Tokens / cost</dt><dd>{(selected.tokens / 1000).toFixed(1)}k / ${selected.cost.toFixed(2)}</dd></div>
                      <div><dt>Source</dt><dd>{traceSource}</dd></div>
                      <div><dt>Correlation</dt><dd>{selected.id}:trace:7b3e</dd></div>
                    </dl>
                  </div>
                </>
              )}
              {investigationTime === null && ["model.stream", "tool.read", "tool.edit", "tool.test", "agent.message", "registry.update", "model.stream"].map((span, index) => (
                <div key={`${span}-${index}`}><span>{span}</span><i style={{ marginLeft: `${index * 5}%`, width: `${82 - index * 7}%` }} /><em>{(1.2 + index * .7).toFixed(1)}s</em></div>
              ))}
            </section>
          )}

          {activeTab === "context" && (
            <section className={styles.contextDetail}>
              <div className={styles.asideLabel}><span>CONTEXT ALLOCATION</span><em>{selected.context}%</em></div>
              <div className={styles.contextRing} style={{ "--context": `${selected.context * 3.6}deg` } as React.CSSProperties}><b>{selected.context}%</b><span>of 128k</span></div>
              <dl>
                <div><dt>System prompt</dt><dd>8.4k</dd></div>
                <div><dt>Messages</dt><dd>41.7k</dd></div>
                <div><dt>Tool results</dt><dd>21.3k</dd></div>
                <div><dt>Cached</dt><dd>14.8k</dd></div>
              </dl>
            </section>
          )}

          <section className={styles.goalSection}>
            <div className={styles.asideLabel}><span>RUN GOALS</span><em>{goals.length}</em></div>
            {goals.map((goal) => (
              <button key={goal.label} onClick={() => setSelectedId(goal.owner)}><i className={styles[`goal_${goal.state}`]} />{goal.label}<span>{goal.state}</span></button>
            ))}
          </section>
        </div>

          </>
        )}
      </aside>
    </div>
  );
}
