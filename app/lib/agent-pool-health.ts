import type {
  DashboardAgent,
  DashboardSnapshot,
  DashboardStatus,
  DashboardTask,
  WorkMode,
} from "./prime-telemetry";

export type AgentPoolHealthLevel = "healthy" | "degraded" | "critical";
export type AgentPoolIssueSeverity = "notice" | "warning" | "critical";
export type AgentPoolIssueKind =
  | "orphaned_agent"
  | "missing_relationship"
  | "missing_lease"
  | "stalled_worker"
  | "stalled_compaction"
  | "cleanup_failure"
  | "topology_mismatch";

export interface AgentPoolThresholds {
  activeMs: number;
  waitingMs: number;
  compactionMs: number;
}

export const DEFAULT_AGENT_POOL_THRESHOLDS: Readonly<AgentPoolThresholds> = {
  activeMs: 15 * 60_000,
  waitingMs: 30 * 60_000,
  compactionMs: 15 * 60_000,
};

export interface AgentRegistryEntry {
  agentId: string;
  name: string;
  role: string;
  task: string;
  kind: DashboardAgent["kind"];
  depth: number;
  parentAgentId: string | null;
  plannedParentAgentId: string | null;
  allocation: "root" | "dynamic" | "unknown";
  lifecycle: DashboardAgent["lifecycle"];
  childStatus: DashboardAgent["childStatus"] | "unknown";
  mode: WorkMode | "unknown";
  workLifecycle: "created" | "assigned" | "working" | "result_submitted" | "result_verified" | "complete" | "blocked" | "skipped" | "failed" | "runtime_only";
  leaseState: "attached" | "missing" | "not_required";
  leaseId: string | null;
  registeredAt: string | null;
  lastSeenAt: string | null;
  identitySource: DashboardAgent["identitySource"] | "unknown";
  workerState: DashboardAgent["workerState"] | "unknown";
}

export interface AgentPoolIssue {
  id: string;
  kind: AgentPoolIssueKind;
  severity: AgentPoolIssueSeverity;
  agentId: string | null;
  title: string;
  detail: string;
  observedAt: string;
  evidence: string[];
}

export interface AgentPoolHealth {
  level: AgentPoolHealthLevel;
  observedAt: string;
  registry: AgentRegistryEntry[];
  issues: AgentPoolIssue[];
  counts: {
    total: number;
    live: number;
    planned: number;
    actualRelationships: number;
    plannedRelationships: number;
    orphaned: number;
    missingLeases: number;
    stalled: number;
    cleanupFailures: number;
    topologyMismatches: number;
    compacting: number;
    stalledCompactions: number;
    work: {
      created: number;
      assigned: number;
      working: number;
      resultSubmitted: number;
      resultVerified: number;
      complete: number;
    };
  };
}

const TERMINAL_MODES = new Set<WorkMode>(["idle", "completed", "failed", "closed"]);
const WAITING_MODES = new Set<WorkMode>([
  "queued",
  "waiting_between_tools",
  "waiting_for_input",
  "waiting_on_model",
]);
const TERMINAL_TASK_STATES = new Set(["done", "error", "cancelled", "complete", "skipped", "failed"]);
const ACTIVE_TASK_STATES = new Set(["queued", "preparing", "committing", "running", "assigned", "working", "result_submitted", "result_verified"]);
const GENERIC_AGENT_NAME = /^(?:subagent\s+\d+|child agent)$/i;

