import {
  createExecutionControlState,
  validateExecutionControlState,
  validateExecutionPolicy,
  type ExecutionControlState,
  type ExecutionPolicy,
} from "./execution-control.js";

export const RECURSOPUS_RUN_SPEC_SCHEMA = "recursopus-run@1" as const;
export const RECURSOPUS_RUN_STATE_SCHEMA = "recursopus-run-state@1" as const;

export type RootStartMode = "resume" | "replace" | "new";
export type RunPhaseStatus = "pending" | "running" | "barrier" | "complete" | "failed";
export type ResultDeliveryState =
  | "running"
  | "result_submitted"
  | "result_acknowledged"
  | "cleanup_allowed";

const TRANSIENT_DAEMON_WORKER_ERROR =
  /session worker is (?:recovering|ready|not connected)|timed out (?:after \d+ms )?waiting for (?:the Prime Agent daemon response to "[^"]+"|daemon worker response)|duplicate snapshot .* did not match cached bytes/i;

/**
 * Prime's resident worker can briefly reject observer reads while it checkpoints,
 * compacts, or reconnects. Those errors are retryable and must never trigger run
 * teardown: the scientific worker may still be making durable progress.
 */
export function isTransientDaemonWorkerError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return TRANSIENT_DAEMON_WORKER_ERROR.test(message);
}

export interface TopologyRoleManifest {
  id: string;
  runtimeName: string;
  parentRoleId: string | null;
  depth: number;
  expectedChildCount: number;
  assignmentTemplate: string;
  requiredHarnessDigests: string[];
  /** Relative paths whose bytes form the verified output contract for this role. */
  outputArtifacts?: string[];
}

export interface TopologyManifest {
  roles: TopologyRoleManifest[];
}

export interface TopologyRuntimeAgent {
  id: string;
  parentId?: string;
  activeSessionId?: string;
  sessionName?: string;
  label?: string;
  status?: "queued" | "running" | "done" | "error" | "cancelled";
}

export interface TopologyAdmissionProgress {
  expectedCount: number;
  observedCount: number;
  availableCount: number;
  observedRoleIds: string[];
  missingRoleIds: string[];
  unavailableRoleIds: string[];
  roleAgentPairs: Array<{ role: TopologyRoleManifest; agent: TopologyRuntimeAgent }>;
  missingByParentRoleId: Array<{ parentRoleId: string; roles: TopologyRoleManifest[] }>;
}

export interface TopologyAdmissionObservation {
  expectedCount: number;
  observedCount: number;
  lastProgressAt: number;
  now: number;
  queuedMessages: number;
  messagesPaused: boolean;
  recoveryAttempts: number;
}

export type TopologyAdmissionWatchdogDecision =
  | { action: "none" }
  | { action: "pause_clear_reconcile"; reason: string }
  | { action: "abort_reconcile"; reason: string }
  | { action: "resume_messages"; reason: string }
  | { action: "escalate"; reason: string };

function normalizeTopologyIdentity(value: string | undefined): string {
  return (value ?? "")
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[_\s]+/g, "-")
    .replace(/-+/g, "-");
}

/**
 * Match a daemon session to its declared logical role. Stable role ids are valid
 * runtime aliases because large swarms commonly keep display titles out of the
 * 64-character Prime session-name field.
 */
export function topologyRoleForRuntimeAgent(
  agent: TopologyRuntimeAgent,
  topology: TopologyManifest,
): TopologyRoleManifest | undefined {
  const identity = normalizeTopologyIdentity(agent.sessionName || agent.label);
  if (!identity) return undefined;
  return topology.roles.find((role) => {
    const roleId = normalizeTopologyIdentity(role.id);
    const runtimeName = normalizeTopologyIdentity(role.runtimeName);
    return identity === roleId || identity === runtimeName;
  });
}

