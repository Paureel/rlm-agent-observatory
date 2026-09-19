import type {
  Confidence,
  DashboardAgent,
  DashboardCursor,
  DashboardMessage,
  DashboardSnapshot,
  DashboardTask,
  DashboardToolRun,
  DashboardUsage,
  PrimeTelemetryState,
  TruthSource,
  WorkMode,
} from "./prime-telemetry";
import { dashboardStatusHistoryKey } from "./prime-telemetry";

export type ProjectionProvenance = TruthSource | "unknown";
export type ProjectionTimeKnowledge = "exact" | "open" | "unknown";

export interface ProjectionTime {
  knowledge: ProjectionTimeKnowledge;
  iso: string | null;
  epochMs: number | null;
}

export interface TelemetryProjectionContext {
  rootSessionId?: string | null;
  cursor?: DashboardCursor | null;
  source?: ProjectionProvenance;
  observedAt?: string | null;
}

export interface TelemetryProjectionMetadata {
  rootAgentId: string;
  rootAgentKey: string;
  rootSessionId: string | null;
  cursor: DashboardCursor | null;
  source: ProjectionProvenance;
  observedAt: ProjectionTime;
}

export interface TelemetryModelIdentity {
  provider: string | null;
  id: string;
  selector: string | null;
}

export interface TelemetryAgentIdentity {
  agentId: string;
  sessionId: string | null;
  activeSessionId: string | null;
  rlmChildId: string | null;
}

export interface TelemetryUsageObservation {
  key: string;
  agentId: string;
  scope: DashboardUsage["scope"];
  accounting: DashboardUsage["accounting"];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number | null;
  costUsd: number | null;
  contextWindow: number | null;
  contextPercent: number | null;
}

export interface TelemetryAgentCurrentStatus {
  key: string | null;
  mode: WorkMode | "unknown";
  since: ProjectionTime;
  toolCallId: string | null;
  toolKey: string | null;
  evidenceKeys: string[];
}

export interface TelemetryAgentNode {
  key: string;
  id: string;
  identity: TelemetryAgentIdentity;
  parentAgentId: string | null;
  parentKey: string | null;
  parentKnowledge: "root" | "explicit" | "unknown";
  childAgentIds: string[];
  childKeys: string[];
  depth: number;
  kind: DashboardAgent["kind"];
  label: string;
  role: string | null;
  task: string | null;
  sessionName: string | null;
  registeredAt: ProjectionTime;
  lastSeenAt: ProjectionTime;
  identitySource: DashboardAgent["identitySource"] | "unknown";
  workerState: DashboardAgent["workerState"] | "unknown";
  lifecycle: DashboardAgent["lifecycle"];
  childStatus: NonNullable<DashboardAgent["childStatus"]> | "unknown";
  model: TelemetryModelIdentity | null;
  currentStatus: TelemetryAgentCurrentStatus;
  messageKeys: string[];
  toolKeys: string[];
  taskKeys: string[];
  usage: TelemetryUsageObservation[];
  evidenceKeys: string[];
}

export type TelemetryTimelineSpanKind = "status" | "tool" | "task";
export type TelemetryTimelineState = WorkMode | DashboardToolRun["phase"];
export type TelemetryTemporalState =
  | "exact"
  | "open"
  | "partial"
  | "invalid_order"
  | "unknown";

export interface TelemetryTimelineSpan {
  key: string;
  kind: TelemetryTimelineSpanKind;
  agentId: string;
  agentKey: string;
  sourceKey: string;
  sourceId: string;
  label: string | null;
  state: TelemetryTimelineState;
  semanticKind: DashboardToolRun["semanticKind"] | null;
  start: ProjectionTime;
  end: ProjectionTime;
  durationMs: number | null;
  temporalState: TelemetryTemporalState;
  evidenceKeys: string[];
  /** Distinguish actual tool transitions when summarizing repeated status observations. */
  statusDetail?: string;
  observationCount?: number;
}

interface TelemetryActivityEventBase {
  key: string;
  agentId: string;
  agentKey: string;
  sourceKey: string;
  sourceId: string;
  at: ProjectionTime;
  evidenceKeys: string[];
}

export interface TelemetryStatusActivityEvent extends TelemetryActivityEventBase {
  kind: "status_since";
  mode: WorkMode;
  toolCallId: string | null;
}