function timestamp(value: string | undefined | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function elapsedMs(now: number, value: string | undefined | null): number {
  const parsed = timestamp(value);
  return parsed === null ? 0 : Math.max(0, now - parsed);
}

function formatDuration(value: number): string {
  if (value < 60_000) return `${Math.max(1, Math.round(value / 1_000))}s`;
  if (value < 3_600_000) return `${Math.round(value / 60_000)}m`;
  return `${(value / 3_600_000).toFixed(1)}h`;
}

type PlannedAgentTask =
  | Extract<DashboardTask, { kind: "rlm_task" }>
  | Extract<DashboardTask, { kind: "controller_assignment" }>;

function plannedAgentTasks(snapshot: DashboardSnapshot): PlannedAgentTask[] {
  const verified = snapshot.tasks.filter(
    (task): task is Extract<DashboardTask, { kind: "controller_assignment" }> => task.kind === "controller_assignment",
  );
  return verified.length > 0
    ? verified
    : snapshot.tasks.filter((task): task is Extract<DashboardTask, { kind: "rlm_task" }> => task.kind === "rlm_task");
}

function issue(
  issues: AgentPoolIssue[],
  observedAt: string,
  kind: AgentPoolIssueKind,
  severity: AgentPoolIssueSeverity,
  agentId: string | null,
  title: string,
  detail: string,
  evidence: string[],
): void {
  const identity = agentId ?? "pool";
  issues.push({
    id: `${kind}:${identity}:${issues.length}`,
    kind,
    severity,
    agentId,
    title,
    detail,
    observedAt,
    evidence,
  });
}

function detectCycles(
  agentsById: ReadonlyMap<string, DashboardAgent>,
  observedAt: string,
  issues: AgentPoolIssue[],
): void {
  const complete = new Set<string>();
  for (const start of agentsById.keys()) {
    if (complete.has(start)) continue;
    const path: string[] = [];
    const positions = new Map<string, number>();
    let cursor: string | undefined = start;
    while (cursor && agentsById.has(cursor) && !complete.has(cursor)) {
      const repeatedAt = positions.get(cursor);
      if (repeatedAt !== undefined) {
        const cycle = path.slice(repeatedAt);
        for (const agentId of cycle) {
          issue(
            issues,
            observedAt,
            "topology_mismatch",
            "critical",
            agentId,
            "Cyclic parent relationship",
            "This agent is part of a parent cycle, so no authoritative root path can be reconstructed.",
            [`cycle=${cycle.join(" -> ")} -> ${cursor}`],
          );
        }
        break;
      }
      positions.set(cursor, path.length);
      path.push(cursor);
      cursor = agentsById.get(cursor)?.parentAgentId;
    }
    for (const id of path) complete.add(id);
  }
}

export function deriveAgentPoolHealth(
  snapshot: DashboardSnapshot,
  observedAt = new Date().toISOString(),
  thresholds: Readonly<AgentPoolThresholds> = DEFAULT_AGENT_POOL_THRESHOLDS,
): AgentPoolHealth {
  const now = timestamp(observedAt) ?? Date.now();
  const agentsById = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  const statusesByAgent = new Map(snapshot.statuses.map((status) => [status.agentId, status]));
  const plannedTasks = plannedAgentTasks(snapshot);
  const plannedByChild = new Map(
    plannedTasks.flatMap((task) => task.childAgentId ? [[task.childAgentId, task] as const] : []),
  );
  const issues: AgentPoolIssue[] = [];

  const roots = snapshot.agents.filter((agent) => agent.kind === "root");
  if (!agentsById.has(snapshot.rootAgentId)) {
    issue(issues, observedAt, "topology_mismatch", "critical", snapshot.rootAgentId, "Root agent is missing", "The snapshot names a root that is absent from the actual roster.", [`rootAgentId=${snapshot.rootAgentId}`]);
  }
  if (roots.length !== 1) {
    issue(issues, observedAt, "topology_mismatch", "critical", null, "Unexpected root count", `The roster contains ${roots.length} root agents; exactly one is required.`, [`roots=${roots.map((root) => root.id).join(",") || "none"}`]);
  }

  const registry = snapshot.agents.map((agent): AgentRegistryEntry => {
    const status = statusesByAgent.get(agent.id);
    const planned = plannedByChild.get(agent.id);
    const isLive = agent.lifecycle === "live" || agent.childStatus === "queued" || agent.childStatus === "running";
    const leaseState = agent.kind === "root" || isLive
      ? agent.activeSessionId ? "attached" : "missing"
      : "not_required";
    const role = agent.role ?? (agent.kind === "root" ? "Root coordinator" : GENERIC_AGENT_NAME.test(agent.label) ? "Subagent" : agent.label);
    const task = agent.task ?? planned?.label ?? (status?.toolName ? `${status.mode}: ${status.toolName}` : status?.mode ?? "No task reported");
    return {
      agentId: agent.id,
      name: agent.label,
      role,
      task,
      kind: agent.kind,
      depth: agent.depth,
      parentAgentId: agent.parentAgentId ?? null,
      plannedParentAgentId: planned?.agentId ?? null,
      allocation: agent.kind === "root" ? "root" : planned ? "dynamic" : "unknown",
      lifecycle: agent.lifecycle,
      childStatus: agent.childStatus ?? "unknown",
      mode: status?.mode ?? "unknown",
      workLifecycle: planned?.kind === "controller_assignment" ? planned.state : "runtime_only",
      leaseState,
      leaseId: agent.activeSessionId ?? null,
      registeredAt: agent.registeredAt ?? null,
      lastSeenAt: agent.lastSeenAt ?? status?.since ?? null,
      identitySource: agent.identitySource ?? "unknown",
      workerState: agent.workerState ?? "unknown",
    };
  });

  for (const entry of registry) {
    const agent = agentsById.get(entry.agentId)!;
    const status = statusesByAgent.get(entry.agentId);
    if (agent.kind === "subagent") {
      if (!agent.parentAgentId || !agentsById.has(agent.parentAgentId)) {
        issue(issues, observedAt, "orphaned_agent", "critical", agent.id, "Orphaned agent", "The agent is present but its parent relationship cannot be resolved.", [`parent=${agent.parentAgentId ?? "missing"}`]);
      } else {
        const expectedDepth = agentsById.get(agent.parentAgentId)!.depth + 1;
        if (agent.depth !== expectedDepth) {
          issue(issues, observedAt, "missing_relationship", "warning", agent.id, "Layer does not match parent", `The agent reports layer ${agent.depth}, but its parent places it at layer ${expectedDepth}.`, [`parent=${agent.parentAgentId}`, `reportedDepth=${agent.depth}`, `expectedDepth=${expectedDepth}`]);
        }
      }
    }

    if (entry.leaseState === "missing") {
      issue(issues, observedAt, "missing_lease", "critical", agent.id, "Missing active-session lease", "This live worker has no attachable active-session identity, so transcript continuity and reconnect ownership cannot be verified.", ["activeSessionId=missing", `lifecycle=${agent.lifecycle}`, `childStatus=${agent.childStatus ?? "unknown"}`]);
    }

    const planned = plannedByChild.get(agent.id);
    if (agent.workerState === "failed") {
      issue(issues, observedAt, "stalled_worker", "critical", agent.id, "Worker process failed", "Prime reports that this session's resident worker process failed.", ["workerState=failed"]);
    }
    for (const diagnostic of agent.diagnostics ?? []) {
      if (!/(?:cleanup|release|lease|orphan|resource retention)/i.test(diagnostic.message)) continue;
      issue(
        issues,
        observedAt,
        "cleanup_failure",
        diagnostic.severity === "error" ? "critical" : "warning",
        agent.id,
        "Prime runtime cleanup diagnostic",
        diagnostic.message,
        [`diagnosticSeverity=${diagnostic.severity}`],
      );
    }
    if (agent.kind === "subagent" && (agent.lifecycle === "live" || agent.childStatus === "running" || agent.childStatus === "queued")) {
      if (!planned) {
        issue(issues, observedAt, "topology_mismatch", "warning", agent.id, "Unplanned live worker", "The actual roster contains a live child without a corresponding parent task record.", [`actualParent=${agent.parentAgentId ?? "missing"}`, "plannedTask=missing"]);
      } else if (planned.agentId !== agent.parentAgentId) {
        issue(issues, observedAt, "topology_mismatch", "critical", agent.id, "Planned parent differs from actual parent", "The task registry and runtime roster disagree about which agent owns this worker.", [`plannedParent=${planned.agentId}`, `actualParent=${agent.parentAgentId ?? "missing"}`]);
      }
    }

    if (status && !TERMINAL_MODES.has(status.mode)) {
      const age = elapsedMs(now, status.since);
      const threshold = status.mode === "compacting"
        ? thresholds.compactionMs
        : WAITING_MODES.has(status.mode)
          ? thresholds.waitingMs
          : thresholds.activeMs;
      if (age >= threshold) {
        const isCompaction = status.mode === "compacting";
        issue(
          issues,
          observedAt,
          isCompaction ? "stalled_compaction" : "stalled_worker",
          isCompaction ? "critical" : "warning",
          agent.id,
          isCompaction ? "Compaction has not returned" : "Worker has not advanced",
          `${agent.label} has remained in ${status.mode} for ${formatDuration(age)} without a new status transition.`,
          [`mode=${status.mode}`, `since=${status.since}`, `thresholdMs=${threshold}`],
        );
      }
    }

    const taskTerminal = planned ? TERMINAL_TASK_STATES.has(planned.state) : false;
    const workerNonTerminal = agent.childStatus === "running" || agent.childStatus === "queued";
    const archivedButWorking = agent.lifecycle === "archived" && status && !TERMINAL_MODES.has(status.mode);
    if ((taskTerminal && workerNonTerminal) || archivedButWorking) {
      issue(issues, observedAt, "cleanup_failure", "critical", agent.id, "Terminal worker cleanup conflict", "The lifecycle/task registry says this worker is terminal, but its latest runtime state is still active.", [`taskState=${planned?.state ?? "none"}`, `childStatus=${agent.childStatus ?? "unknown"}`, `lifecycle=${agent.lifecycle}`, `mode=${status?.mode ?? "unknown"}`]);
    }
  }

  for (const task of plannedTasks) {
    if (!task.childAgentId) {
      if (ACTIVE_TASK_STATES.has(task.state)) {
        issue(issues, observedAt, "missing_relationship", "warning", task.agentId, "Planned child has no runtime identity", "A parent task is active but has not been linked to a child agent ID.", [`task=${task.id}`, `state=${task.state}`]);
      }
      continue;
    }
    if (!agentsById.has(task.childAgentId) && ACTIVE_TASK_STATES.has(task.state)) {
      issue(issues, observedAt, "topology_mismatch", "critical", task.agentId, "Planned worker is absent", "The task registry expects an active child that is missing from the actual roster.", [`task=${task.id}`, `plannedChild=${task.childAgentId}`, `plannedParent=${task.agentId}`, `state=${task.state}`]);
    }
  }

  detectCycles(agentsById, observedAt, issues);
  issues.sort((left, right) => {
    const rank = { critical: 0, warning: 1, notice: 2 } as const;
    return rank[left.severity] - rank[right.severity] || left.kind.localeCompare(right.kind) || (left.agentId ?? "").localeCompare(right.agentId ?? "");
  });

  const count = (kind: AgentPoolIssueKind) => issues.filter((entry) => entry.kind === kind).length;
  const critical = issues.some((entry) => entry.severity === "critical");
  return {
    level: critical ? "critical" : issues.length > 0 ? "degraded" : "healthy",
    observedAt,
    registry,
    issues,
    counts: {
      total: registry.length,
      live: registry.filter((entry) => entry.lifecycle === "live" || entry.childStatus === "running" || entry.childStatus === "queued").length,
      planned: plannedTasks.filter((task) => ACTIVE_TASK_STATES.has(task.state)).length,
      actualRelationships: snapshot.agents.filter((agent) => agent.kind === "subagent" && Boolean(agent.parentAgentId && agentsById.has(agent.parentAgentId))).length,
      plannedRelationships: plannedTasks.filter((task) => Boolean(task.childAgentId)).length,
      orphaned: count("orphaned_agent"),
      missingLeases: count("missing_lease"),
      stalled: count("stalled_worker") + count("stalled_compaction"),
      cleanupFailures: count("cleanup_failure"),
      topologyMismatches: count("topology_mismatch") + count("missing_relationship"),
      compacting: registry.filter((entry) => entry.mode === "compacting").length,
      stalledCompactions: count("stalled_compaction"),
      work: {
        created: plannedTasks.filter((task) => task.kind === "controller_assignment" && task.state === "created").length,
        assigned: plannedTasks.filter((task) => task.kind === "controller_assignment" && task.state === "assigned").length,
        working: plannedTasks.filter((task) => task.kind === "controller_assignment" && task.state === "working").length,
        resultSubmitted: plannedTasks.filter((task) => task.kind === "controller_assignment" && task.state === "result_submitted").length,
        resultVerified: plannedTasks.filter((task) => task.kind === "controller_assignment" && task.state === "result_verified").length,
        complete: plannedTasks.filter((task) => task.kind === "controller_assignment" && task.state === "complete").length,
      },
    },
  };
}

export function agentStatusForHealth(snapshot: DashboardSnapshot, agentId: string): DashboardStatus | undefined {
  return snapshot.statuses.find((status) => status.agentId === agentId);
}
