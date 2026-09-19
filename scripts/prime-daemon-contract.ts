import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

import {
  dashboardStatusHistoryKey,
  sameDashboardStatusState,
} from "../app/lib/prime-telemetry.js";

import type { SessionStats } from "../upstream/prime-agent/packages/coding-agent/src/core/session-stats.js";
import type { ContextTreeNode } from "../upstream/prime-agent/packages/coding-agent/src/core/context-tree.js";
import {
  getGlobalHarnessStateDir,
  getLocalHarnessStateDir,
  loadHarnessState,
  mergeHarnessStates,
  type HarnessEntry,
  type HarnessRefinementEvent,
} from "../upstream/prime-agent/packages/coding-agent/src/core/refinement/index.js";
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
  DashboardKnowledgeRecord,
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

function metadataString(metadata: Record<string, unknown>, key: string, fallback: string): string {
  return typeof metadata[key] === "string" && metadata[key] ? metadata[key] as string : fallback;
}

function metadataTags(metadata: Record<string, unknown>, fallback: string[]): string[] {
  const tags = Array.isArray(metadata.tags)
    ? metadata.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  return [...new Set([...tags, ...fallback])];
}

function entryBelongsToRun(entry: HarnessEntry, rootSummary: SessionSummary, observedAt: string): boolean {
  if (entry.scope === "local") return true;
  const sourceAgent = typeof entry.metadata.source_agent === "string" ? entry.metadata.source_agent : "";
  if (rootSummary.sessionName && sourceAgent === rootSummary.sessionName) return true;
  const runStartedAt = Date.parse(rootSummary.created ?? "");
  const createdAt = Date.parse(entry.created_at);
  const observation = Date.parse(observedAt);
  return Number.isFinite(runStartedAt) && Number.isFinite(createdAt) && Number.isFinite(observation)
    && createdAt >= runStartedAt - 1_000
    && createdAt <= observation + 1_000;
}

function harnessEntryKnowledge(entry: HarnessEntry, rootPublicId: string): DashboardKnowledgeRecord | null {
  const types = {
    memory: "Memory",
    skill: "Skill",
    prompt: "Prompt Note",
  } as const;
  if (entry.kind === "subagent") return null;
  const type = types[entry.kind];
  const metadata = entry.metadata;
  return {
    id: `harness:${entry.scope ?? "global"}:${entry.kind}:${entry.id}`,
    type,
    title: entry.title,
    sourceAgent: metadataString(metadata, "source_agent", entry.source),
    sourceRun: metadataString(metadata, "source_run", rootPublicId),
    trigger: metadataString(metadata, "trigger", "Prime continual harness refinement"),
    outcome: metadataString(metadata, "outcome", "Persisted in Prime continual harness"),
    content: entry.content,
    tags: metadataTags(metadata, [entry.path, entry.scope ?? "global", "prime-harness"]),
    version: metadataString(metadata, "policy_version", `v${entry.version}`),
    updatedAt: entry.updated_at,
  };
}

function refinementField(event: HarnessRefinementEvent, prefix: string, fallback: string): string {
  const line = event.changes.find((change) => change.toLowerCase().startsWith(prefix.toLowerCase()));
  return line?.slice(line.indexOf(":") + 1).trim() || fallback;
}