export function topologyAdmissionProgress(
  agents: readonly TopologyRuntimeAgent[],
  topology: TopologyManifest,
): TopologyAdmissionProgress {
  const root = topology.roles.find((role) => role.parentRoleId === null);
  const roleAgentPairs: TopologyAdmissionProgress["roleAgentPairs"] = [];
  const observed = new Set<string>();
  if (root) observed.add(root.id);
  const bestAgentByRoleId = new Map<string, TopologyRuntimeAgent>();
  const availabilityScore = (agent: TopologyRuntimeAgent): number => {
    if (agent.status === "error" || agent.status === "cancelled") return 0;
    if (agent.activeSessionId && (agent.status === "queued" || agent.status === "running")) return 4;
    if (agent.activeSessionId) return 3;
    // Prime intentionally releases a completed child's active lease. The
    // retained passive session remains addressable and is hydrated on demand.
    if (agent.status === "done") return 2;
    return 1;
  };
  for (const agent of agents) {
    const role = topologyRoleForRuntimeAgent(agent, topology);
    if (!role || role.id === root?.id) continue;
    const current = bestAgentByRoleId.get(role.id);
    if (!current || availabilityScore(agent) > availabilityScore(current)) {
      bestAgentByRoleId.set(role.id, agent);
    }
  }
  for (const role of topology.roles) {
    const agent = bestAgentByRoleId.get(role.id);
    if (!agent) continue;
    observed.add(role.id);
    roleAgentPairs.push({ role, agent });
  }
  const missing = topology.roles.filter((role) => !observed.has(role.id));
  const unavailable = roleAgentPairs
    .filter(({ agent }) => (
      agent.status === "error"
      || agent.status === "cancelled"
      || (!agent.activeSessionId && agent.status !== "done")
    ))
    .map(({ role }) => role.id);
  const grouped = new Map<string, TopologyRoleManifest[]>();
  for (const role of missing) {
    if (role.parentRoleId === null) continue;
    const roles = grouped.get(role.parentRoleId) ?? [];
    roles.push(role);
    grouped.set(role.parentRoleId, roles);
  }
  return {
    expectedCount: topology.roles.length,
    observedCount: observed.size,
    availableCount: observed.size - unavailable.length,
    observedRoleIds: [...observed].sort(),
    missingRoleIds: missing.map((role) => role.id).sort(),
    unavailableRoleIds: unavailable.sort(),
    roleAgentPairs,
    missingByParentRoleId: [...grouped]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([parentRoleId, roles]) => ({
        parentRoleId,
        roles: roles.sort((left, right) => left.id.localeCompare(right.id)),
      })),
  };
}

export function evaluateTopologyAdmissionWatchdog(
  observation: TopologyAdmissionObservation,
  options: {
    stallMs?: number;
    queueHighWatermark?: number;
    maximumRecoveries?: number;
  } = {},
): TopologyAdmissionWatchdogDecision {
  const stallMs = options.stallMs ?? 90_000;
  const queueHighWatermark = options.queueHighWatermark ?? 16;
  const maximumRecoveries = options.maximumRecoveries ?? 2;
  if (observation.observedCount >= observation.expectedCount) {
    return observation.messagesPaused
      ? { action: "resume_messages", reason: "The declared topology is complete." }
      : { action: "none" };
  }
  const stalled = observation.now - observation.lastProgressAt >= stallMs;
  const saturated = observation.queuedMessages >= queueHighWatermark;
  if (!stalled && !saturated) return { action: "none" };
  const reason = saturated
    ? `Topology admission is blocked behind ${observation.queuedMessages} queued messages.`
    : `Topology admission made no progress for ${observation.now - observation.lastProgressAt} milliseconds.`;
  if (observation.recoveryAttempts === 0) return { action: "pause_clear_reconcile", reason };
  if (observation.recoveryAttempts < maximumRecoveries) return { action: "abort_reconcile", reason };
  return { action: "escalate", reason: `${reason} The bounded topology recovery budget is exhausted.` };
}

export interface RunPhaseSpecification {
  id: string;
  promptFile?: string;
  continuation?: string;
  topologyRoleIds?: string[];
  requiredArtifacts?: string[];
  allowHeldOutAccess?: boolean;
}

export interface ArtifactBoundaryPolicy {
  visibleRoot: string;
  heldOutRoot?: string;
  forbiddenLabelColumns?: string[];
  immutableBeforeHeldOut?: string[];
  predictions?: string;
}

export interface RunRetentionPolicy {
  maxJournalBytes: number;
  maxRunBytes: number;
  maxTotalBytes: number;
  minimumFreeBytes: number;
  snapshotEveryEvents: number;
  snapshotEveryMs: number;
}