export interface TelemetryMessageActivityEvent extends TelemetryActivityEventBase {
  kind: "message";
  role: DashboardMessage["role"];
  phase: DashboardMessage["phase"];
  text: string | null;
  rawKind: string;
  toolCallIds: string[];
  fromAgentId: string | null;
  toAgentId: string | null;
}

export interface TelemetryToolActivityEvent extends TelemetryActivityEventBase {
  kind: "tool_started" | "tool_finished" | "tool_observed";
  name: string;
  phase: DashboardToolRun["phase"];
  semanticKind: DashboardToolRun["semanticKind"];
  argumentSummary: string | null;
  outputSummary: string | null;
  hasDiff: boolean | null;
}

export interface TelemetryTaskActivityEvent extends TelemetryActivityEventBase {
  kind: "task_observed";
  taskKind: DashboardTask["kind"];
  taskState: DashboardTask["state"];
  label: string;
  childAgentId: string | null;
  tokenBudget: number | null;
  tokensUsed: number | null;
}

export type TelemetryActivityEvent =
  | TelemetryStatusActivityEvent
  | TelemetryMessageActivityEvent
  | TelemetryToolActivityEvent
  | TelemetryTaskActivityEvent;

export type TelemetryEntityKind =
  | "agent"
  | "status"
  | "message"
  | "tool"
  | "task";

export interface TelemetryEntityReference {
  kind: TelemetryEntityKind;
  key: string;
  id: string;
  agentId: string | null;
}

export type TelemetryEvidenceRelation =
  | "declared_evidence"
  | "parent_reference"
  | "status_tool_reference"
  | "message_tool_reference"
  | "message_from_agent_reference"
  | "message_to_agent_reference"
  | "task_child_agent_reference";

export interface TelemetryCausalEvidenceRecord {
  key: string;
  relation: TelemetryEvidenceRelation;
  subject: TelemetryEntityReference;
  object: TelemetryEntityReference | null;
  objectResolved: boolean | null;
  source: ProjectionProvenance;
  confidence: Confidence | "unknown";
  observedAt: ProjectionTime;
  field: string | null;
  signals: string[];
}

export interface TelemetryProjection {
  metadata: TelemetryProjectionMetadata;
  agentNodes: TelemetryAgentNode[];
  timelineSpans: TelemetryTimelineSpan[];
  activityEvents: TelemetryActivityEvent[];
  causalEvidence: TelemetryCausalEvidenceRecord[];
}

function keyPart(value: string): string {
  return encodeURIComponent(value);
}

export function telemetryAgentKey(agentId: string): string {
  return `agent:${keyPart(agentId)}`;
}

export function telemetryStatusKey(agentId: string): string {
  return `status:${keyPart(agentId)}`;
}

export function telemetryMessageKey(agentId: string, messageId: string): string {
  return `message:${keyPart(agentId)}:${keyPart(messageId)}`;
}

export function telemetryToolKey(agentId: string, toolId: string): string {
  return `tool:${keyPart(agentId)}:${keyPart(toolId)}`;
}

export function telemetryTaskKey(agentId: string, taskId: string): string {
  return `task:${keyPart(agentId)}:${keyPart(taskId)}`;
}

export function telemetryUsageKey(usage: Pick<DashboardUsage, "agentId" | "scope" | "accounting">): string {
  return `usage:${keyPart(usage.agentId)}:${usage.scope}:${usage.accounting}`;
}

export function exactProjectionTime(value: string | null | undefined): ProjectionTime {
  if (!value) return unknownProjectionTime();
  const epochMs = Date.parse(value);
  return Number.isFinite(epochMs)
    ? { knowledge: "exact", iso: value, epochMs }
    : unknownProjectionTime();
}

export function unknownProjectionTime(): ProjectionTime {
  return { knowledge: "unknown", iso: null, epochMs: null };
}

export function openProjectionTime(): ProjectionTime {
  return { knowledge: "open", iso: null, epochMs: null };
}

export function isExactProjectionTime(
  time: ProjectionTime,
): time is ProjectionTime & { knowledge: "exact"; iso: string; epochMs: number } {
  return time.knowledge === "exact";
}

