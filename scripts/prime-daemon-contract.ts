import { createHash } from "node:crypto";

import type { SessionStats } from "../upstream/prime-agent/packages/coding-agent/src/core/session-stats.js";
import type { ContextTreeNode } from "../upstream/prime-agent/packages/coding-agent/src/core/context-tree.js";
import type { SessionSummary } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js";
import type {
  AgentConnectionEvent,
  AgentConnectionRlmChildAgentSnapshot,
  AgentConnectionSnapshot,
} from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import type {
  DashboardAgent,
  DashboardCursor,
  DashboardEnvelope,
  DashboardMessage,
  DashboardPayload,
  DashboardSnapshot,
  DashboardStatus,
  DashboardTask,
  DashboardToolRun,
  DashboardUsage,
  Evidence,
  WorkMode,
} from "../app/lib/prime-telemetry.js";

type UnknownRecord = Record<string, unknown>;

const DAEMON_EXACT: Evidence = {
  source: "daemon",
  confidence: "exact",
  signals: ["Prime Agent public daemon projection"],
};

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function opaqueId(namespace: string, value: string): string {
  const digest = createHash("sha256").update(`${namespace}\0${value}`).digest("hex").slice(0, 20);
  return `${namespace}:${digest}`;
}

export function mergeCursorWithoutRegression(
  current: DashboardCursor | undefined,
  candidate: DashboardCursor | undefined,
): DashboardCursor | undefined {
  if (!candidate) return current;
  if (!current || candidate.generation !== current.generation) return candidate;
  return candidate.sequence > current.sequence ? candidate : current;
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function isoTimestamp(value: unknown, fallback: string): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return fallback;
}

function modelProjection(value: unknown): DashboardAgent["model"] {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return undefined;
  const provider = typeof value.provider === "string" ? value.provider : undefined;
  return {
    id: value.id,
    ...(provider ? { provider, selector: `${provider}/${value.id}` } : {}),
  };
}

function rootWorkMode(snapshot: AgentConnectionSnapshot): WorkMode {
  const state = snapshot.state;
  if (state.isCompacting) return "compacting";
  if (state.retryAttempt > 0) return "retrying";
  if (state.isBashRunning) return "bash";
  if (state.activeToolNames.length > 0) return "executing";
  if (state.isStreaming) return "writing";
  const actions = state.sessionActions as unknown as UnknownRecord;
  if (finite(actions.queuedCount) > 0) return "queued";
  const goal = state.goal as unknown as UnknownRecord;
  if (goal.status === "active") return "waiting_on_model";
  return "idle";
}

function childWorkMode(child: AgentConnectionRlmChildAgentSnapshot): WorkMode {
  if (child.status === "error") return "failed";
  if (child.status === "cancelled") return "closed";
  if (child.status === "done") return "completed";
  if (child.status === "queued") return "queued";
  if (child.activity?.kind === "executing") return "executing";
  if (child.activity?.kind === "writing") return "writing";
  if (child.activity?.kind === "waiting") return "waiting_between_tools";
  return "starting";
}

function childStatusEvidence(child: AgentConnectionRlmChildAgentSnapshot): Evidence {
  return {
    source: "daemon",
    confidence: "exact",
    signals: [
      `rlm child status=${child.status}`,
      ...(child.activity ? [`activity=${child.activity.kind}`] : []),
    ],
  };
}

interface ChildProjection {
  agents: DashboardAgent[];
  statuses: DashboardStatus[];
  childIdToAgentId: Map<string, string>;
}