export interface RecursopusRunSpecification {
  schema: typeof RECURSOPUS_RUN_SPEC_SCHEMA;
  name: string;
  promptFile: string;
  cwd: string;
  prime: {
    provider: string;
    model: string;
    reasoning: "low" | "medium" | "high" | "xhigh" | "max";
    serviceTier: "default" | "flex";
    maxDepth: number;
    rootMode: RootStartMode;
  };
  topology?: TopologyManifest;
  scheduler: ExecutionPolicy;
  phases?: RunPhaseSpecification[];
  artifacts?: ArtifactBoundaryPolicy;
  retention: RunRetentionPolicy;
}

export interface ArtifactDigest {
  logicalPath: string;
  sha256: string;
  bytes: number;
  frozenAt: string;
}

export interface RunPhaseManifest {
  id: string;
  ordinal: number;
  status: RunPhaseStatus;
  topologyGateComplete: boolean;
  harnessDigestsConsumed: string[];
  harnessDigestsCreated: string[];
  artifacts: ArtifactDigest[];
  cleanupComplete: boolean;
  frozenRubricVersion: string | null;
  heldOutAccessPermitted: boolean;
  startedAt: string | null;
  completedAt: string | null;
}

export interface RecursopusRunState {
  schema: typeof RECURSOPUS_RUN_STATE_SCHEMA;
  runId: string;
  displayName: string;
  runtimeName: string;
  rootSessionId: string | null;
  activeSessionId: string | null;
  socketPath: string;
  bridgePort: number;
  dashboardUrl: string | null;
  initialPromptSubmittedAt?: string;
  createdAt: string;
  updatedAt: string;
  currentPhase: number;
  phases: RunPhaseManifest[];
  topology?: TopologyManifest;
  /** Stable digest prevents a recovery controller from resuming a different run contract. */
  specificationDigest?: string;
  /** Durable verified-work ledger; absent only in project files created before this feature. */
  execution?: ExecutionControlState;
  continuationRevision: number;
}

export interface ExistingRoot {
  sessionId: string;
  activeSessionId: string;
  runtimeName: string;
  lifecycle: string;
  activity: string;
}

export type RootResolution =
  | { action: "resume"; root: ExistingRoot; runtimeName: string }
  | { action: "replace"; root: ExistingRoot; runtimeName: string }
  | { action: "create"; runtimeName: string };

export interface ChildBarrierObservation {
  id: string;
  logicalRoleId?: string;
  runtimeName: string;
  parentRoleId?: string | null;
  depth: number;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  leaseAttached: boolean;
  resultState: ResultDeliveryState;
  closing?: boolean;
}

export interface CleanupBarrierResult {
  ready: boolean;
  reasons: string[];
}

export interface CompactionObservation {
  compacting: boolean;
  startedAt: number | null;
  lastProgressAt: number | null;
  phaseBlocked: boolean;
  recoveryAttempts: number;
}

export type CompactionWatchdogDecision =
  | { action: "none" }
  | { action: "checkpoint_abort_resume"; reason: string }
  | { action: "escalate"; reason: string };

export interface AgentRegistryRecord {
  id: string;
  lifecycle: "current" | "historical";
  firstObservedAt: string;
  lastObservedAt: string;
}

const DEFAULT_RETENTION: RunRetentionPolicy = {
  maxJournalBytes: 64 * 1024 * 1024,
  maxRunBytes: 512 * 1024 * 1024,
  maxTotalBytes: 4 * 1024 * 1024 * 1024,
  minimumFreeBytes: 2 * 1024 * 1024 * 1024,
  snapshotEveryEvents: 250,
  snapshotEveryMs: 15_000,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, field: string, maximum = 16_384): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`${field} must be a non-empty string no longer than ${maximum} characters.`);
  }
  return value;
}

function boundedInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    throw new Error(`${field} must be an integer from ${minimum} to ${maximum}.`);
  }
  return Number(value);
}

function stringArray(value: unknown, field: string, maximumItems = 10_000): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maximumItems) {
    throw new Error(`${field} must be an array containing at most ${maximumItems} strings.`);
  }
  return value.map((entry, index) => boundedString(entry, `${field}[${index}]`, 4_096));
}