function harnessRefinementKnowledge(event: HarnessRefinementEvent, rootPublicId: string): DashboardKnowledgeRecord {
  return {
    id: `harness:refinement:${event.id}`,
    type: "Refinement",
    title: event.id.replaceAll(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
    sourceAgent: refinementField(event, "Source agent:", "Prime continual harness"),
    sourceRun: refinementField(event, "Source run:", rootPublicId),
    trigger: event.trigger,
    outcome: event.outcome,
    content: [...event.changes, `Evidence: ${event.evidence}`].join("\n"),
    tags: ["refinement", "prime-harness"],
    version: refinementField(event, "Current version:", "v1"),
    updatedAt: event.created_at,
  };
}

export function normalizeHarnessKnowledge(
  rootSummary: SessionSummary,
  snapshot: AgentConnectionSnapshot,
  rootPublicId: string,
  observedAt: string,
): DashboardKnowledgeRecord[] {
  const globalState = loadHarnessState(getGlobalHarnessStateDir(), "global");
  const sessionDir = snapshot.state.sessionDir;
  const sessionId = snapshot.state.sessionId;
  const artifactDir = sessionDir && sessionId
    ? join(dirname(sessionDir), "session-artifacts", sessionId)
    : undefined;
  const localHarnessDir = getLocalHarnessStateDir(artifactDir);
  const localState = localHarnessDir ? loadHarnessState(localHarnessDir, "local") : undefined;
  const merged = mergeHarnessStates(globalState, localState);
  const records: DashboardKnowledgeRecord[] = [];
  for (const entries of Object.values(merged.entries)) {
    for (const entry of Object.values(entries)) {
      if (!entryBelongsToRun(entry, rootSummary, observedAt)) continue;
      const normalized = harnessEntryKnowledge(entry, rootPublicId);
      if (normalized) records.push(normalized);
    }
  }
  const runStartedAt = Date.parse(rootSummary.created ?? "");
  for (const refinement of merged.refinements) {
    const createdAt = Date.parse(refinement.created_at);
    if (!Number.isFinite(runStartedAt) || !Number.isFinite(createdAt) || createdAt < runStartedAt - 1_000) continue;
    records.push(harnessRefinementKnowledge(refinement, rootPublicId));
  }
  return records.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function rootWorkMode(rootSummary: SessionSummary, snapshot: AgentConnectionSnapshot): WorkMode {
  // Prime's session roster owns run-level liveness. AgentConnection snapshots
  // can retain an active tool name after the run has already published its
  // final answer and gone idle; never let that stale detail resurrect work.
  // The roster owns run-level liveness and also publishes compaction directly.
  // Prefer it over a potentially stale attachment state on either edge.
  if (rootSummary.isCompacting) return "compacting";
  if (rootSummary.activity === "idle") return "idle";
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

const ASSIGNMENT_ROLE_NOUN = /\b(?:analyst|architect|auditor|coordinator|curator|developer|engineer|expert|generator|investigator|lead|planner|researcher|reviewer|scientist|searcher|specialist|tester|validator|writer)\b/i;
const ASSIGNMENT_VERB_OPENING = /^(?:analy[sz]e|audit|build|check|compare|create|determine|evaluate|find|implement|investigate|produce|recover|research|review|search|test|validate|verify)\b/i;

function displayCaseRole(value: string): string {
  return value.replace(/\b[a-z][a-z]*/g, (word, offset) => {
    if (offset > 0 && /^(?:a|an|and|for|in|of|or|the|to)$/.test(word)) return word;
    return word.charAt(0).toUpperCase() + word.slice(1);
  });
}

function safeRoleCandidate(value: string): string | undefined {
  let candidate = value
    .replace(/[`*_#]/g, "")
    .replace(/^(?:a|an|the)\s+/i, "")
    .replace(/^(?:(?:non[- ]?terminal|terminal)\s+)+/i, "")
    .replace(/\s+(?:agent|child)$/i, "")
    .replace(/[^-A-Za-z0-9\s/&+]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!candidate || ASSIGNMENT_VERB_OPENING.test(candidate) || !ASSIGNMENT_ROLE_NOUN.test(candidate)) {
    return undefined;
  }
  candidate = displayCaseRole(candidate);
  if (candidate.length > 60) {
    const boundary = candidate.lastIndexOf(" ", 57);
    candidate = `${candidate.slice(0, boundary > 24 ? boundary : 57).trimEnd()}...`;
  }
  return candidate;
}

/**
 * Produce a compact role label from an observable child assignment without
 * forwarding Prime's raw `child.label` (which is the full prompt).
 */
export function deriveAgentNameFromAssignment(assignment: string): string | undefined {
  const compact = assignment.replace(/\s+/g, " ").trim();
  if (!compact) return undefined;

  const explicitRuntimeName = compact.match(
    /^You are (?:the\s+)?(?:exact\s+)?depth[- ]\d+\s+(?:child|branch)\s+named\s+[`'"]?([A-Za-z0-9][A-Za-z0-9-]*)(?:[`'"]|\s|,|\.|$)/i,
  )?.[1];
  if (explicitRuntimeName) return displayCaseRole(explicitRuntimeName);

  const explicitPatterns = [
    /^You are (?:Branch [A-Z0-9-]+\s*\/\s*)?Agent\s+\d+[A-Za-z]?,\s*(.+?)(?=\s+in\s+Branch|\s+\(|\.|$)/i,
    /^Agent\s+\d+[A-Za-z]?:\s*(.+?)(?=\s+in\s+Branch|\s+\(|\.|$)/i,
  ];
  for (const pattern of explicitPatterns) {
    const explicit = compact.match(pattern)?.[1];
    if (!explicit) continue;
    const role = safeRoleCandidate(explicit);
    if (role) return role;
  }

  return undefined;
}

function uniqueAgentLabel(
  preferred: string,
  used: ReadonlySet<string>,
): string {
  if (!used.has(preferred)) return preferred;
  let suffix = 2;
  while (used.has(`${preferred} · ${suffix}`)) suffix += 1;
  return `${preferred} · ${suffix}`;
}

function isGenericSubagentLabel(value: string | undefined): boolean {
  return !value || /^(?:Subagent(?:\s+\d+|\s*\u00b7\s*\d+)?|child agent)$/i.test(value);
}

interface ChildProjection {
  agents: DashboardAgent[];
  statuses: DashboardStatus[];
  tasks: DashboardTask[];
  childIdToAgentId: Map<string, string>;
}

function safeRuntimeSummary(value: string | undefined, maximum = 280): string | undefined {
  if (!value) return undefined;
  const compact = redactCredentialText(value).replace(/\s+/g, " ").trim();
  if (!compact) return undefined;
  return compact.length > maximum ? `${compact.slice(0, maximum - 3).trimEnd()}...` : compact;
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
  const tasks: DashboardTask[] = [];
  const usedLabels = new Set<string>();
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
    const assignmentRole = deriveAgentNameFromAssignment(child.label);
    const sessionRole = safeRoleCandidate(child.sessionName ?? "");
    // Prime's explicit runtime session name is the canonical identity. An
    // assignment-derived label is only a fallback for unnamed/generic workers;
    // otherwise an older task-registry heuristic can silently rename a reused
    // logical role after reconnect or across continual-harness iterations.
    const role = sessionRole ?? assignmentRole;
    const preferredLabel = role ?? `Subagent ${index + 1}`;
    const label = uniqueAgentLabel(preferredLabel, usedLabels);
    const task = safeRuntimeSummary(child.recap) ?? (role ? `${role} assignment` : "Task not yet recapped");
    usedLabels.add(label);
    agents.push({
      id,
      activeSessionId: child.activeSessionId ? opaqueId("active", child.activeSessionId) : undefined,
      rlmChildId: opaqueId("child", `${rootPublicId}\0${child.id}`),
      parentAgentId,
      depth,
      kind: "subagent",
      label,
      role: role ?? "Subagent",
      task,
      sessionName: safeRuntimeSummary(child.sessionName, 120),
      registeredAt: observedAt,
      lastSeenAt: observedAt,
      identitySource: sessionRole ? "session_name" : assignmentRole ? "assignment" : "runtime",
      lifecycle: "unknown",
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
    tasks.push({
      id: opaqueId("task", `${rootPublicId}\0${child.id}`),
      agentId: parentAgentId,
      kind: "rlm_task",
      state: child.status,
      label: task,
      childAgentId: id,
    });
  });
  return { agents, statuses, tasks, childIdToAgentId };
}

const MAX_OUTPUT_CHARS = 48_000;
const SECRET_KEY = /(?:authorization|cookie|password|passwd|secret|token|api[_-]?key|access[_-]?key)/i;

function boundedText(value: string): string {
  return value.length > MAX_OUTPUT_CHARS
    ? `${value.slice(0, MAX_OUTPUT_CHARS)}\n\n[TRUNCATED BY LOCAL TELEMETRY VIEW]`
    : value;
}

function contentText(content: unknown): string | undefined {
  if (typeof content === "string") return content || undefined;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .filter((part): part is UnknownRecord => isRecord(part))
    .map((part) => part.type === "text" && typeof part.text === "string"
      ? part.text
      : part.type === "image"
        ? "[image]"
        : "")
    .join("");
  return text || undefined;
}

function redactCredentialText(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:api[_-]?key|access[_-]?key|password|passwd|secret|token)\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]");
}

function safePayloadText(value: unknown): string {
  try {
    const serialized = JSON.stringify(value, (key, nested) => SECRET_KEY.test(key) ? "[REDACTED]" : nested, 2);
    return boundedText(redactCredentialText(serialized ?? String(value)));
  } catch {
    return "[UNSERIALIZABLE TOOL PAYLOAD]";
  }
}

function normalizeMessageParts(
  rootPublicId: string,
  agentId: string,
  message: unknown,
  observedAt: string,
  phase: DashboardMessage["phase"],
  fallbackIndex = 0,
): DashboardMessage[] {
  const record = isRecord(message) ? message : {};
  const role = record.role;
  const rawIdentity = typeof record.id === "string"
    ? record.id
    : `${String(role)}:${String(record.timestamp ?? fallbackIndex)}`;
  const at = isoTimestamp(record.timestamp, observedAt);
  const create = (
    suffix: string,
    messageRole: DashboardMessage["role"],
    contentKind: NonNullable<DashboardMessage["contentKind"]>,
    text: string,
    label: string,
    sensitivity: NonNullable<DashboardMessage["sensitivity"]>,
  ): DashboardMessage => ({
    id: opaqueId("message", `${rootPublicId}\0${agentId}\0${rawIdentity}\0${suffix}`),
    agentId,
    role: messageRole,
    at,
    phase,
    text: boundedText(text),
    rawKind: suffix,
    contentKind,
    label,
    sensitivity,
  });

  if (role === "user") {
    const text = contentText(record.content);
    return text ? [create("prompt", "user", "prompt", text, "Prompt", "standard")] : [];
  }
  if (role === "toolResult") {
    const text = contentText(record.content);
    if (!text) return [];
    const toolName = typeof record.toolName === "string" ? record.toolName : "tool";
    return [create("tool-result", "tool", "tool_result", text, toolName, "sensitive")];
  }
  if (role === "assistant" && Array.isArray(record.content)) {
    const entries: DashboardMessage[] = [];
    const visible = record.content
      .filter((part): part is UnknownRecord => isRecord(part) && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("");
    if (visible) entries.push(create("assistant-output", "assistant", "assistant_output", visible, "Assistant output", "standard"));
    if (record.content.some((part) => isRecord(part) && part.type === "thinking")) {
      entries.push(create(
        "reasoning-protected",
        "assistant",
        "reasoning_protected",
        "Prime emitted a private reasoning block for this turn. Raw chain-of-thought is protected; inspect the visible answer, tool calls, and results for auditable evidence.",
        "Reasoning",
        "protected",
      ));
    }
    record.content.forEach((part, index) => {
      if (!isRecord(part) || part.type !== "toolCall") return;
      const toolName = typeof part.name === "string" ? part.name : "tool";
      entries.push(create(
        `tool-arguments:${String(part.id ?? index)}`,
        "tool",
        "tool_arguments",
        safePayloadText(part.arguments),
        toolName,
        "sensitive",
      ));
    });
    return entries;
  }

  const text = contentText(record.content);
  return text
    ? [create("agent-event", role === "custom" ? "agent" : "system", role === "custom" ? "agent_event" : "system", text, String(role ?? "System"), "standard")]
    : [];
}

export function normalizeAgentMessages(
  rootPublicId: string,
  agentId: string,
  messages: readonly unknown[],
  observedAt: string,
): DashboardMessage[] {
  return messages.flatMap((message, index) =>
    normalizeMessageParts(rootPublicId, agentId, message, observedAt, "final", index));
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

/** A completed child turn is not evidence that its resident session was retired. */
export function reconcileSessionLifecycles(snapshot: DashboardSnapshot, roster: readonly SessionSummary[], observedAt: string): DashboardSnapshot {
  const live = new Map(roster.filter(r => r.activeSessionId).map(r => [opaqueId("active", r.activeSessionId!), r]));
  return { ...snapshot, agents: snapshot.agents.map(agent => {
    if (!agent.activeSessionId) return agent;
    const entry = live.get(agent.activeSessionId);
    if (entry) return { ...agent, lifecycle: entry.lifecycle, workerState: entry.workerState };
    // New children can arrive after the most recent roster response.
    if (agent.registeredAt && Date.parse(agent.registeredAt) > Date.parse(observedAt)) return agent;
    return { ...agent, lifecycle: "archived" as const };
  }) };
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
    label: safeRuntimeSummary(rootSummary.sessionName, 120) ?? "Prime Agent root",
    role: "Root coordinator",
    task: safeRuntimeSummary(rootSummary.summary) ?? "Root run coordination",
    sessionName: safeRuntimeSummary(rootSummary.sessionName, 120),
    registeredAt: rootSummary.created ?? observedAt,
    lastSeenAt: rootSummary.lastActivityAt ?? rootSummary.modified ?? observedAt,
    identitySource: rootSummary.sessionName ? "session_name" : "root",
    workerState: rootSummary.workerState,
    diagnostics: rootSummary.diagnostics?.slice(0, 20).map((diagnostic) => ({
      severity: diagnostic.type,
      message: safeRuntimeSummary(diagnostic.message, 500) ?? "Runtime diagnostic",
    })),
    lifecycle: rootSummary.lifecycle ?? "unknown",
    model: modelProjection(snapshot.state.model),
  };
  const isAuthoritativelyIdle = rootSummary.activity === "idle";
  const activeToolNames = isAuthoritativelyIdle ? [] : snapshot.state.activeToolNames;
  const rootStatus: DashboardStatus = {
    agentId: rootAgentId,
    mode: rootWorkMode(rootSummary, snapshot),
    since: observedAt,
    ...(activeToolNames[0] ? { toolName: activeToolNames[0] } : {}),
    evidence: {
      source: "daemon",
      confidence: "exact",
      signals: [
        `runActivity=${rootSummary.activity}`,
        `streaming=${snapshot.state.isStreaming}`,
        `compacting=${snapshot.state.isCompacting}`,
        `bash=${snapshot.state.isBashRunning}`,
        `activeTools=${snapshot.state.activeToolNames.length}`,
        ...(isAuthoritativelyIdle && snapshot.state.activeToolNames.length > 0
          ? ["staleActiveToolsSuppressed=true"]
          : []),
      ],
    },
  };
  const tools: DashboardToolRun[] = activeToolNames.map((name, index) => ({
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
      currentAgentIds: [rootAgent, ...children.agents].map((agent) => agent.id),
      historySource: "live_observer",
      agents: [rootAgent, ...children.agents],
      statuses: [rootStatus, ...children.statuses],
      statusHistory: [rootStatus, ...children.statuses],
      messages: normalizeAgentMessages(
        rootPublicId,
        rootAgentId,
        snapshot.streamingMessage ? [...snapshot.messages, snapshot.streamingMessage] : snapshot.messages,
        observedAt,
      ),
      tools,
      knowledge: normalizeHarnessKnowledge(rootSummary, snapshot, rootPublicId, observedAt),
      tasks: [...normalizeTasks(rootAgentId, snapshot), ...children.tasks],
      usage: normalizeUsage(rootPublicId, rootAgentId, children.childIdToAgentId, stats, contextTree),
    },
  };
}

function messagesFromEvent(rootPublicId: string, agentId: string, event: UnknownRecord, observedAt: string): DashboardMessage[] {
  const message = isRecord(event.message) ? event.message : undefined;
  if (!message) return [];
  return normalizeMessageParts(
    rootPublicId,
    agentId,
    message,
    observedAt,
    event.type === "message_end" ? "final" : "partial",
  );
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
    return messagesFromEvent(rootPublicId, rootAgentId, sessionEvent, observedAt)
      .map((message) => ({ type: "message.upsert" as const, message }));
  }
  if (type === "tool_execution_start" || type === "tool_execution_update" || type === "tool_execution_end") {
    const rawToolCallId = typeof sessionEvent.toolCallId === "string" ? sessionEvent.toolCallId : "unknown";
    const name = typeof sessionEvent.toolName === "string" ? sessionEvent.toolName : "tool";
    const isEnd = type === "tool_execution_end";
    const result = isRecord(sessionEvent.result) ? sessionEvent.result : undefined;
    const details = result && isRecord(result.details) ? result.details : undefined;
    const isError = sessionEvent.isError === true || result?.isError === true
      || (name === "ipython" && (details?.status === "error" || details?.status === "aborted"));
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
    const payloadMessage: DashboardMessage | null = type === "tool_execution_start" && sessionEvent.args !== undefined
      ? {
          id: opaqueId("message", `${rootPublicId}\0${rootAgentId}\0${rawToolCallId}\0tool-arguments`),
          agentId: rootAgentId,
          role: "tool",
          at: observedAt,
          phase: "final",
          text: safePayloadText(sessionEvent.args),
          rawKind: "tool-arguments",
          contentKind: "tool_arguments",
          label: name,
          sensitivity: "sensitive",
        }
      : isEnd && sessionEvent.result !== undefined
        ? {
            id: opaqueId("message", `${rootPublicId}\0${rootAgentId}\0${rawToolCallId}\0tool-result`),
            agentId: rootAgentId,
            role: "tool",
            at: observedAt,
            phase: "final",
            text: safePayloadText(sessionEvent.result),
            rawKind: "tool-result",
            contentKind: "tool_result",
            label: name,
            sensitivity: "sensitive",
          }
        : null;
    return [
      ...(payloadMessage ? [{ type: "message.upsert" as const, message: payloadMessage }] : []),
      { type: "tool.upsert", tool },
      { type: "status.upsert", status },
    ];
  }
  const modes: Partial<Record<string, WorkMode>> = {
    compaction_start: "compacting",
    auto_retry_start: "retrying",
    bash_start: "bash",
    bash_end: "thinking",
    agent_start: "thinking",
    agent_end: "idle",
  };
  if (type === "compaction_end") {
    const failed = sessionEvent.errorSeverity === "error" && sessionEvent.willRetry !== true;
    const mode: WorkMode = failed ? "failed" : sessionEvent.willRetry === true ? "retrying" : "thinking";
    return [{
      type: "status.upsert",
      status: {
        agentId: rootAgentId,
        mode,
        since: observedAt,
        evidence: {
          source: "daemon",
          confidence: "exact",
          signals: [
            "compaction_end",
            `aborted=${sessionEvent.aborted === true}`,
            `willRetry=${sessionEvent.willRetry === true}`,
            `severity=${typeof sessionEvent.errorSeverity === "string" ? sessionEvent.errorSeverity : "none"}`,
          ],
        },
      },
    }];
  }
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
  const fallbackLabel = `Subagent ${projection.agents.filter((item) => item.kind === "subagent").length + 1}`;
  const derivedLabel = deriveAgentNameFromAssignment(child.label);
  const sessionRole = safeRoleCandidate(child.sessionName ?? "");
  const role = sessionRole ?? derivedLabel ?? existing?.role;
  const preferredLabel = role ?? existing?.label ?? fallbackLabel;
  const otherLabels = new Set(
    projection.agents
      .filter((item) => item.id !== id)
      .map((item) => item.label),
  );
  const label = existing && !isGenericSubagentLabel(existing.label) && !sessionRole && derivedLabel === undefined
    ? existing.label
    : uniqueAgentLabel(preferredLabel, otherLabels);
  const agent: DashboardAgent = {
    id,
    activeSessionId: child.activeSessionId ? opaqueId("active", child.activeSessionId) : existing?.activeSessionId,
    rlmChildId: opaqueId("child", `${rootPublicId}\0${child.id}`),
    parentAgentId,
    depth: parent ? parent.depth + 1 : existing?.depth ?? 1,
    kind: "subagent",
    label,
    role: role ?? "Subagent",
    task: safeRuntimeSummary(child.recap) ?? existing?.task ?? (role ? `${role} assignment` : "Task not yet recapped"),
    sessionName: safeRuntimeSummary(child.sessionName, 120) ?? existing?.sessionName,
    registeredAt: existing?.registeredAt ?? observedAt,
    lastSeenAt: observedAt,
    identitySource: sessionRole ? "session_name" : derivedLabel ? "assignment" : existing?.identitySource ?? "runtime",
    lifecycle: existing?.lifecycle ?? "unknown",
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
  const task: DashboardTask = {
    id: opaqueId("task", `${rootPublicId}\0${child.id}`),
    agentId: parentAgentId,
    kind: "rlm_task",
    state: child.status,
    label: agent.task ?? agent.role ?? agent.label,
    childAgentId: id,
  };
  return [{ type: "agent.upsert", agent }, { type: "status.upsert", status }, { type: "task.upsert", task }];
}

function replaceByKey<T>(items: readonly T[], incoming: T, key: (value: T) => string): T[] {
  const target = key(incoming);
  const index = items.findIndex((item) => key(item) === target);
  if (index < 0) return [...items, incoming];
  const next = items.slice();
  next[index] = incoming;
  return next;
}

function upsertToolRun(
  tools: readonly DashboardToolRun[],
  incoming: DashboardToolRun,
): DashboardToolRun[] {
  const key = `${incoming.agentId}\0${incoming.id}`;
  const current = tools.find((tool) => `${tool.agentId}\0${tool.id}` === key);
  const currentIsFinal = current?.phase === "succeeded" || current?.phase === "failed";
  const incomingIsPartial = incoming.phase === "queued" || incoming.phase === "running";
  if (currentIsFinal && incomingIsPartial) return tools.slice();
  const merged = current
    ? {
        ...current,
        ...incoming,
        startedAt: incoming.startedAt ?? current.startedAt,
        endedAt: incoming.endedAt ?? current.endedAt,
      }
    : incoming;
  return replaceByKey(tools, merged, (item) => `${item.agentId}\0${item.id}`);
}

export function applyDashboardPayload(snapshot: DashboardSnapshot, payload: DashboardPayload): DashboardSnapshot {
  switch (payload.type) {
    case "snapshot.replace":
      return payload.snapshot;
    case "agent.upsert":
      return { ...snapshot, agents: replaceByKey(snapshot.agents, payload.agent, (item) => item.id) };
    case "status.upsert": {
      const current = snapshot.statuses.find((item) => item.agentId === payload.status.agentId);
      if (sameDashboardStatusState(current, payload.status)) return snapshot;
      const history = replaceByKey(
        snapshot.statusHistory ?? snapshot.statuses,
        payload.status,
        dashboardStatusHistoryKey,
      );
      return {
        ...snapshot,
        statuses: replaceByKey(snapshot.statuses, payload.status, (item) => item.agentId),
        statusHistory: history.length > 50_000 ? history.slice(-50_000) : history,
      };
    }
    case "message.upsert":
      return { ...snapshot, messages: replaceByKey(snapshot.messages, payload.message, (item) => `${item.agentId}\0${item.id}`) };
    case "tool.upsert":
      return { ...snapshot, tools: upsertToolRun(snapshot.tools, payload.tool) };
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