function normalizeChildren(
  rootPublicId: string,
  rootAgentId: string,
  children: readonly AgentConnectionRlmChildAgentSnapshot[],
  observedAt: string,
): ChildProjection {
  const childIdToAgentId = new Map<string, string>();
  for (const child of children) {
    childIdToAgentId.set(child.id, opaqueId("agent", `${rootPublicId}\0${child.id}`));
  }

  const byId = new Map(children.map((child) => [child.id, child]));
  const depthOf = (child: AgentConnectionRlmChildAgentSnapshot): number => {
    let depth = 1;
    let cursor = child.parentId ? byId.get(child.parentId) : undefined;
    const seen = new Set<string>([child.id]);
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      depth += 1;
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return depth;
  };

  const agents: DashboardAgent[] = [];
  const statuses: DashboardStatus[] = [];
  children.forEach((child, index) => {
    const id = childIdToAgentId.get(child.id)!;
    const depth = depthOf(child);
    const parentAgentId = child.parentId
      ? childIdToAgentId.get(child.parentId) ?? rootAgentId
      : rootAgentId;
    const modelParts = child.model?.split("/") ?? [];
    const model = modelParts.length > 1
      ? { provider: modelParts[0], id: modelParts.slice(1).join("/"), selector: child.model }
      : modelParts[0]
        ? { id: modelParts[0], selector: child.model }
        : undefined;
    agents.push({
      id,
      activeSessionId: child.activeSessionId ? opaqueId("active", child.activeSessionId) : undefined,
      rlmChildId: opaqueId("child", `${rootPublicId}\0${child.id}`),
      parentAgentId,
      depth,
      kind: "subagent",
      label: `Subagent ${index + 1}`,
      lifecycle: child.status === "done" || child.status === "cancelled" ? "archived" : "live",
      childStatus: child.status,
      model,
    });
    statuses.push({
      agentId: id,
      mode: childWorkMode(child),
      since: observedAt,
      ...(child.activity?.toolName ? { toolName: child.activity.toolName } : {}),
      evidence: childStatusEvidence(child),
    });
  });
  return { agents, statuses, childIdToAgentId };
}

function normalizeMessages(
  rootPublicId: string,
  rootAgentId: string,
  messages: readonly unknown[],
  observedAt: string,
): DashboardMessage[] {
  return messages.map((message, index) => {
    const record = isRecord(message) ? message : {};
    const role = record.role;
    const dashboardRole: DashboardMessage["role"] =
      role === "user" || role === "assistant"
        ? role
        : role === "toolResult"
          ? "tool"
          : role === "custom"
            ? "agent"
            : "system";
    const rawIdentity = typeof record.id === "string"
      ? record.id
      : `${index}:${String(role)}:${String(record.timestamp)}`;
    return {
      id: opaqueId("message", `${rootPublicId}\0${rawIdentity}`),
      agentId: rootAgentId,
      role: dashboardRole,
      at: isoTimestamp(record.timestamp, observedAt),
      phase: "final",
      rawKind: typeof role === "string" ? role : "unknown",
    };
  });
}

function normalizeTasks(rootAgentId: string, snapshot: AgentConnectionSnapshot): DashboardTask[] {
  const tasks: DashboardTask[] = [];
  const goal = snapshot.state.goal as unknown as UnknownRecord;
  if (typeof goal.status === "string" && goal.status !== "idle") {
    const allowed = new Set(["idle", "active", "paused", "budget_limited", "complete", "error"]);
    const state = allowed.has(goal.status) ? goal.status as "active" | "paused" | "budget_limited" | "complete" | "error" : "active";
    tasks.push({
      id: "goal:current",
      agentId: rootAgentId,
      kind: "goal",
      state,
      label: "Prime Agent goal",
      ...(typeof goal.tokenBudget === "number" ? { tokenBudget: finite(goal.tokenBudget) } : {}),
      ...(typeof goal.tokensUsed === "number" ? { tokensUsed: finite(goal.tokensUsed) } : {}),
    });
  }
  const actions = snapshot.state.sessionActions as unknown as UnknownRecord;
  const queued = finite(actions.queuedCount);
  for (let index = 0; index < queued; index += 1) {
    tasks.push({
      id: `session-action:${index + 1}`,
      agentId: rootAgentId,
      kind: "session_action",
      state: "queued",
      label: "Queued session action",
    });
  }
  return tasks;
}