export function validateTopologyManifest(input: unknown): TopologyManifest {
  if (!isRecord(input) || !Array.isArray(input.roles) || input.roles.length === 0 || input.roles.length > 100_000) {
    throw new Error("topology.roles must contain between 1 and 100,000 logical roles.");
  }
  const roles = input.roles.map((entry, index): TopologyRoleManifest => {
    if (!isRecord(entry)) throw new Error(`topology.roles[${index}] must be an object.`);
    const parentRoleId = entry.parentRoleId === null
      ? null
      : boundedString(entry.parentRoleId, `topology.roles[${index}].parentRoleId`, 512);
    return {
      id: boundedString(entry.id, `topology.roles[${index}].id`, 512),
      runtimeName: boundedString(entry.runtimeName, `topology.roles[${index}].runtimeName`, 512),
      parentRoleId,
      depth: boundedInteger(entry.depth, `topology.roles[${index}].depth`, 0, 100_000),
      expectedChildCount: boundedInteger(
        entry.expectedChildCount,
        `topology.roles[${index}].expectedChildCount`,
        0,
        100_000,
      ),
      assignmentTemplate: boundedString(
        entry.assignmentTemplate,
        `topology.roles[${index}].assignmentTemplate`,
        64 * 1024,
      ),
      requiredHarnessDigests: stringArray(
        entry.requiredHarnessDigests,
        `topology.roles[${index}].requiredHarnessDigests`,
        10_000,
      ),
      outputArtifacts: stringArray(
        entry.outputArtifacts,
        `topology.roles[${index}].outputArtifacts`,
        10_000,
      ),
    };
  });

  const byId = new Map<string, TopologyRoleManifest>();
  const names = new Set<string>();
  for (const role of roles) {
    if (byId.has(role.id)) throw new Error(`Duplicate topology role ID: ${role.id}.`);
    if (names.has(role.runtimeName)) throw new Error(`Duplicate topology runtime name: ${role.runtimeName}.`);
    byId.set(role.id, role);
    names.add(role.runtimeName);
  }
  const roots = roles.filter((role) => role.parentRoleId === null);
  if (roots.length !== 1 || roots[0].depth !== 0) {
    throw new Error("Topology must contain exactly one depth-zero root role.");
  }
  for (const role of roles) {
    if (role.parentRoleId === null) continue;
    const parent = byId.get(role.parentRoleId);
    if (!parent) throw new Error(`Role ${role.id} references missing parent ${role.parentRoleId}.`);
    if (role.depth !== parent.depth + 1) {
      throw new Error(`Role ${role.id} must be exactly one depth below ${parent.id}.`);
    }
  }
  for (const role of roles) {
    const actualChildren = roles.filter((candidate) => candidate.parentRoleId === role.id).length;
    if (actualChildren !== role.expectedChildCount) {
      throw new Error(
        `Role ${role.id} declares ${role.expectedChildCount} children but the manifest contains ${actualChildren}.`,
      );
    }
  }
  return { roles };
}

function validateRetention(input: unknown): RunRetentionPolicy {
  if (input === undefined) return { ...DEFAULT_RETENTION };
  if (!isRecord(input)) throw new Error("retention must be an object.");
  const value = { ...DEFAULT_RETENTION, ...input };
  const retention = {
    maxJournalBytes: boundedInteger(value.maxJournalBytes, "retention.maxJournalBytes", 1_048_576, 2 ** 40),
    maxRunBytes: boundedInteger(value.maxRunBytes, "retention.maxRunBytes", 1_048_576, 2 ** 40),
    maxTotalBytes: boundedInteger(value.maxTotalBytes, "retention.maxTotalBytes", 1_048_576, 2 ** 42),
    minimumFreeBytes: boundedInteger(value.minimumFreeBytes, "retention.minimumFreeBytes", 0, 2 ** 42),
    snapshotEveryEvents: boundedInteger(value.snapshotEveryEvents, "retention.snapshotEveryEvents", 1, 1_000_000),
    snapshotEveryMs: boundedInteger(value.snapshotEveryMs, "retention.snapshotEveryMs", 250, 3_600_000),
  };
  if (retention.maxJournalBytes > retention.maxRunBytes) {
    throw new Error("retention.maxJournalBytes cannot exceed retention.maxRunBytes.");
  }
  if (retention.maxRunBytes > retention.maxTotalBytes) {
    throw new Error("retention.maxRunBytes cannot exceed retention.maxTotalBytes.");
  }
  return retention;
}