function entityReference(
  kind: TelemetryEntityKind,
  id: string,
  agentId: string | null,
): TelemetryEntityReference {
  switch (kind) {
    case "agent":
      return { kind, id, agentId: id, key: telemetryAgentKey(id) };
    case "status":
      return { kind, id, agentId, key: telemetryStatusKey(id) };
    case "message":
      return { kind, id, agentId, key: telemetryMessageKey(agentId ?? "unknown", id) };
    case "tool":
      return { kind, id, agentId, key: telemetryToolKey(agentId ?? "unknown", id) };
    case "task":
      return { kind, id, agentId, key: telemetryTaskKey(agentId ?? "unknown", id) };
  }
}

function evidenceKey(
  relation: TelemetryEvidenceRelation,
  subject: TelemetryEntityReference,
  object: TelemetryEntityReference | null,
): string {
  return `evidence:${relation}:${keyPart(subject.key)}:${object ? keyPart(object.key) : "none"}`;
}

function activityKey(sourceKey: string, kind: TelemetryActivityEvent["kind"]): string {
  return `activity:${kind}:${keyPart(sourceKey)}`;
}

function spanKey(sourceKey: string): string {
  return `span:${keyPart(sourceKey)}`;
}

function normalizeUsage(usage: DashboardUsage): TelemetryUsageObservation {
  return {
    key: telemetryUsageKey(usage),
    agentId: usage.agentId,
    scope: usage.scope,
    accounting: usage.accounting,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    totalTokens: usage.totalTokens ?? null,
    costUsd: usage.costUsd ?? null,
    contextWindow: usage.contextWindow ?? null,
    contextPercent: usage.contextPercent ?? null,
  };
}

function timelineTimes(
  start: ProjectionTime,
  end: ProjectionTime,
): Pick<TelemetryTimelineSpan, "durationMs" | "temporalState"> {
  if (isExactProjectionTime(start) && isExactProjectionTime(end)) {
    if (end.epochMs < start.epochMs) {
      return { durationMs: null, temporalState: "invalid_order" };
    }
    return {
      durationMs: end.epochMs - start.epochMs,
      temporalState: "exact",
    };
  }
  if (end.knowledge === "open") {
    return {
      durationMs: null,
      temporalState: isExactProjectionTime(start) ? "open" : "partial",
    };
  }
  if (isExactProjectionTime(start) || isExactProjectionTime(end)) {
    return { durationMs: null, temporalState: "partial" };
  }
  return { durationMs: null, temporalState: "unknown" };
}

function sortByTimeThenKey<T extends { at: ProjectionTime; key: string }>(
  left: T,
  right: T,
): number {
  const leftTime = left.at.epochMs;
  const rightTime = right.at.epochMs;
  if (leftTime !== null && rightTime !== null && leftTime !== rightTime) {
    return leftTime - rightTime;
  }
  if (leftTime !== null) return -1;
  if (rightTime !== null) return 1;
  return left.key.localeCompare(right.key);
}

function sortSpan(left: TelemetryTimelineSpan, right: TelemetryTimelineSpan): number {
  const leftTime = left.start.epochMs;
  const rightTime = right.start.epochMs;
  if (leftTime !== null && rightTime !== null && leftTime !== rightTime) {
    return leftTime - rightTime;
  }
  if (leftTime !== null) return -1;
  if (rightTime !== null) return 1;
  return left.key.localeCompare(right.key);
}

function statusObservationId(status: DashboardSnapshot["statuses"][number]): string {
  return [
    status.agentId,
    status.since,
    status.mode,
    status.toolCallId ?? status.toolName ?? "state",
  ].join(":");
}

