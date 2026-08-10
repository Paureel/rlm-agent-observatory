export const PRIME_DASHBOARD_SCHEMA = "prime-dashboard.v1" as const;

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export type TruthSource = "daemon" | "derived" | "simulated";
export type Confidence = "exact" | "high" | "heuristic";

export interface DashboardCursor {
  generation: string;
  sequence: number;
}

export interface Evidence {
  source: TruthSource;
  confidence: Confidence;
  signals: string[];
}

export interface DashboardAgent {
  id: string;
  sessionId?: string;
  activeSessionId?: string;
  rlmChildId?: string;
  parentAgentId?: string;
  depth: number;
  kind: "root" | "subagent";
  label: string;
  lifecycle: "draft" | "live" | "archived" | "unknown";
  childStatus?: "queued" | "running" | "done" | "error" | "cancelled";
  model?: { provider?: string; id: string; selector?: string };
}

export type WorkMode =
  | "starting"
  | "idle"
  | "queued"
  | "thinking"
  | "writing"
  | "executing"
  | "coding"
  | "testing"
  | "bash"
  | "waiting_between_tools"
  | "waiting_for_input"
  | "waiting_on_model"
  | "compacting"
  | "retrying"
  | "completed"
  | "failed"
  | "closed";

export interface DashboardStatus {
  agentId: string;
  mode: WorkMode;
  since: string;
  toolCallId?: string;
  toolName?: string;
  evidence: Evidence;
}

export interface DashboardMessage {
  id: string;
  agentId: string;
  role: "user" | "assistant" | "tool" | "system" | "agent";
  at: string;
  phase: "partial" | "final";
  text?: string;
  toolCallIds?: string[];
  fromAgentId?: string;
  toAgentId?: string;
  rawKind: string;
  contentKind?:
    | "prompt"
    | "assistant_output"
    | "reasoning_protected"
    | "tool_arguments"
    | "tool_result"
    | "system"
    | "agent_event";
  label?: string;
  sensitivity?: "standard" | "sensitive" | "protected";
}

export interface DashboardToolRun {
  id: string;
  agentId: string;
  name: string;
  phase: "queued" | "running" | "succeeded" | "failed";
  startedAt?: string;
  endedAt?: string;
  argumentSummary?: string;
  outputSummary?: string;
  hasDiff?: boolean;
  semanticKind: "read" | "code" | "test" | "shell" | "other";
  evidence: Evidence;
}

export type DashboardKnowledgeType = "Memory" | "Skill" | "Prompt Note" | "Refinement";

/** Structured durable knowledge emitted by a Prime knowledge provider. Never inferred from transcript prose. */
export interface DashboardKnowledgeRecord {
  id: string;
  type: DashboardKnowledgeType;
  title: string;
  sourceAgent: string;
  sourceRun: string;
  trigger: string;
  outcome: string;
  content: string;
  tags: string[];
  version: string;
  updatedAt: string;
}

export type DashboardTask =
  | {
      id: string;
      agentId: string;
      kind: "session_action";
      state: "queued" | "preparing" | "committing" | "running" | "done";
      label: string;
    }
  | {
      id: string;
      agentId: string;
      kind: "rlm_task";
      state: "queued" | "running" | "done" | "error" | "cancelled";
      label: string;
      childAgentId?: string;
    }
  | {
      id: string;
      agentId: string;
      kind: "goal";
      state:
        | "idle"
        | "active"
        | "paused"
        | "budget_limited"
        | "complete"
        | "error";
      label: string;
      tokenBudget?: number;
      tokensUsed?: number;
    }
  | {
      id: string;
      agentId: string;
      kind: "turn_verdict";
      state: "needs_input" | "completed";
      label: string;
    };

export interface DashboardUsage {
  agentId: string;
  scope: "response" | "session" | "subtree" | "context";
  accounting: "own" | "inclusive";
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens?: number;
  costUsd?: number;
  contextWindow?: number;
  contextPercent?: number;
}

export interface DashboardSnapshot {
  rootAgentId: string;
  agents: DashboardAgent[];
  statuses: DashboardStatus[];
  /** Durable status transitions observed during this bridge/run lifetime. */
  statusHistory?: DashboardStatus[];
  messages: DashboardMessage[];
  tools: DashboardToolRun[];
  knowledge?: DashboardKnowledgeRecord[];
  tasks: DashboardTask[];
  usage: DashboardUsage[];
}