function usageProjection(agentId: string, scope: DashboardUsage["scope"], accounting: DashboardUsage["accounting"], usage: unknown, contextUsage?: unknown): DashboardUsage {
  const value = isRecord(usage) ? usage : {};
  const cost = isRecord(value.cost) ? finite(value.cost.total) : finite(value.cost);
  const context = isRecord(contextUsage) ? contextUsage : {};
  const inputTokens = finite(value.input ?? value.inputTokens);
  const outputTokens = finite(value.output ?? value.outputTokens);
  const cacheReadTokens = finite(value.cacheRead ?? value.cacheReadTokens);
  const cacheWriteTokens = finite(value.cacheWrite ?? value.cacheWriteTokens);
  return {
    agentId,
    scope,
    accounting,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: finite(value.total ?? value.totalTokens, inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens),
    ...(cost > 0 ? { costUsd: cost } : {}),
    ...(typeof context.contextWindow === "number" ? { contextWindow: finite(context.contextWindow) } : {}),
    ...(typeof context.percent === "number" ? { contextPercent: finite(context.percent) } : {}),
  };
}

function contextTreeUsage(
  rootPublicId: string,
  rootAgentId: string,
  childIdToAgentId: ReadonlyMap<string, string>,
  node: ContextTreeNode,
): DashboardUsage[] {
  const rows: DashboardUsage[] = [];
  const visit = (current: ContextTreeNode): void => {
    const agentId = current.id === "root"
      ? rootAgentId
      : childIdToAgentId.get(current.id) ?? opaqueId("agent", `${rootPublicId}\0${current.id}`);
    rows.push(usageProjection(agentId, "subtree", "own", current.ownUsage, current.contextUsage));
    rows.push(usageProjection(agentId, "subtree", "inclusive", current.totalUsage, current.contextUsage));
    for (const child of current.children) visit(child);
  };
  visit(node);
  return rows;
}

export function normalizeUsage(
  rootPublicId: string,
  rootAgentId: string,
  childIdToAgentId: ReadonlyMap<string, string>,
  stats?: SessionStats,
  contextTree?: ContextTreeNode,
): DashboardUsage[] {
  const rows: DashboardUsage[] = [];
  if (stats) {
    rows.push(usageProjection(rootAgentId, "session", "inclusive", {
      input: stats.tokens.input,
      output: stats.tokens.output,
      cacheRead: stats.tokens.cacheRead,
      cacheWrite: stats.tokens.cacheWrite,
      total: stats.tokens.total,
      cost: stats.cost,
    }, stats.contextUsage));
  }
  if (contextTree) rows.push(...contextTreeUsage(rootPublicId, rootAgentId, childIdToAgentId, contextTree));
  return rows;
}

export function normalizeSnapshot(
  rootSummary: SessionSummary,
  snapshot: AgentConnectionSnapshot,
  observedAt: string,
  stats?: SessionStats,
  contextTree?: ContextTreeNode,
): { rootPublicId: string; snapshot: DashboardSnapshot } {
  const rootPublicId = opaqueId("root", rootSummary.sessionId);
  const rootAgentId = opaqueId("agent", rootSummary.sessionId);
  const children = normalizeChildren(rootPublicId, rootAgentId, snapshot.children ?? [], observedAt);
  const rootAgent: DashboardAgent = {
    id: rootAgentId,
    sessionId: opaqueId("session", rootSummary.sessionId),
    activeSessionId: rootSummary.activeSessionId ? opaqueId("active", rootSummary.activeSessionId) : undefined,
    depth: 0,
    kind: "root",
    label: "Prime Agent root",
    lifecycle: rootSummary.lifecycle ?? "unknown",
    model: modelProjection(snapshot.state.model),
  };
  const rootStatus: DashboardStatus = {
    agentId: rootAgentId,
    mode: rootWorkMode(snapshot),
    since: observedAt,
    ...(snapshot.state.activeToolNames[0] ? { toolName: snapshot.state.activeToolNames[0] } : {}),
    evidence: {
      source: "daemon",
      confidence: "exact",
      signals: [
        `streaming=${snapshot.state.isStreaming}`,
        `compacting=${snapshot.state.isCompacting}`,
        `bash=${snapshot.state.isBashRunning}`,
        `activeTools=${snapshot.state.activeToolNames.length}`,
      ],
    },
  };
  const tools: DashboardToolRun[] = snapshot.state.activeToolNames.map((name, index) => ({
    id: opaqueId("tool", `${rootPublicId}\0active\0${name}\0${index}`),
    agentId: rootAgentId,
    name,
    phase: "running",
    startedAt: observedAt,
    semanticKind: "other",
    evidence: DAEMON_EXACT,
  }));
  return {
    rootPublicId,
    snapshot: {
      rootAgentId,
      agents: [rootAgent, ...children.agents],
      statuses: [rootStatus, ...children.statuses],
      messages: normalizeMessages(rootPublicId, rootAgentId, snapshot.messages, observedAt),
      tools,
      tasks: normalizeTasks(rootAgentId, snapshot),
      usage: normalizeUsage(rootPublicId, rootAgentId, children.childIdToAgentId, stats, contextTree),
    },
  };
}