export function validateRunSpecification(input: unknown): RecursopusRunSpecification {
  if (!isRecord(input) || input.schema !== RECURSOPUS_RUN_SPEC_SCHEMA) {
    throw new Error(`Run specification must use schema ${RECURSOPUS_RUN_SPEC_SCHEMA}.`);
  }
  if (!isRecord(input.prime)) throw new Error("prime must be an object.");
  const rootMode = input.prime.rootMode;
  if (rootMode !== "resume" && rootMode !== "replace" && rootMode !== "new") {
    throw new Error("prime.rootMode must be resume, replace, or new.");
  }
  const reasoning = input.prime.reasoning;
  if (!["low", "medium", "high", "xhigh", "max"].includes(String(reasoning))) {
    throw new Error("prime.reasoning must be low, medium, high, xhigh, or max.");
  }
  const serviceTier = input.prime.serviceTier;
  if (serviceTier !== "default" && serviceTier !== "flex") {
    throw new Error("prime.serviceTier must be default or flex.");
  }
  const phases = input.phases === undefined
    ? []
    : (() => {
        if (!Array.isArray(input.phases) || input.phases.length > 1_000) {
          throw new Error("phases must contain at most 1,000 phase definitions.");
        }
        const ids = new Set<string>();
        return input.phases.map((phase, index): RunPhaseSpecification => {
          if (!isRecord(phase)) throw new Error(`phases[${index}] must be an object.`);
          const id = boundedString(phase.id, `phases[${index}].id`, 512);
          if (ids.has(id)) throw new Error(`Duplicate phase ID: ${id}.`);
          ids.add(id);
          return {
            id,
            ...(phase.promptFile === undefined ? {} : { promptFile: boundedString(phase.promptFile, `phases[${index}].promptFile`) }),
            ...(phase.continuation === undefined ? {} : { continuation: boundedString(phase.continuation, `phases[${index}].continuation`, 64 * 1024) }),
            topologyRoleIds: stringArray(phase.topologyRoleIds, `phases[${index}].topologyRoleIds`),
            requiredArtifacts: stringArray(phase.requiredArtifacts, `phases[${index}].requiredArtifacts`),
            allowHeldOutAccess: phase.allowHeldOutAccess === true,
          };
        });
      })();
  let artifacts: ArtifactBoundaryPolicy | undefined;
  if (input.artifacts !== undefined) {
    if (!isRecord(input.artifacts)) throw new Error("artifacts must be an object.");
    artifacts = {
      visibleRoot: boundedString(input.artifacts.visibleRoot, "artifacts.visibleRoot"),
      ...(input.artifacts.heldOutRoot === undefined ? {} : { heldOutRoot: boundedString(input.artifacts.heldOutRoot, "artifacts.heldOutRoot") }),
      forbiddenLabelColumns: stringArray(input.artifacts.forbiddenLabelColumns, "artifacts.forbiddenLabelColumns", 1_000),
      immutableBeforeHeldOut: stringArray(input.artifacts.immutableBeforeHeldOut, "artifacts.immutableBeforeHeldOut", 10_000),
      ...(input.artifacts.predictions === undefined ? {} : { predictions: boundedString(input.artifacts.predictions, "artifacts.predictions") }),
    };
  }
  return {
    schema: RECURSOPUS_RUN_SPEC_SCHEMA,
    name: boundedString(input.name, "name", 512),
    promptFile: boundedString(input.promptFile, "promptFile"),
    cwd: boundedString(input.cwd, "cwd"),
    prime: {
      provider: boundedString(input.prime.provider, "prime.provider", 512),
      model: boundedString(input.prime.model, "prime.model", 512),
      reasoning: reasoning as RecursopusRunSpecification["prime"]["reasoning"],
      serviceTier,
      maxDepth: boundedInteger(input.prime.maxDepth, "prime.maxDepth", 0, 100_000),
      rootMode,
    },
    ...(input.topology === undefined ? {} : { topology: validateTopologyManifest(input.topology) }),
    scheduler: validateExecutionPolicy(input.scheduler),
    phases,
    ...(artifacts ? { artifacts } : {}),
    retention: validateRetention(input.retention),
  };
}