export type DashboardPayload =
  | {
      type: "snapshot.replace";
      snapshot: DashboardSnapshot;
      reason: "attach" | "resync";
    }
  | { type: "agent.upsert"; agent: DashboardAgent }
  | { type: "status.upsert"; status: DashboardStatus }
  | { type: "message.upsert"; message: DashboardMessage }
  | { type: "tool.upsert"; tool: DashboardToolRun }
  | { type: "task.upsert"; task: DashboardTask }
  | { type: "usage.upsert"; usage: DashboardUsage }
  | { type: "session.closed"; agentId: string; reason?: string }
  | {
      type: "stream.reset";
      reason: "cursor_gap" | "generation_changed" | "slow_consumer";
    };

export interface DashboardEnvelope {
  schema: typeof PRIME_DASHBOARD_SCHEMA;
  eventId: string;
  observedAt: string;
  rootSessionId: string;
  cursor?: DashboardCursor;
  source: TruthSource;
  payload: DashboardPayload;
}

type UnknownRecord = Record<string, unknown>;

const TRUTH_SOURCES = ["daemon", "derived", "simulated"] as const;
const CONFIDENCES = ["exact", "high", "heuristic"] as const;
const WORK_MODES: readonly WorkMode[] = [
  "starting",
  "idle",
  "queued",
  "thinking",
  "writing",
  "executing",
  "coding",
  "testing",
  "bash",
  "waiting_between_tools",
  "waiting_for_input",
  "waiting_on_model",
  "compacting",
  "retrying",
  "completed",
  "failed",
  "closed",
];

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isId(value: unknown): value is string {
  return isString(value) && value.length > 0;
}