function messageFromEvent(rootPublicId: string, rootAgentId: string, event: UnknownRecord, observedAt: string): DashboardMessage | undefined {
  const message = isRecord(event.message) ? event.message : undefined;
  if (!message) return undefined;
  const role = message.role;
  const rawIdentity = typeof message.id === "string" ? message.id : `${String(role)}:${String(message.timestamp)}`;
  return {
    id: opaqueId("message", `${rootPublicId}\0${rawIdentity}`),
    agentId: rootAgentId,
    role: role === "user" || role === "assistant" ? role : role === "toolResult" ? "tool" : "system",
    at: isoTimestamp(message.timestamp, observedAt),
    phase: event.type === "message_end" ? "final" : "partial",
    rawKind: typeof role === "string" ? role : "unknown",
  };
}

function semanticToolKind(name: string): DashboardToolRun["semanticKind"] {
  const lower = name.toLowerCase();
  if (/test|vitest|jest|pytest/.test(lower)) return "test";
  if (/write|edit|patch/.test(lower)) return "code";
  if (/bash|shell|ipython/.test(lower)) return "shell";
  if (/read|search|find|view/.test(lower)) return "read";
  return "other";
}

export function normalizeConnectionEvent(
  rootPublicId: string,
  rootAgentId: string,
  event: AgentConnectionEvent,
  observedAt: string,
): DashboardPayload[] {
  if (event.type === "closed") {
    return [{ type: "session.closed", agentId: rootAgentId, reason: "Prime Agent daemon connection closed" }];
  }
  if (event.type === "session_status") {
    return [];
  }
  if (event.type !== "session_event") return [];
  const sessionEvent = event.event as unknown as UnknownRecord;
  const type = typeof sessionEvent.type === "string" ? sessionEvent.type : "";
  if (type === "message_start" || type === "message_update" || type === "message_end") {
    const message = messageFromEvent(rootPublicId, rootAgentId, sessionEvent, observedAt);
    return message ? [{ type: "message.upsert", message }] : [];
  }
  if (type === "tool_execution_start" || type === "tool_execution_update" || type === "tool_execution_end") {
    const rawToolCallId = typeof sessionEvent.toolCallId === "string" ? sessionEvent.toolCallId : "unknown";
    const name = typeof sessionEvent.toolName === "string" ? sessionEvent.toolName : "tool";
    const isEnd = type === "tool_execution_end";
    const isError = sessionEvent.isError === true;
    const tool: DashboardToolRun = {
      id: opaqueId("tool", `${rootPublicId}\0${rawToolCallId}`),
      agentId: rootAgentId,
      name,
      phase: isEnd ? (isError ? "failed" : "succeeded") : "running",
      ...(type === "tool_execution_start" ? { startedAt: observedAt } : {}),
      ...(isEnd ? { endedAt: observedAt } : {}),
      semanticKind: semanticToolKind(name),
      evidence: DAEMON_EXACT,
    };
    const status: DashboardStatus = {
      agentId: rootAgentId,
      mode: isEnd ? "thinking" : tool.semanticKind === "test" ? "testing" : tool.semanticKind === "code" ? "coding" : "executing",
      since: observedAt,
      toolCallId: tool.id,
      toolName: name,
      evidence: {
        source: isEnd ? "derived" : "daemon",
        confidence: isEnd ? "high" : "exact",
        signals: [`${type}:${name}`],
      },
    };
    return [{ type: "tool.upsert", tool }, { type: "status.upsert", status }];
  }
  const modes: Partial<Record<string, WorkMode>> = {
    compaction_start: "compacting",
    auto_retry_start: "retrying",
    bash_start: "bash",
    bash_end: "thinking",
    agent_start: "thinking",
    agent_end: "idle",
  };
  const mode = modes[type];
  if (mode) {
    return [{
      type: "status.upsert",
      status: {
        agentId: rootAgentId,
        mode,
        since: observedAt,
        evidence: { source: "daemon", confidence: "exact", signals: [type] },
      },
    }];
  }
  return [];
}