export function resolveRootStart(
  roots: readonly ExistingRoot[],
  displayName: string,
  mode: RootStartMode,
  now = Date.now(),
): RootResolution {
  const matches = roots
    .filter((root) => root.runtimeName === displayName && root.lifecycle !== "archived")
    .sort((left, right) => left.activeSessionId.localeCompare(right.activeSessionId));
  if (mode === "resume") {
    if (matches.length === 0) return { action: "create", runtimeName: displayName };
    if (matches.length > 1) throw new Error(`Cannot resume ${displayName}: multiple compatible roots are live.`);
    return { action: "resume", root: matches[0], runtimeName: matches[0].runtimeName };
  }
  if (mode === "replace") {
    if (matches.length === 0) return { action: "create", runtimeName: displayName };
    if (matches.length > 1) throw new Error(`Cannot replace ${displayName}: multiple compatible roots are live.`);
    return { action: "replace", root: matches[0], runtimeName: displayName };
  }
  const suffix = new Date(now).toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const base = displayName.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 96) || "run";
  return { action: "create", runtimeName: `${base}-${suffix}` };
}

export function transitionResultDelivery(
  current: ResultDeliveryState,
  event: "submit" | "acknowledge" | "allow_cleanup",
): ResultDeliveryState {
  if (current === "running" && event === "submit") return "result_submitted";
  if (current === "result_submitted" && event === "acknowledge") return "result_acknowledged";
  if (current === "result_acknowledged" && event === "allow_cleanup") return "cleanup_allowed";
  throw new Error(`Illegal result-delivery transition: ${current} -> ${event}.`);
}

export function evaluateCleanupBarrier(
  observations: readonly ChildBarrierObservation[],
  topology?: TopologyManifest,
): CleanupBarrierResult {
  const reasons: string[] = [];
  const terminal = new Set(["done", "error", "cancelled"]);
  for (const child of observations) {
    if (!terminal.has(child.status)) reasons.push(`${child.runtimeName}: worker is ${child.status}`);
    if (child.leaseAttached) reasons.push(`${child.runtimeName}: attachment lease is still held`);
    if (child.closing) reasons.push(`${child.runtimeName}: worker is still closing`);
    if (child.resultState !== "result_acknowledged" && child.resultState !== "cleanup_allowed") {
      reasons.push(`${child.runtimeName}: result is not acknowledged`);
    }
  }
  if (topology) {
    const expected = new Map(topology.roles.filter((role) => role.parentRoleId !== null).map((role) => [role.id, role]));
    const observed = new Map(observations.flatMap((child) => child.logicalRoleId ? [[child.logicalRoleId, child] as const] : []));
    for (const [roleId, role] of expected) {
      const child = observed.get(roleId);
      if (!child) {
        reasons.push(`${role.runtimeName}: planned role was not observed`);
        continue;
      }
      if (child.runtimeName !== role.runtimeName) reasons.push(`${role.runtimeName}: runtime name changed to ${child.runtimeName}`);
      if (child.depth !== role.depth) reasons.push(`${role.runtimeName}: expected depth ${role.depth}, observed ${child.depth}`);
      if ((child.parentRoleId ?? null) !== role.parentRoleId) reasons.push(`${role.runtimeName}: parent relationship differs from manifest`);
    }
  }
  return { ready: reasons.length === 0, reasons };
}

export async function joinAllChildren(
  observe: () => Promise<readonly ChildBarrierObservation[]>,
  options: {
    topology?: TopologyManifest;
    timeoutMs: number;
    pollMs?: number;
    onReady?: () => Promise<void>;
  },
): Promise<readonly ChildBarrierObservation[]> {
  const deadline = Date.now() + options.timeoutMs;
  let last: readonly ChildBarrierObservation[] = [];
  while (Date.now() <= deadline) {
    last = await observe();
    const barrier = evaluateCleanupBarrier(last, options.topology);
    if (barrier.ready) {
      await options.onReady?.();
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(10, options.pollMs ?? 1_000)));
  }
  const detail = evaluateCleanupBarrier(last, options.topology).reasons.join("; ") || "no child observations";
  throw new Error(`Timed out waiting for the child cleanup barrier: ${detail}`);
}

export function evaluateCompactionWatchdog(
  observation: CompactionObservation,
  now: number,
  stallMs: number,
  maximumRecoveries: number,
): CompactionWatchdogDecision {
  if (!observation.compacting || !observation.phaseBlocked) return { action: "none" };
  const progressAt = observation.lastProgressAt ?? observation.startedAt;
  if (progressAt === null || now - progressAt < stallMs) return { action: "none" };
  if (observation.recoveryAttempts >= maximumRecoveries) {
    return { action: "escalate", reason: "Compaction remained stalled after the bounded recovery budget." };
  }
  return {
    action: "checkpoint_abort_resume",
    reason: "Compaction made no progress while the workflow phase was blocked.",
  };
}