export function projectDashboardSnapshot(
  snapshot: DashboardSnapshot,
  context: TelemetryProjectionContext = {},
): TelemetryProjection {
  const observedAt = exactProjectionTime(context.observedAt);
  const metadata: TelemetryProjectionMetadata = {
    rootAgentId: snapshot.rootAgentId,
    rootAgentKey: telemetryAgentKey(snapshot.rootAgentId),
    rootSessionId: context.rootSessionId ?? null,
    cursor: context.cursor
      ? {
          generation: context.cursor.generation,
          sequence: context.cursor.sequence,
        }
      : null,
    source: context.source ?? "unknown",
    observedAt,
  };

  const agentIds = new Set(snapshot.agents.map((agent) => agent.id));
  const statusObservationsByKey = new Map(
    (snapshot.statusHistory ?? []).map((status) => [dashboardStatusHistoryKey(status), status]),
  );
  for (const status of snapshot.statuses) {
    statusObservationsByKey.set(dashboardStatusHistoryKey(status), status);
  }
  const statusObservations = [...statusObservationsByKey.values()].sort((left, right) => {
    const agentOrder = left.agentId.localeCompare(right.agentId);
    if (agentOrder !== 0) return agentOrder;
    const timeOrder = Date.parse(left.since) - Date.parse(right.since);
    return timeOrder || dashboardStatusHistoryKey(left).localeCompare(dashboardStatusHistoryKey(right));
  });
  const toolKeys = new Set(
    snapshot.tools.map((tool) => telemetryToolKey(tool.agentId, tool.id)),
  );
  const evidence = new Map<string, TelemetryCausalEvidenceRecord>();

  const addEvidence = (
    relation: TelemetryEvidenceRelation,
    subject: TelemetryEntityReference,
    object: TelemetryEntityReference | null,
    record: Omit<
      TelemetryCausalEvidenceRecord,
      "key" | "relation" | "subject" | "object"
    >,
  ) => {
    const key = evidenceKey(relation, subject, object);
    if (evidence.has(key)) return;
    evidence.set(key, { key, relation, subject, object, ...record });
  };

  for (const agent of snapshot.agents) {
    if (!agent.parentAgentId) continue;
    const subject = entityReference("agent", agent.id, agent.id);
    const object = entityReference("agent", agent.parentAgentId, agent.parentAgentId);
    addEvidence("parent_reference", subject, object, {
      objectResolved: agentIds.has(agent.parentAgentId),
      source: metadata.source,
      confidence: "exact",
      observedAt,
      field: "DashboardAgent.parentAgentId",
      signals: [],
    });
  }

  for (const status of statusObservations) {
    const subject = entityReference("status", statusObservationId(status), status.agentId);
    addEvidence("declared_evidence", subject, null, {
      objectResolved: null,
      source: status.evidence.source,
      confidence: status.evidence.confidence,
      observedAt,
      field: "DashboardStatus.evidence",
      signals: status.evidence.signals.slice(),
    });
    if (status.toolCallId) {
      const object = entityReference("tool", status.toolCallId, status.agentId);
      addEvidence("status_tool_reference", subject, object, {
        objectResolved: toolKeys.has(object.key),
        source: metadata.source,
        confidence: "exact",
        observedAt,
        field: "DashboardStatus.toolCallId",
        signals: [],
      });
    }
  }

  for (const tool of snapshot.tools) {
    const subject = entityReference("tool", tool.id, tool.agentId);
    addEvidence("declared_evidence", subject, null, {
      objectResolved: null,
      source: tool.evidence.source,
      confidence: tool.evidence.confidence,
      observedAt,
      field: "DashboardToolRun.evidence",
      signals: tool.evidence.signals.slice(),
    });
  }

  for (const message of snapshot.messages) {
    const subject = entityReference("message", message.id, message.agentId);
    for (const toolCallId of new Set(message.toolCallIds ?? [])) {
      const object = entityReference("tool", toolCallId, message.agentId);
      addEvidence("message_tool_reference", subject, object, {
        objectResolved: toolKeys.has(object.key),
        source: metadata.source,
        confidence: "exact",
        observedAt,
        field: "DashboardMessage.toolCallIds",
        signals: [],
      });
    }
    if (message.fromAgentId) {
      const object = entityReference("agent", message.fromAgentId, message.fromAgentId);
      addEvidence("message_from_agent_reference", subject, object, {
        objectResolved: agentIds.has(message.fromAgentId),
        source: metadata.source,
        confidence: "exact",
        observedAt,
        field: "DashboardMessage.fromAgentId",
        signals: [],
      });
    }
    if (message.toAgentId) {
      const object = entityReference("agent", message.toAgentId, message.toAgentId);
      addEvidence("message_to_agent_reference", subject, object, {
        objectResolved: agentIds.has(message.toAgentId),
        source: metadata.source,
        confidence: "exact",
        observedAt,
        field: "DashboardMessage.toAgentId",
        signals: [],
      });
    }
  }

  for (const task of snapshot.tasks) {
    if ((task.kind !== "rlm_task" && task.kind !== "controller_assignment") || !task.childAgentId) continue;
    const subject = entityReference("task", task.id, task.agentId);
    const object = entityReference("agent", task.childAgentId, task.childAgentId);
    addEvidence("task_child_agent_reference", subject, object, {
      objectResolved: agentIds.has(task.childAgentId),
      source: metadata.source,
      confidence: "exact",
      observedAt,
      field: "DashboardTask.childAgentId",
      signals: [],
    });
  }

  const causalEvidence = [...evidence.values()].sort((left, right) =>
    left.key.localeCompare(right.key),
  );
  const evidenceBySubject = new Map<string, string[]>();
  for (const record of causalEvidence) {
    const keys = evidenceBySubject.get(record.subject.key) ?? [];
    keys.push(record.key);
    evidenceBySubject.set(record.subject.key, keys);
  }

  const statusesByAgent = new Map(
    snapshot.statuses.map((status) => [status.agentId, status]),
  );
  const childrenByParent = new Map<string, string[]>();
  const usageByAgent = new Map<string, DashboardSnapshot["usage"]>();
  const messageKeysByAgent = new Map<string, string[]>();
  const toolKeysByAgent = new Map<string, string[]>();
  const taskKeysByAgent = new Map<string, string[]>();
  for (const agent of snapshot.agents) {
    if (!agent.parentAgentId) continue;
    const children = childrenByParent.get(agent.parentAgentId) ?? [];
    children.push(agent.id);
    childrenByParent.set(agent.parentAgentId, children);
  }
  for (const entry of snapshot.usage) {
    const entries = usageByAgent.get(entry.agentId) ?? [];
    entries.push(entry);
    usageByAgent.set(entry.agentId, entries);
  }
  for (const message of snapshot.messages) {
    const keys = messageKeysByAgent.get(message.agentId) ?? [];
    keys.push(telemetryMessageKey(message.agentId, message.id));
    messageKeysByAgent.set(message.agentId, keys);
  }
  for (const tool of snapshot.tools) {
    const keys = toolKeysByAgent.get(tool.agentId) ?? [];
    keys.push(telemetryToolKey(tool.agentId, tool.id));
    toolKeysByAgent.set(tool.agentId, keys);
  }
  for (const task of snapshot.tasks) {
    const keys = taskKeysByAgent.get(task.agentId) ?? [];
    keys.push(telemetryTaskKey(task.agentId, task.id));
    taskKeysByAgent.set(task.agentId, keys);
  }

  const agentNodes = snapshot.agents
    .map((agent): TelemetryAgentNode => {
      const status = statusesByAgent.get(agent.id);
      const statusRef = status
        ? entityReference("status", statusObservationId(status), status.agentId)
        : null;
      const children = (childrenByParent.get(agent.id) ?? [])
        .slice()
        .sort((left, right) => left.localeCompare(right));
      const usage = (usageByAgent.get(agent.id) ?? [])
        .map(normalizeUsage)
        .sort((left, right) => left.key.localeCompare(right.key));
      const subject = entityReference("agent", agent.id, agent.id);

      return {
        key: subject.key,
        id: agent.id,
        identity: {
          agentId: agent.id,
          sessionId: agent.sessionId ?? null,
          activeSessionId: agent.activeSessionId ?? null,
          rlmChildId: agent.rlmChildId ?? null,
        },
        parentAgentId: agent.parentAgentId ?? null,
        parentKey: agent.parentAgentId
          ? telemetryAgentKey(agent.parentAgentId)
          : null,
        parentKnowledge:
          agent.kind === "root"
            ? "root"
            : agent.parentAgentId
              ? "explicit"
              : "unknown",
        childAgentIds: children,
        childKeys: children.map(telemetryAgentKey),
        depth: agent.depth,
        kind: agent.kind,
        label: agent.label,
        role: agent.role ?? null,
        task: agent.task ?? null,
        sessionName: agent.sessionName ?? null,
        registeredAt: agent.registeredAt ? exactProjectionTime(agent.registeredAt) : unknownProjectionTime(),
        lastSeenAt: agent.lastSeenAt ? exactProjectionTime(agent.lastSeenAt) : unknownProjectionTime(),
        identitySource: agent.identitySource ?? "unknown",
        workerState: agent.workerState ?? "unknown",
        lifecycle: agent.lifecycle,
        childStatus: agent.childStatus ?? "unknown",
        model: agent.model
          ? {
              provider: agent.model.provider ?? null,
              id: agent.model.id,
              selector: agent.model.selector ?? null,
            }
          : null,
        currentStatus: status
          ? {
              key: statusRef?.key ?? null,
              mode: status.mode,
              since: exactProjectionTime(status.since),
              toolCallId: status.toolCallId ?? null,
              toolKey: status.toolCallId
                ? telemetryToolKey(status.agentId, status.toolCallId)
                : null,
              evidenceKeys: evidenceBySubject.get(statusRef?.key ?? "") ?? [],
            }
          : {
              key: null,
              mode: "unknown",
              since: unknownProjectionTime(),
              toolCallId: null,
              toolKey: null,
              evidenceKeys: [],
            },
        messageKeys: messageKeysByAgent.get(agent.id) ?? [],
        toolKeys: toolKeysByAgent.get(agent.id) ?? [],
        taskKeys: taskKeysByAgent.get(agent.id) ?? [],
        usage,
        evidenceKeys: evidenceBySubject.get(subject.key) ?? [],
      };
    })
    .sort((left, right) => left.depth - right.depth || left.id.localeCompare(right.id));

  const timelineSpans: TelemetryTimelineSpan[] = [];
  const currentStatusByAgent = new Map(snapshot.statuses.map((s) => [s.agentId, s]));
  const statusObservationsByAgent = new Map<string, typeof statusObservations>();
  for (const status of statusObservations) {
    const observations = statusObservationsByAgent.get(status.agentId) ?? [];
    observations.push(status);
    statusObservationsByAgent.set(status.agentId, observations);
  }
  for (const observations of statusObservationsByAgent.values()) {
    const current = currentStatusByAgent.get(observations[0].agentId);
    const nativeTerminal = current && ['completed', 'closed', 'failed'].includes(current.mode)
      && current.evidence.signals.some((signal) => signal.startsWith('native-workflow:'));
    // Old journals may contain idle daemon observations after native completion.
    // Preserve them in causal/activity evidence, but they are not more workflow work.
    const visible = nativeTerminal ? observations.filter((s) => Date.parse(s.since) < Date.parse(current.since)
      || dashboardStatusHistoryKey(s) === dashboardStatusHistoryKey(current)) : observations;
    for (let index = 0; index < visible.length; index += 1) {
      const status = visible[index];
      const nextStatus = visible[index + 1];
      const source = entityReference("status", statusObservationId(status), status.agentId);
      const start = exactProjectionTime(status.since);
      const end = nextStatus ? exactProjectionTime(nextStatus.since)
        : ['completed', 'closed', 'failed'].includes(status.mode) ? start : openProjectionTime();
      timelineSpans.push({
        key: spanKey(source.key),
        kind: "status",
        agentId: status.agentId,
        agentKey: telemetryAgentKey(status.agentId),
        sourceKey: source.key,
        sourceId: statusObservationId(status),
        label: null,
        state: status.mode,
        semanticKind: null,
        statusDetail: JSON.stringify([status.toolCallId ?? null, status.toolName ?? null]),
        start,
        end,
        ...timelineTimes(start, end),
        evidenceKeys: evidenceBySubject.get(source.key) ?? [],
      });
    }
  }
  for (const tool of snapshot.tools) {
    const source = entityReference("tool", tool.id, tool.agentId);
    const start = exactProjectionTime(tool.startedAt);
    const end = tool.endedAt
      ? exactProjectionTime(tool.endedAt)
      : tool.phase === "queued" || tool.phase === "running"
        ? openProjectionTime()
        : unknownProjectionTime();
    timelineSpans.push({
      key: spanKey(source.key),
      kind: "tool",
      agentId: tool.agentId,
      agentKey: telemetryAgentKey(tool.agentId),
      sourceKey: source.key,
      sourceId: tool.id,
      label: tool.name,
      state: tool.phase,
      semanticKind: tool.semanticKind,
      start,
      end,
      ...timelineTimes(start, end),
      evidenceKeys: evidenceBySubject.get(source.key) ?? [],
    });
  }
  for (const span of snapshot.workflow?.timeline ?? []) {
    const start = exactProjectionTime(span.startedAt);
    const end = span.endedAt ? exactProjectionTime(span.endedAt) : openProjectionTime();
    const assignment = snapshot.tasks.find((t) => t.kind === 'controller_assignment' && t.assignmentId === span.taskId);
    const source = entityReference('task', assignment?.id ?? span.taskId, assignment?.agentId ?? span.agentId);
    timelineSpans.push({key:span.id,kind:'task',agentId:span.agentId,agentKey:telemetryAgentKey(span.agentId),
      sourceKey:source.key,sourceId:span.taskId,label:`${span.taskId}${span.outcome === 'capability_retry' ? ' · retry required' : ''}`,
      state:span.state,semanticKind:null,start,end,...timelineTimes(start,end),evidenceKeys:evidenceBySubject.get(source.key) ?? []});
  }
  timelineSpans.sort(sortSpan);

  const activityEvents: TelemetryActivityEvent[] = [];
  for (const status of statusObservations) {
    const source = entityReference("status", statusObservationId(status), status.agentId);
    activityEvents.push({
      key: activityKey(source.key, "status_since"),
      kind: "status_since",
      agentId: status.agentId,
      agentKey: telemetryAgentKey(status.agentId),
      sourceKey: source.key,
      sourceId: statusObservationId(status),
      at: exactProjectionTime(status.since),
      mode: status.mode,
      toolCallId: status.toolCallId ?? null,
      evidenceKeys: evidenceBySubject.get(source.key) ?? [],
    });
  }
  for (const message of snapshot.messages) {
    const source = entityReference("message", message.id, message.agentId);
    activityEvents.push({
      key: activityKey(source.key, "message"),
      kind: "message",
      agentId: message.agentId,
      agentKey: telemetryAgentKey(message.agentId),
      sourceKey: source.key,
      sourceId: message.id,
      at: exactProjectionTime(message.at),
      role: message.role,
      phase: message.phase,
      text: message.text ?? null,
      rawKind: message.rawKind,
      toolCallIds: message.toolCallIds?.slice() ?? [],
      fromAgentId: message.fromAgentId ?? null,
      toAgentId: message.toAgentId ?? null,
      evidenceKeys: evidenceBySubject.get(source.key) ?? [],
    });
  }
  for (const tool of snapshot.tools) {
    const source = entityReference("tool", tool.id, tool.agentId);
    const common = {
      agentId: tool.agentId,
      agentKey: telemetryAgentKey(tool.agentId),
      sourceKey: source.key,
      sourceId: tool.id,
      name: tool.name,
      phase: tool.phase,
      semanticKind: tool.semanticKind,
      argumentSummary: tool.argumentSummary ?? null,
      outputSummary: tool.outputSummary ?? null,
      hasDiff: tool.hasDiff ?? null,
      evidenceKeys: evidenceBySubject.get(source.key) ?? [],
    };
    const start = exactProjectionTime(tool.startedAt);
    const end = exactProjectionTime(tool.endedAt);
    if (isExactProjectionTime(start)) {
      activityEvents.push({
        ...common,
        key: activityKey(source.key, "tool_started"),
        kind: "tool_started",
        at: start,
      });
    }
    if (isExactProjectionTime(end)) {
      activityEvents.push({
        ...common,
        key: activityKey(source.key, "tool_finished"),
        kind: "tool_finished",
        at: end,
      });
    }
    if (!isExactProjectionTime(start) && !isExactProjectionTime(end)) {
      activityEvents.push({
        ...common,
        key: activityKey(source.key, "tool_observed"),
        kind: "tool_observed",
        at: unknownProjectionTime(),
      });
    }
  }
  for (const task of snapshot.tasks) {
    const source = entityReference("task", task.id, task.agentId);
    activityEvents.push({
      key: activityKey(source.key, "task_observed"),
      kind: "task_observed",
      agentId: task.agentId,
      agentKey: telemetryAgentKey(task.agentId),
      sourceKey: source.key,
      sourceId: task.id,
      at: unknownProjectionTime(),
      taskKind: task.kind,
      taskState: task.state,
      label: task.label,
      childAgentId: task.kind === "rlm_task" || task.kind === "controller_assignment" ? (task.childAgentId ?? null) : null,
      tokenBudget: task.kind === "goal" ? (task.tokenBudget ?? null) : null,
      tokensUsed: task.kind === "goal" ? (task.tokensUsed ?? null) : null,
      evidenceKeys: evidenceBySubject.get(source.key) ?? [],
    });
  }
  activityEvents.sort(sortByTimeThenKey);

  return {
    metadata,
    agentNodes,
    timelineSpans,
    activityEvents,
    causalEvidence,
  };
}

export function projectPrimeTelemetryState(
  state: PrimeTelemetryState,
): TelemetryProjection | null {
  if (!state.snapshot) return null;
  return projectDashboardSnapshot(state.snapshot, {
    rootSessionId: state.rootSessionId ?? null,
    cursor: state.cursor ?? null,
    source: state.projectionSource ?? "unknown",
    observedAt: state.lastObservedAt ?? null,
  });
}