export function normalizeRlmChildUpdate(
  rootPublicId: string,
  rootAgentId: string,
  projection: DashboardSnapshot,
  child: AgentConnectionRlmChildAgentSnapshot,
  observedAt: string,
): DashboardPayload[] {
  const id = opaqueId("agent", `${rootPublicId}\0${child.id}`);
  const parentAgentId = child.parentId
    ? opaqueId("agent", `${rootPublicId}\0${child.parentId}`)
    : rootAgentId;
  const parent = projection.agents.find((agent) => agent.id === parentAgentId);
  const existing = projection.agents.find((agent) => agent.id === id);
  const modelParts = child.model?.split("/") ?? [];
  const model = modelParts.length > 1
    ? { provider: modelParts[0], id: modelParts.slice(1).join("/"), selector: child.model }
    : modelParts[0]
      ? { id: modelParts[0], selector: child.model }
      : undefined;
  const agent: DashboardAgent = {
    id,
    activeSessionId: child.activeSessionId ? opaqueId("active", child.activeSessionId) : existing?.activeSessionId,
    rlmChildId: opaqueId("child", `${rootPublicId}\0${child.id}`),
    parentAgentId,
    depth: parent ? parent.depth + 1 : existing?.depth ?? 1,
    kind: "subagent",
    label: existing?.label ?? `Subagent ${projection.agents.filter((item) => item.kind === "subagent").length + 1}`,
    lifecycle: child.status === "done" || child.status === "cancelled" ? "archived" : "live",
    childStatus: child.status,
    model: model ?? existing?.model,
  };
  const status: DashboardStatus = {
    agentId: id,
    mode: childWorkMode(child),
    since: observedAt,
    ...(child.activity?.toolName ? { toolName: child.activity.toolName } : {}),
    evidence: childStatusEvidence(child),
  };
  return [{ type: "agent.upsert", agent }, { type: "status.upsert", status }];
}

function replaceByKey<T>(items: readonly T[], incoming: T, key: (value: T) => string): T[] {
  const target = key(incoming);
  const index = items.findIndex((item) => key(item) === target);
  if (index < 0) return [...items, incoming];
  const next = items.slice();
  next[index] = incoming;
  return next;
}

export function applyDashboardPayload(snapshot: DashboardSnapshot, payload: DashboardPayload): DashboardSnapshot {
  switch (payload.type) {
    case "snapshot.replace":
      return payload.snapshot;
    case "agent.upsert":
      return { ...snapshot, agents: replaceByKey(snapshot.agents, payload.agent, (item) => item.id) };
    case "status.upsert":
      return { ...snapshot, statuses: replaceByKey(snapshot.statuses, payload.status, (item) => item.agentId) };
    case "message.upsert":
      return { ...snapshot, messages: replaceByKey(snapshot.messages, payload.message, (item) => `${item.agentId}\0${item.id}`) };
    case "tool.upsert":
      return { ...snapshot, tools: replaceByKey(snapshot.tools, payload.tool, (item) => `${item.agentId}\0${item.id}`) };
    case "task.upsert":
      return { ...snapshot, tasks: replaceByKey(snapshot.tasks, payload.task, (item) => `${item.agentId}\0${item.id}`) };
    case "usage.upsert":
      return { ...snapshot, usage: replaceByKey(snapshot.usage, payload.usage, (item) => `${item.agentId}\0${item.scope}\0${item.accounting}`) };
    default:
      return snapshot;
  }
}

export function makeEnvelope(
  rootSessionId: string,
  cursor: DashboardCursor,
  payload: DashboardPayload,
  eventSuffix = "event",
): DashboardEnvelope {
  return {
    schema: "prime-dashboard.v1",
    eventId: `${cursor.generation}:${cursor.sequence}:${eventSuffix}`,
    observedAt: new Date().toISOString(),
    rootSessionId,
    cursor,
    source: "daemon",
    payload,
  };
}