export function nextRosterPollDelay(
  consecutiveFailures: number,
  baseMs = 5_000,
  maximumMs = 60_000,
): number {
  return Math.min(maximumMs, baseMs * 2 ** Math.min(Math.max(0, consecutiveFailures), 12));
}

export function mergeAgentRegistries(
  historical: readonly AgentRegistryRecord[],
  current: readonly Omit<AgentRegistryRecord, "lifecycle">[],
): { current: AgentRegistryRecord[]; historical: AgentRegistryRecord[] } {
  const historicalById = new Map(historical.map((agent) => [agent.id, agent]));
  const currentIds = new Set(current.map((agent) => agent.id));
  const currentRows = current.map((agent): AgentRegistryRecord => ({
    ...historicalById.get(agent.id),
    ...agent,
    firstObservedAt: historicalById.get(agent.id)?.firstObservedAt ?? agent.firstObservedAt,
    lifecycle: "current",
  }));
  const historicalRows = [
    ...historical
      .filter((agent) => !currentIds.has(agent.id))
      .map((agent): AgentRegistryRecord => ({ ...agent, lifecycle: "historical" })),
    ...currentRows,
  ].sort((left, right) => left.firstObservedAt.localeCompare(right.firstObservedAt) || left.id.localeCompare(right.id));
  return { current: currentRows, historical: historicalRows };
}

export function createRunState(
  specification: RecursopusRunSpecification,
  input: {
    runId: string;
    runtimeName: string;
    socketPath: string;
    bridgePort: number;
    now: string;
  },
): RecursopusRunState {
  const phaseSpecs = specification.phases?.length
    ? specification.phases
    : [{ id: "run" } satisfies RunPhaseSpecification];
  return {
    schema: RECURSOPUS_RUN_STATE_SCHEMA,
    runId: input.runId,
    displayName: specification.name,
    runtimeName: input.runtimeName,
    rootSessionId: null,
    activeSessionId: null,
    socketPath: input.socketPath,
    bridgePort: input.bridgePort,
    dashboardUrl: null,
    createdAt: input.now,
    updatedAt: input.now,
    currentPhase: 0,
    phases: phaseSpecs.map((phase, ordinal): RunPhaseManifest => ({
      id: phase.id,
      ordinal,
      status: "pending",
      topologyGateComplete: false,
      harnessDigestsConsumed: [],
      harnessDigestsCreated: [],
      artifacts: [],
      cleanupComplete: false,
      frozenRubricVersion: null,
      heldOutAccessPermitted: phase.allowHeldOutAccess === true,
      startedAt: null,
      completedAt: null,
    })),
    ...(specification.topology ? { topology: specification.topology } : {}),
    execution: createExecutionControlState(specification.scheduler),
    continuationRevision: 0,
  };
}

export function validateRunState(input: unknown): RecursopusRunState {
  if (!isRecord(input) || input.schema !== RECURSOPUS_RUN_STATE_SCHEMA) {
    throw new Error(`Run state must use schema ${RECURSOPUS_RUN_STATE_SCHEMA}.`);
  }
  if (!Array.isArray(input.phases) || input.phases.length === 0 || input.phases.length > 1_000) {
    throw new Error("Run state must contain between 1 and 1,000 phases.");
  }
  const state = input as unknown as RecursopusRunState;
  if (!Number.isInteger(state.currentPhase) || state.currentPhase < 0 || state.currentPhase >= state.phases.length) {
    throw new Error("Run state currentPhase is outside the phase manifest.");
  }
  if (state.topology) validateTopologyManifest(state.topology);
  if (state.execution) validateExecutionControlState(state.execution);
  if (state.specificationDigest !== undefined) boundedString(state.specificationDigest, "specificationDigest", 128);
  if (state.initialPromptSubmittedAt !== undefined) boundedString(state.initialPromptSubmittedAt, "initialPromptSubmittedAt", 128);
  for (const phase of state.phases) {
    boundedString(phase.id, "phase.id", 512);
    if (!["pending", "running", "barrier", "complete", "failed"].includes(phase.status)) {
      throw new Error(`Unsupported phase status: ${String(phase.status)}.`);
    }
  }
  return state;
}