function isTimestamp(value: unknown): value is string {
  return isString(value) && value.length > 0 && Number.isFinite(Date.parse(value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && isNonNegativeNumber(value);
}

function isOptional<T>(value: unknown, check: (input: unknown) => input is T): boolean {
  return value === undefined || check(value);
}

function isOneOf<T extends string>(
  value: unknown,
  choices: readonly T[],
): value is T {
  return isString(value) && choices.includes(value as T);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function isCursor(value: unknown): value is DashboardCursor {
  return (
    isRecord(value) &&
    isId(value.generation) &&
    isNonNegativeInteger(value.sequence)
  );
}

function isEvidence(value: unknown): value is Evidence {
  return (
    isRecord(value) &&
    isOneOf(value.source, TRUTH_SOURCES) &&
    isOneOf(value.confidence, CONFIDENCES) &&
    isStringArray(value.signals)
  );
}

function isAgent(value: unknown): value is DashboardAgent {
  if (!isRecord(value)) return false;

  const model = value.model;
  const validModel =
    model === undefined ||
    (isRecord(model) &&
      isId(model.id) &&
      isOptional(model.provider, isString) &&
      isOptional(model.selector, isString));

  return (
    isId(value.id) &&
    isOptional(value.sessionId, isString) &&
    isOptional(value.activeSessionId, isString) &&
    isOptional(value.rlmChildId, isString) &&
    isOptional(value.parentAgentId, isString) &&
    isNonNegativeInteger(value.depth) &&
    isOneOf(value.kind, ["root", "subagent"]) &&
    isString(value.label) &&
    isOneOf(value.lifecycle, ["draft", "live", "archived", "unknown"]) &&
    isOptional(value.childStatus, (input): input is DashboardAgent["childStatus"] =>
      isOneOf(input, ["queued", "running", "done", "error", "cancelled"]),
    ) &&
    validModel
  );
}

function isStatus(value: unknown): value is DashboardStatus {
  return (
    isRecord(value) &&
    isId(value.agentId) &&
    isOneOf(value.mode, WORK_MODES) &&
    isTimestamp(value.since) &&
    isOptional(value.toolCallId, isString) &&
    isOptional(value.toolName, isString) &&
    isEvidence(value.evidence)
  );
}

function isMessage(value: unknown): value is DashboardMessage {
  return (
    isRecord(value) &&
    isId(value.id) &&
    isId(value.agentId) &&
    isOneOf(value.role, ["user", "assistant", "tool", "system", "agent"]) &&
    isTimestamp(value.at) &&
    isOneOf(value.phase, ["partial", "final"]) &&
    isOptional(value.text, isString) &&
    isOptional(value.toolCallIds, isStringArray) &&
    isOptional(value.fromAgentId, isString) &&
    isOptional(value.toAgentId, isString) &&
    isString(value.rawKind) &&
    isOptional(value.contentKind, (input): input is NonNullable<DashboardMessage["contentKind"]> =>
      isOneOf(input, ["prompt", "assistant_output", "reasoning_protected", "tool_arguments", "tool_result", "system", "agent_event"]),
    ) &&
    isOptional(value.label, isString) &&
    isOptional(value.sensitivity, (input): input is NonNullable<DashboardMessage["sensitivity"]> =>
      isOneOf(input, ["standard", "sensitive", "protected"]),
    )
  );
}

function isTool(value: unknown): value is DashboardToolRun {
  return (
    isRecord(value) &&
    isId(value.id) &&
    isId(value.agentId) &&
    isString(value.name) &&
    isOneOf(value.phase, ["queued", "running", "succeeded", "failed"]) &&
    isOptional(value.startedAt, isTimestamp) &&
    isOptional(value.endedAt, isTimestamp) &&
    isOptional(value.argumentSummary, isString) &&
    isOptional(value.outputSummary, isString) &&
    isOptional(value.hasDiff, (input): input is boolean => typeof input === "boolean") &&
    isOneOf(value.semanticKind, ["read", "code", "test", "shell", "other"]) &&
    isEvidence(value.evidence)
  );
}

function isKnowledgeRecord(value: unknown): value is DashboardKnowledgeRecord {
  return (
    isRecord(value) &&
    isId(value.id) &&
    isOneOf(value.type, ["Memory", "Skill", "Prompt Note", "Refinement"]) &&
    isString(value.title) &&
    isString(value.sourceAgent) &&
    isString(value.sourceRun) &&
    isString(value.trigger) &&
    isString(value.outcome) &&
    isString(value.content) &&
    isStringArray(value.tags) &&
    isString(value.version) &&
    isTimestamp(value.updatedAt)
  );
}

function hasTaskBase(value: UnknownRecord): boolean {
  return (
    isId(value.id) &&
    isId(value.agentId) &&
    isString(value.label)
  );
}

function isTask(value: unknown): value is DashboardTask {
  if (!isRecord(value) || !hasTaskBase(value)) return false;

  switch (value.kind) {
    case "session_action":
      return isOneOf(value.state, [
        "queued",
        "preparing",
        "committing",
        "running",
        "done",
      ]);
    case "rlm_task":
      return (
        isOneOf(value.state, ["queued", "running", "done", "error", "cancelled"]) &&
        isOptional(value.childAgentId, isString)
      );
    case "goal":
      return (
        isOneOf(value.state, [
          "idle",
          "active",
          "paused",
          "budget_limited",
          "complete",
          "error",
        ]) &&
        isOptional(value.tokenBudget, isNonNegativeNumber) &&
        isOptional(value.tokensUsed, isNonNegativeNumber)
      );
    case "turn_verdict":
      return isOneOf(value.state, ["needs_input", "completed"]);
    default:
      return false;
  }
}

function isUsage(value: unknown): value is DashboardUsage {
  return (
    isRecord(value) &&
    isId(value.agentId) &&
    isOneOf(value.scope, ["response", "session", "subtree", "context"]) &&
    isOneOf(value.accounting, ["own", "inclusive"]) &&
    isNonNegativeNumber(value.inputTokens) &&
    isNonNegativeNumber(value.outputTokens) &&
    isNonNegativeNumber(value.cacheReadTokens) &&
    isNonNegativeNumber(value.cacheWriteTokens) &&
    isOptional(value.totalTokens, isNonNegativeNumber) &&
    isOptional(value.costUsd, isNonNegativeNumber) &&
    isOptional(value.contextWindow, isNonNegativeNumber) &&
    isOptional(value.contextPercent, isNonNegativeNumber)
  );
}

function hasUniqueKeys<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

export function dashboardAgentKey(agent: Pick<DashboardAgent, "id">): string {
  return agent.id;
}

export function dashboardStatusKey(
  status: Pick<DashboardStatus, "agentId">,
): string {
  return status.agentId;
}

export function dashboardStatusHistoryKey(
  status: Pick<DashboardStatus, "agentId" | "since" | "mode" | "toolCallId" | "toolName">,
): string {
  return [
    status.agentId,
    status.since,
    status.mode,
    status.toolCallId ?? "",
    status.toolName ?? "",
  ].join("\u0000");
}

export function sameDashboardStatusState(
  left: Pick<DashboardStatus, "mode" | "toolCallId" | "toolName"> | undefined,
  right: Pick<DashboardStatus, "mode" | "toolCallId" | "toolName">,
): boolean {
  return Boolean(
    left &&
    left.mode === right.mode &&
    left.toolCallId === right.toolCallId &&
    left.toolName === right.toolName,
  );
}

export function dashboardMessageKey(
  message: Pick<DashboardMessage, "agentId" | "id">,
): string {
  return `${message.agentId}\u0000${message.id}`;
}

export function dashboardToolKey(
  tool: Pick<DashboardToolRun, "agentId" | "id">,
): string {
  return `${tool.agentId}\u0000${tool.id}`;
}

export function dashboardKnowledgeKey(
  record: Pick<DashboardKnowledgeRecord, "id">,
): string {
  return record.id;
}

export function dashboardTaskKey(
  task: Pick<DashboardTask, "agentId" | "id">,
): string {
  return `${task.agentId}\u0000${task.id}`;
}

export function dashboardUsageKey(
  usage: Pick<DashboardUsage, "agentId" | "scope" | "accounting">,
): string {
  return `${usage.agentId}\u0000${usage.scope}\u0000${usage.accounting}`;
}

function isSnapshot(value: unknown): value is DashboardSnapshot {
  if (
    !isRecord(value) ||
    !isId(value.rootAgentId) ||
    !Array.isArray(value.agents) ||
    !value.agents.every(isAgent) ||
    !Array.isArray(value.statuses) ||
    !value.statuses.every(isStatus) ||
    (value.statusHistory !== undefined &&
      (!Array.isArray(value.statusHistory) || !value.statusHistory.every(isStatus))) ||
    !Array.isArray(value.messages) ||
    !value.messages.every(isMessage) ||
    !Array.isArray(value.tools) ||
    !value.tools.every(isTool) ||
    (value.knowledge !== undefined &&
      (!Array.isArray(value.knowledge) || !value.knowledge.every(isKnowledgeRecord))) ||
    !Array.isArray(value.tasks) ||
    !value.tasks.every(isTask) ||
    !Array.isArray(value.usage) ||
    !value.usage.every(isUsage)
  ) {
    return false;
  }

  return (
    value.agents.some((agent) => agent.id === value.rootAgentId) &&
    hasUniqueKeys(value.agents, dashboardAgentKey) &&
    hasUniqueKeys(value.statuses, dashboardStatusKey) &&
    (value.statusHistory === undefined ||
      hasUniqueKeys(value.statusHistory, dashboardStatusHistoryKey)) &&
    hasUniqueKeys(value.messages, dashboardMessageKey) &&
    hasUniqueKeys(value.tools, dashboardToolKey) &&
    (value.knowledge === undefined || hasUniqueKeys(value.knowledge, dashboardKnowledgeKey)) &&
    hasUniqueKeys(value.tasks, dashboardTaskKey) &&
    hasUniqueKeys(value.usage, dashboardUsageKey)
  );
}

function isPayload(value: unknown): value is DashboardPayload {
  if (!isRecord(value)) return false;

  switch (value.type) {
    case "snapshot.replace":
      return (
        isSnapshot(value.snapshot) &&
        isOneOf(value.reason, ["attach", "resync"])
      );
    case "agent.upsert":
      return isAgent(value.agent);
    case "status.upsert":
      return isStatus(value.status);
    case "message.upsert":
      return isMessage(value.message);
    case "tool.upsert":
      return isTool(value.tool);
    case "task.upsert":
      return isTask(value.task);
    case "usage.upsert":
      return isUsage(value.usage);
    case "session.closed":
      return isId(value.agentId) && isOptional(value.reason, isString);
    case "stream.reset":
      return isOneOf(value.reason, [
        "cursor_gap",
        "generation_changed",
        "slow_consumer",
      ]);
    default:
      return false;
  }
}

function payloadEvidence(payload: DashboardPayload): Evidence[] {
  switch (payload.type) {
    case "snapshot.replace":
      return [
        ...(payload.snapshot.statusHistory ?? payload.snapshot.statuses),
        ...payload.snapshot.tools,
      ].map(
        (item) => item.evidence,
      );
    case "status.upsert":
      return [payload.status.evidence];
    case "tool.upsert":
      return [payload.tool.evidence];
    default:
      return [];
  }
}

function envelopeProblem(value: unknown): string | null {
  if (!isRecord(value)) return "Envelope must be an object.";
  if (value.schema !== PRIME_DASHBOARD_SCHEMA) {
    return `Unsupported telemetry schema; expected ${PRIME_DASHBOARD_SCHEMA}.`;
  }
  if (!isId(value.eventId)) return "Envelope eventId must be non-empty.";
  if (!isTimestamp(value.observedAt)) return "Envelope observedAt must be an ISO timestamp.";
  if (!isId(value.rootSessionId)) {
    return "Envelope rootSessionId must be non-empty.";
  }
  if (!isOneOf(value.source, TRUTH_SOURCES)) return "Envelope source is invalid.";
  if (!isOptional(value.cursor, isCursor)) return "Envelope cursor is invalid.";
  if (!isPayload(value.payload)) return "Envelope payload is invalid.";

  if (value.source === "daemon" && value.cursor === undefined) {
    return "Daemon telemetry must carry a cursor.";
  }
  if (value.source === "simulated" && value.cursor !== undefined) {
    return "Simulated telemetry cannot carry a daemon cursor.";
  }

  const evidence = payloadEvidence(value.payload);
  if (
    value.source === "simulated"
      ? evidence.some((item) => item.source !== "simulated")
      : evidence.some((item) => item.source === "simulated")
  ) {
    return "Simulated evidence cannot be mixed with daemon or derived telemetry.";
  }

  return null;
}

export interface DashboardEnvelopeDecodeSuccess {
  ok: true;
  value: DashboardEnvelope;
}

export interface DashboardEnvelopeDecodeFailure {
  ok: false;
  error: string;
}

export type DashboardEnvelopeDecodeResult =
  | DashboardEnvelopeDecodeSuccess
  | DashboardEnvelopeDecodeFailure;

export function decodeDashboardEnvelope(value: unknown): DashboardEnvelopeDecodeResult {
  const error = envelopeProblem(value);
  return error
    ? { ok: false, error }
    : { ok: true, value: value as DashboardEnvelope };
}

export function parseDashboardEnvelopeJson(text: string): DashboardEnvelopeDecodeResult {
  try {
    return decodeDashboardEnvelope(JSON.parse(text) as unknown);
  } catch {
    return { ok: false, error: "Telemetry event is not valid JSON." };
  }
}

export function isDashboardEnvelope(value: unknown): value is DashboardEnvelope {
  return envelopeProblem(value) === null;
}

export const validateDashboardEnvelope = isDashboardEnvelope;

export type PrimeTelemetrySync =
  | "empty"
  | "ready"
  | "resync_required"
  | "closed";

export type PrimeTelemetryIssueCode =
  | "invalid_envelope"
  | "snapshot_required"
  | "root_session_changed"
  | "source_mismatch"
  | "generation_changed"
  | "cursor_gap"
  | "stream_reset";

export interface PrimeTelemetryIssue {
  code: PrimeTelemetryIssueCode;
  message: string;
  eventId?: string;
  observedAt?: string;
  expectedCursor?: DashboardCursor;
  receivedCursor?: DashboardCursor;
}

export interface PrimeTelemetryState {
  snapshot: DashboardSnapshot | null;
  rootSessionId?: string;
  cursor?: DashboardCursor;
  projectionSource?: TruthSource;
  sync: PrimeTelemetrySync;
  lastEventId?: string;
  lastObservedAt?: string;
  lastSource?: TruthSource;
  issue?: PrimeTelemetryIssue;
  recentEventIds: string[];
}

export const PRIME_TELEMETRY_EVENT_ID_LIMIT = 256;

export function createPrimeTelemetryState(): PrimeTelemetryState {
  return {
    snapshot: null,
    sync: "empty",
    recentEventIds: [],
  };
}

function appendEventId(ids: readonly string[], eventId: string): string[] {
  if (ids.includes(eventId)) return ids.slice();
  return [...ids, eventId].slice(-PRIME_TELEMETRY_EVENT_ID_LIMIT);
}

function issueState(
  state: PrimeTelemetryState,
  envelope: DashboardEnvelope,
  issue: PrimeTelemetryIssue,
  resync: boolean,
): PrimeTelemetryState {
  return {
    ...state,
    sync: resync ? "resync_required" : state.sync,
    lastEventId: envelope.eventId,
    lastObservedAt: envelope.observedAt,
    lastSource: envelope.source,
    issue,
    recentEventIds: appendEventId(state.recentEventIds, envelope.eventId),
  };
}

function replaceByKey<T>(
  items: readonly T[],
  incoming: T,
  key: (item: T) => string,
): T[] {
  const incomingKey = key(incoming);
  const index = items.findIndex((item) => key(item) === incomingKey);
  if (index < 0) return [...items, incoming];
  if (items[index] === incoming) return items.slice();

  const next = items.slice();
  next[index] = incoming;
  return next;
}

function upsertMessage(
  messages: readonly DashboardMessage[],
  incoming: DashboardMessage,
): DashboardMessage[] {
  const key = dashboardMessageKey(incoming);
  const current = messages.find((message) => dashboardMessageKey(message) === key);
  if (current?.phase === "final" && incoming.phase === "partial") {
    return messages.slice();
  }
  return replaceByKey(messages, incoming, dashboardMessageKey);
}

function upsertTool(
  tools: readonly DashboardToolRun[],
  incoming: DashboardToolRun,
): DashboardToolRun[] {
  const key = dashboardToolKey(incoming);
  const current = tools.find((tool) => dashboardToolKey(tool) === key);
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
  return replaceByKey(tools, merged, dashboardToolKey);
}

const RETAINED_STATUS_OBSERVATIONS = 50_000;

function upsertStatusHistory(
  history: readonly DashboardStatus[] | undefined,
  incoming: DashboardStatus,
): DashboardStatus[] {
  const next = replaceByKey(
    history ?? [],
    incoming,
    dashboardStatusHistoryKey,
  );
  return next.length > RETAINED_STATUS_OBSERVATIONS
    ? next.slice(-RETAINED_STATUS_OBSERVATIONS)
    : next;
}

/** Preserve run history across same-run daemon replacement snapshots. */
export function mergeDashboardSnapshotHistory(
  previous: DashboardSnapshot,
  incoming: DashboardSnapshot,
): DashboardSnapshot {
  const stabilizedStatuses = incoming.statuses.map((status) => {
    const existing = previous.statuses.find((item) => item.agentId === status.agentId);
    return sameDashboardStatusState(existing, status) ? existing! : status;
  });
  const incomingCurrentByAgent = new Map(
    incoming.statuses.map((status) => [status.agentId, status]),
  );
  const stabilizedByAgent = new Map(
    stabilizedStatuses.map((status) => [status.agentId, status]),
  );

  let statusHistory = (previous.statusHistory ?? previous.statuses).slice();
  for (const observation of incoming.statusHistory ?? incoming.statuses) {
    const incomingCurrent = incomingCurrentByAgent.get(observation.agentId);
    const stabilized = stabilizedByAgent.get(observation.agentId);
    const isReplacementBootstrap = Boolean(
      incomingCurrent &&
      stabilized &&
      dashboardStatusHistoryKey(observation) === dashboardStatusHistoryKey(incomingCurrent) &&
      stabilized !== incomingCurrent,
    );
    statusHistory = upsertStatusHistory(
      statusHistory,
      isReplacementBootstrap ? stabilized! : observation,
    );
  }
  for (const status of stabilizedStatuses) {
    statusHistory = upsertStatusHistory(statusHistory, status);
  }

  let agents = previous.agents.slice();
  for (const agent of incoming.agents) {
    agents = replaceByKey(agents, agent, dashboardAgentKey);
  }
  let messages = previous.messages.slice();
  for (const message of incoming.messages) messages = upsertMessage(messages, message);
  // A replacement snapshot is the authoritative set of currently open tool
  // calls. Drop a prior queued/running observation when it disappears instead
  // of carrying stale work forward forever. Completed tool history remains.
  const incomingToolKeys = new Set(incoming.tools.map(dashboardToolKey));
  let tools = previous.tools.filter((tool) =>
    incomingToolKeys.has(dashboardToolKey(tool)) ||
    (tool.phase !== "queued" && tool.phase !== "running")
  );
  for (const tool of incoming.tools) tools = upsertTool(tools, tool);
  return {
    ...incoming,
    agents,
    statuses: stabilizedStatuses,
    statusHistory,
    messages,
    tools,
    // Prime's harness snapshot is the complete durable registry for this run.
    // Replace it atomically when present so real deletes/supersessions are not
    // resurrected by the telemetry history merger.
    knowledge: incoming.knowledge ?? previous.knowledge,
  };
}

function payloadSnapshot(
  snapshot: DashboardSnapshot,
  payload: Exclude<DashboardPayload, { type: "snapshot.replace" }>,
  envelope: DashboardEnvelope,
): DashboardSnapshot {
  switch (payload.type) {
    case "agent.upsert":
      return {
        ...snapshot,
        agents: replaceByKey(snapshot.agents, payload.agent, dashboardAgentKey),
      };
    case "status.upsert":
      if (
        sameDashboardStatusState(
          snapshot.statuses.find((status) => status.agentId === payload.status.agentId),
          payload.status,
        )
      ) {
        return snapshot;
      }
      return {
        ...snapshot,
        statuses: replaceByKey(snapshot.statuses, payload.status, dashboardStatusKey),
        statusHistory: upsertStatusHistory(snapshot.statusHistory ?? snapshot.statuses, payload.status),
      };
    case "message.upsert":
      return {
        ...snapshot,
        messages: upsertMessage(snapshot.messages, payload.message),
      };
    case "tool.upsert":
      return {
        ...snapshot,
        tools: upsertTool(snapshot.tools, payload.tool),
      };
    case "task.upsert":
      return {
        ...snapshot,
        tasks: replaceByKey(snapshot.tasks, payload.task, dashboardTaskKey),
      };
    case "usage.upsert":
      return {
        ...snapshot,
        usage: replaceByKey(snapshot.usage, payload.usage, dashboardUsageKey),
      };
    case "session.closed": {
      const status: DashboardStatus = {
        agentId: payload.agentId,
        mode: "closed",
        since: envelope.observedAt,
        evidence: {
          source: envelope.source,
          confidence: "exact",
          signals: ["session.closed"],
        },
      };
      return {
        ...snapshot,
        statuses: replaceByKey(snapshot.statuses, status, dashboardStatusKey),
        statusHistory: upsertStatusHistory(snapshot.statusHistory ?? snapshot.statuses, status),
      };
    }
    case "stream.reset":
      return snapshot;
  }
}

function cursorIssue(
  current: DashboardCursor | undefined,
  received: DashboardCursor,
): PrimeTelemetryIssue | null | "stale" {
  if (!current) return null;
  if (received.generation !== current.generation) {
    return {
      code: "generation_changed",
      message: "Telemetry cursor generation changed; a replacement snapshot is required.",
      expectedCursor: {
        generation: current.generation,
        sequence: current.sequence + 1,
      },
      receivedCursor: received,
    };
  }
  if (received.sequence <= current.sequence) return "stale";
  if (received.sequence !== current.sequence + 1) {
    return {
      code: "cursor_gap",
      message: "Telemetry cursor sequence is not contiguous; a replacement snapshot is required.",
      expectedCursor: {
        generation: current.generation,
        sequence: current.sequence + 1,
      },
      receivedCursor: received,
    };
  }
  return null;
}

export function reducePrimeTelemetry(
  state: PrimeTelemetryState,
  input: unknown,
): PrimeTelemetryState {
  const decoded = decodeDashboardEnvelope(input);
  if (!decoded.ok) {
    return {
      ...state,
      issue: {
        code: "invalid_envelope",
        message: decoded.error,
      },
    };
  }

  const envelope = decoded.value;
  if (state.recentEventIds.includes(envelope.eventId)) return state;

  if (envelope.payload.type === "snapshot.replace") {
    const sameRun = Boolean(
      state.snapshot &&
      state.rootSessionId === envelope.rootSessionId &&
      state.projectionSource === envelope.source,
    );
    return {
      snapshot: sameRun
        ? mergeDashboardSnapshotHistory(state.snapshot!, envelope.payload.snapshot)
        : envelope.payload.snapshot,
      rootSessionId: envelope.rootSessionId,
      cursor: envelope.cursor,
      projectionSource: envelope.source,
      sync: "ready",
      lastEventId: envelope.eventId,
      lastObservedAt: envelope.observedAt,
      lastSource: envelope.source,
      recentEventIds: [envelope.eventId],
    };
  }

  if (!state.snapshot || !state.rootSessionId || !state.projectionSource) {
    return issueState(
      state,
      envelope,
      {
        code: "snapshot_required",
        message: "A replacement snapshot is required before telemetry deltas.",
        eventId: envelope.eventId,
        observedAt: envelope.observedAt,
      },
      envelope.source !== "simulated",
    );
  }

  if (state.sync === "resync_required" || state.sync === "closed") return state;

  if (envelope.rootSessionId !== state.rootSessionId) {
    return issueState(
      state,
      envelope,
      {
        code: "root_session_changed",
        message: "Root session changed without a replacement snapshot.",
        eventId: envelope.eventId,
        observedAt: envelope.observedAt,
      },
      true,
    );
  }

  const simulationMismatch =
    (envelope.source === "simulated") !==
    (state.projectionSource === "simulated");
  const daemonMismatch =
    envelope.source === "daemon" && state.projectionSource !== "daemon";
  if (simulationMismatch || daemonMismatch) {
    return issueState(
      state,
      envelope,
      {
        code: "source_mismatch",
        message: "Telemetry sources cannot be merged without a replacement snapshot.",
        eventId: envelope.eventId,
        observedAt: envelope.observedAt,
      },
      envelope.source === "daemon",
    );
  }

  if (envelope.cursor) {
    const problem = cursorIssue(state.cursor, envelope.cursor);
    if (problem === "stale") return state;
    if (problem) {
      return issueState(
        state,
        envelope,
        {
          ...problem,
          eventId: envelope.eventId,
          observedAt: envelope.observedAt,
        },
        true,
      );
    }
  }

  if (envelope.payload.type === "stream.reset") {
    return issueState(
      state,
      envelope,
      {
        code: "stream_reset",
        message: `The adapter requested a resync (${envelope.payload.reason}).`,
        eventId: envelope.eventId,
        observedAt: envelope.observedAt,
        receivedCursor: envelope.cursor,
      },
      true,
    );
  }

  const snapshot = payloadSnapshot(state.snapshot, envelope.payload, envelope);
  const rootClosed =
    envelope.payload.type === "session.closed" &&
    envelope.payload.agentId === snapshot.rootAgentId;

  return {
    ...state,
    snapshot,
    cursor: envelope.cursor ?? state.cursor,
    sync: rootClosed ? "closed" : "ready",
    lastEventId: envelope.eventId,
    lastObservedAt: envelope.observedAt,
    lastSource: envelope.source,
    issue: undefined,
    recentEventIds: appendEventId(state.recentEventIds, envelope.eventId),
  };
}

export function reducePrimeTelemetryEnvelopes(
  inputs: readonly unknown[],
  initialState: PrimeTelemetryState = createPrimeTelemetryState(),
): PrimeTelemetryState {
  return inputs.reduce(reducePrimeTelemetry, initialState);
}

export type PrimeTelemetryAction =
  | { type: "ingest"; envelope: unknown }
  | { type: "reset" };

export function primeTelemetryReducer(
  state: PrimeTelemetryState,
  action: PrimeTelemetryAction,
): PrimeTelemetryState {
  return action.type === "reset"
    ? createPrimeTelemetryState()
    : reducePrimeTelemetry(state, action.envelope);
}
