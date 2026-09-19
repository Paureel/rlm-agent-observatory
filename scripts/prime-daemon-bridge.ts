import { projectNativeWorkflow } from "./native-workflow-telemetry.js";
import { NativeWorkflowMonitor } from "./native-workflow-monitor.js";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getHeapStatistics } from "node:v8";

import { createCliSubprocessEnv, createCliSubprocessLaunchSpec } from "../upstream/prime-agent/packages/coding-agent/src/cli/subprocess-launch.js";
import { ORPHAN_PROCESS_JOURNAL_ENV } from "../upstream/prime-agent/packages/coding-agent/src/core/orphan-process-journal.js";
import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import { defaultDaemonSocketPath } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-socket.js";
import type { DaemonEventCursor, DaemonOutbound } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-protocol.js";
import type { SessionSummary } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js";
import {
  DAEMON_WORKER_ACTIVE_SESSION_ID_ENV,
  DAEMON_WORKER_RECOVERY_JOURNAL_ENV,
  DAEMON_WORKER_ROLE_ENV,
  DAEMON_WORKER_STARTUP_GATE_FD_ENV,
  DAEMON_WORKER_SUPERVISOR_SOCKET_ENV,
  DAEMON_WORKER_TOKEN_ENV,
  SESSION_LEASE_OWNER_ID_ENV,
  SESSION_LEASES_ENABLED_ENV,
} from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-worker-protocol.js";
import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import type {
  AgentConnectionEvent,
  AgentConnectionRlmChildAgentSnapshot,
  AgentConnectionSnapshot,
} from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import type { DashboardEnvelope, DashboardPayload, DashboardSnapshot } from "../app/lib/prime-telemetry.js";
import {
  compactDashboardSnapshot,
  mergeDashboardSnapshotHistory,
} from "../app/lib/prime-telemetry.js";
import { deriveAgentPoolHealth } from "../app/lib/agent-pool-health.js";
import {
  nextRosterPollDelay,
  type RecursopusRunState,
  type RunRetentionPolicy,
} from "./run-controller-contract.js";
import { BridgeHistoryStore, readRunState, resolveRuntimeDirectory } from "./run-state-store.js";
import {
  applyDashboardPayload,
  isRecord,
  makeEnvelope,
  mergeCursorWithoutRegression,
  normalizeAgentMessages,
  normalizeConnectionEvent,
  normalizeRlmChildUpdate,
  normalizeSnapshot,
  reconcileSessionLifecycles,
  normalizeUsage,
  opaqueId,
} from "./prime-daemon-contract.js";

const HOST = "127.0.0.1";
const ALLOWED_ORIGIN = "http://localhost:3000";
const EXPECTED_PROTOCOL = 7;
const EXPECTED_SCHEMA_ID = "protocol-7-schema-14-816309b1cd50";
const ROSTER_POLL_MS = 5_000;
const ROSTER_POLL_MAX_MS = 60_000;
const ROSTER_STALE_MS = 30_000;
const USAGE_POLL_MS = 10_000;
const SSE_HEARTBEAT_MS = 15_000;
const DAEMON_START_TIMEOUT_MS = 15_000;
const MEMORY_WATCH_MS = 30_000;
const GRACEFUL_RESTART_HEAP_RATIO = 0.82;
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PRIME_CLI_ENTRYPOINT = resolve(
  REPOSITORY_ROOT,
  "upstream/prime-agent/packages/coding-agent/src/cli.ts",
);

interface BridgeOptions {
  port: number;
  socketPath: string;
  token: string;
  stateDir: string;
  retention: RunRetentionPolicy;
  runStatePath?: string;
  workflowStatePath?: string;
}

interface SseClient {
  response: ServerResponse;
  requestedRoot?: string;
  assignedRoot?: string;
  backpressured: boolean;
  needsResync: boolean;
  lastWriteAt: number;
  drainHandler?: () => void;
}

interface ListData {
  sessions: SessionSummary[];
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function probePrimeDaemon(socketPath: string): Promise<boolean> {
  const probe = new DaemonClient(socketPath);
  try {
    await probe.connect(750);
    const hello = await probe.waitForHello(2_000);
    if (hello.protocol.name !== "prime-agent.daemon" || hello.protocol.version !== EXPECTED_PROTOCOL) {
      throw new Error(`Unsupported Prime daemon protocol ${hello.protocol.name}/${hello.protocol.version}`);
    }
    if (hello.schemaId !== EXPECTED_SCHEMA_ID) {
      throw new Error(`Unsupported Prime daemon schema ${hello.schemaId ?? "missing"}; expected ${EXPECTED_SCHEMA_ID}`);
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("Unsupported Prime daemon")) throw error;
    return false;
  } finally {
    probe.close();
  }
}

async function ensurePrimeDaemonAvailable(socketPath: string): Promise<void> {
  if (await probePrimeDaemon(socketPath)) return;

  const launch = createCliSubprocessLaunchSpec(
    ["--mode", "daemon", "--daemon-socket", socketPath],
    process.execPath,
    process.execArgv,
    PRIME_CLI_ENTRYPOINT,
  );
  const environment = createCliSubprocessEnv(process.env, PRIME_CLI_ENTRYPOINT, process.execArgv);
  if (process.platform === "win32") {
    const shim = resolve(REPOSITORY_ROOT, "scripts/windows-directory-fsync-shim.mjs");
    environment.NODE_OPTIONS = `${environment.NODE_OPTIONS ?? ""} --import=${pathToFileURL(shim).href}`.trim();
  }
  for (const name of [
    DAEMON_WORKER_ROLE_ENV,
    DAEMON_WORKER_TOKEN_ENV,
    DAEMON_WORKER_ACTIVE_SESSION_ID_ENV,
    DAEMON_WORKER_RECOVERY_JOURNAL_ENV,
    DAEMON_WORKER_SUPERVISOR_SOCKET_ENV,
    DAEMON_WORKER_STARTUP_GATE_FD_ENV,
    ORPHAN_PROCESS_JOURNAL_ENV,
    SESSION_LEASES_ENABLED_ENV,
    SESSION_LEASE_OWNER_ID_ENV,
  ]) delete environment[name];

  const child = spawn(launch.command, launch.args, {
    cwd: REPOSITORY_ROOT,
    detached: true,
    env: environment,
    stdio: "ignore",
  });
  let launchFailure: Error | undefined;
  child.once("error", (error) => {
    launchFailure = error;
  });
  child.once("exit", (code, signal) => {
    if (code === 0) return;
    launchFailure = new Error(
      `Prime supervisor launcher exited with code ${code ?? "unknown"}${signal ? ` (${signal})` : ""}`,
    );
  });
  child.unref();

  const deadline = Date.now() + DAEMON_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await probePrimeDaemon(socketPath)) return;
    await delay(100);
  }
  const detail = launchFailure ? `: ${launchFailure.message}` : "";
  throw new Error(`Timed out waiting for the Prime daemon to recover on ${socketPath}${detail}`);
}

function parseOptions(argv: readonly string[]): BridgeOptions {
  let port = 4319;
  let socketPath = defaultDaemonSocketPath();
  let token = randomBytes(24).toString("base64url");
  let stateDir = resolveRuntimeDirectory();
  let runStatePath: string | undefined;
  let workflowStatePath: string | undefined;
  const retention: RunRetentionPolicy = {
    maxJournalBytes: 64 * 1024 * 1024,
    maxRunBytes: 512 * 1024 * 1024,
    maxTotalBytes: 4 * 1024 * 1024 * 1024,
    minimumFreeBytes: 2 * 1024 * 1024 * 1024,
    snapshotEveryEvents: 250,
    snapshotEveryMs: 15_000,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === "--port" && value) {
      port = Number(value);
      index += 1;
    } else if (name === "--socket" && value) {
      socketPath = value;
      index += 1;
    } else if (name === "--token" && value) {
      token = value;
      index += 1;
    } else if (name === "--state-dir" && value) {
      stateDir = resolve(value);
      index += 1;
    } else if (name === "--workflow-state" && value) {
      workflowStatePath = resolve(value);
      index += 1;
    } else if (name === "--run-state" && value) {
      runStatePath = resolve(value);
      index += 1;
    } else if (name === "--max-journal-bytes" && value) {
      retention.maxJournalBytes = Number(value);
      index += 1;
    } else if (name === "--max-run-bytes" && value) {
      retention.maxRunBytes = Number(value);
      index += 1;
    } else if (name === "--max-total-bytes" && value) {
      retention.maxTotalBytes = Number(value);
      index += 1;
    } else if (name === "--minimum-free-bytes" && value) {
      retention.minimumFreeBytes = Number(value);
      index += 1;
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port must be an integer from 1 to 65535");
  if (token.length < 24) throw new Error("--token must contain at least 24 characters");
  for (const [name, value] of Object.entries(retention)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`--${name} must be a non-negative safe integer`);
  }
  if (retention.maxJournalBytes > retention.maxRunBytes || retention.maxRunBytes > retention.maxTotalBytes) {
    throw new Error("Retention budgets must satisfy journal <= run <= total");
  }
  return { port, socketPath, token, stateDir, retention, runStatePath, workflowStatePath };
}

function validateListData(value: unknown): ListData {
  if (!isRecord(value) || !Array.isArray(value.sessions)) throw new Error("Prime daemon list response is malformed");
  const sessions: SessionSummary[] = [];
  for (const item of value.sessions) {
    if (!isRecord(item) || typeof item.sessionId !== "string" || typeof item.lifecycle !== "string") {
      throw new Error("Prime daemon returned an invalid session summary");
    }
    sessions.push(item as unknown as SessionSummary);
  }
  return { sessions };
}

function isActiveRoot(summary: SessionSummary): boolean {
  return Boolean(
    summary.activeSessionId &&
    summary.runtimeKind !== "subagent" &&
    (summary.rlmDepth ?? 0) === 0 &&
    !summary.parentActiveSessionId,
  );
}

function outboundCursor(message: DaemonOutbound): { activeSessionId: string; cursor: DaemonEventCursor } | undefined {
  if (!isRecord(message)) return undefined;
  const candidate = message as unknown as Record<string, unknown>;
  if (typeof candidate.activeSessionId !== "string") return undefined;
  const meta = isRecord(candidate.meta) ? candidate.meta : undefined;
  const cursor = meta && isRecord(meta.cursor) ? meta.cursor : undefined;
  if (!cursor || typeof cursor.generation !== "string" || !Number.isInteger(cursor.sequence)) return undefined;
  return {
    activeSessionId: candidate.activeSessionId,
    cursor: { generation: cursor.generation, sequence: cursor.sequence as number },
  };
}

class RootAttachment {
  readonly activeSessionId: string;
  readonly publicRootId: string;
  readonly rootAgentId: string;
  readonly adapterGeneration = `bridge-${randomUUID()}`;
  sequence = 0;
  primeCursor?: DaemonEventCursor;
  projection!: DashboardSnapshot;
  suppressed = false;
  private lastCompactionProbeAt = 0;
  private queue: Promise<void> = Promise.resolve();
  private unsubscribe?: () => void;
  private readonly childObserverPending = new Set<string>();
  private readonly childTombstones = new Map<string, number>();
  private readonly childObservers = new Map<string, {
    connection: DaemonAgentConnection;
    agentId: string;
    unsubscribe: () => void;
  }>();

  private constructor(
    private summary: SessionSummary,
    readonly connection: DaemonAgentConnection,
    private readonly bridge: PrimeDaemonBridge,
  ) {
    this.activeSessionId = summary.activeSessionId!;
    this.publicRootId = opaqueId("root", summary.sessionId);
    this.rootAgentId = opaqueId("agent", summary.sessionId);
  }

  updateSummary(next: SessionSummary): void {
    const previous = this.summary;
    const materialChange = previous.activity !== next.activity
      || previous.isCompacting !== next.isCompacting
      || previous.isStreaming !== next.isStreaming
      || previous.lifecycle !== next.lifecycle
      || previous.workerState !== next.workerState
      || previous.sessionName !== next.sessionName
      || previous.summary !== next.summary
      || previous.taskState !== next.taskState
      || JSON.stringify(previous.diagnostics ?? []) !== JSON.stringify(next.diagnostics ?? []);
    this.summary = next;
    if (materialChange) this.enqueue(() => this.refreshSnapshot("resync"));
  }

  static async create(
    summary: SessionSummary,
    client: DaemonClient,
    bridge: PrimeDaemonBridge,
    previousProjection?: DashboardSnapshot,
  ): Promise<RootAttachment> {
    const connection = await DaemonAgentConnection.attach(client, summary.activeSessionId!, {
      closeClientOnDispose: false,
      sendClientEnv: false,
      supportsExtensionUi: false,
      ownedSession: false,
    });
    const attachment = new RootAttachment(summary, connection, bridge);
    const persisted = previousProjection ?? await bridge.history.loadProjection(attachment.publicRootId);
    if (persisted) {
      attachment.projection = compactDashboardSnapshot({
        ...persisted,
        historySource: "live_and_persisted",
      });
    }
    const [snapshot, stats, contextTree] = await Promise.all([
      connection.getInitialSnapshot(),
      connection.getSessionStats().catch(() => undefined),
      connection.getContextTree().catch(() => undefined),
    ]);
    attachment.installSnapshot(snapshot, "attach", stats, contextTree);
    attachment.primeCursor = snapshot.lastEventCursor;
    attachment.unsubscribe = connection.subscribe((event) => attachment.handleConnectionEvent(event));
    for (const child of snapshot.children ?? []) {
      void attachment.ensureChildObserver(child);
    }
    return attachment;
  }

  private installSnapshot(
    snapshot: AgentConnectionSnapshot,
    reason: "attach" | "resync",
    stats?: Awaited<ReturnType<DaemonAgentConnection["getSessionStats"]>>,
    contextTree?: Awaited<ReturnType<DaemonAgentConnection["getContextTree"]>>,
  ): void {
    const normalized = normalizeSnapshot(this.summary, snapshot, new Date().toISOString(), stats, contextTree);
    this.projection = compactDashboardSnapshot(this.projection
      ? mergeDashboardSnapshotHistory(this.projection, normalized.snapshot)
      : normalized.snapshot);
    this.projection = compactDashboardSnapshot(this.bridge.enrichProjection(this.projection));
    this.primeCursor = mergeCursorWithoutRegression(this.primeCursor, snapshot.lastEventCursor);
    if (reason === "resync") this.emitPayload({ type: "snapshot.replace", snapshot: this.projection, reason });
  }

  enqueue(operation: () => Promise<void>): void {
    this.queue = this.queue.then(operation, operation).catch((error: unknown) => {
      this.bridge.recordError(`root ${this.publicRootId}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private handleConnectionEvent(event: AgentConnectionEvent): void {
    if (this.suppressed) return;
    if (event.type === "closed" && this.bridge.isRecovering) return;
    this.enqueue(async () => {
      if (event.type === "session_resynced" || event.type === "session_replaced") {
        await this.refreshSnapshot("resync");
        return;
      }
      if (event.type === "session_event" && event.event.type === "refine_complete") {
        await this.refreshSnapshot("resync");
        return;
      }
      if (event.type === "session_event" && event.event.type === "rlm_child_update") {
        const payloads = normalizeRlmChildUpdate(
          this.publicRootId,
          this.rootAgentId,
          this.projection,
          event.event.child,
          new Date().toISOString(),
        );
        for (const payload of payloads) this.emitPayload(payload);
        if (!event.event.child.activeSessionId) {
          await this.tombstoneChild(event.event.child.activeSessionId);
        } else {
          await this.ensureChildObserver(event.event.child);
        }
        return;
      }
      const payloads = normalizeConnectionEvent(this.publicRootId, this.rootAgentId, event, new Date().toISOString());
      for (const payload of payloads) this.emitPayload(payload);
    });
  }

  private async ensureChildObserver(child: AgentConnectionRlmChildAgentSnapshot): Promise<void> {
    if (
      !child?.activeSessionId
      || this.childObservers.has(child.activeSessionId)
      || this.childObserverPending.has(child.activeSessionId)
      || this.childTombstones.has(child.activeSessionId)
    ) return;
    const agentId = opaqueId("agent", `${this.publicRootId}\0${child.id}`);
    this.childObserverPending.add(child.activeSessionId);
    try {
      const connection = await DaemonAgentConnection.attach(this.bridge.client, child.activeSessionId, {
        closeClientOnDispose: false,
        sendClientEnv: false,
        supportsExtensionUi: false,
        ownedSession: false,
      });
      const installMessages = async () => {
        const snapshot = await connection.getInitialSnapshot();
        const messages = normalizeAgentMessages(
          this.publicRootId,
          agentId,
          snapshot.streamingMessage ? [...snapshot.messages, snapshot.streamingMessage] : snapshot.messages,
          new Date().toISOString(),
        );
        for (const message of messages) this.emitPayload({ type: "message.upsert", message });
      };
      await installMessages();
      const unsubscribe = connection.subscribe((event) => {
        this.enqueue(async () => {
          if (event.type === "closed") {
            await this.tombstoneChild(child.activeSessionId);
            return;
          }
          if (event.type === "session_resynced" || event.type === "session_replaced") {
            await installMessages();
            return;
          }
          const payloads = normalizeConnectionEvent(this.publicRootId, agentId, event, new Date().toISOString());
          for (const payload of payloads) this.emitPayload(payload);
        });
      });
      this.childObservers.set(child.activeSessionId, { connection, agentId, unsubscribe });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (/(?:unknown session|not found|closing|closed|snapshot superseded)/i.test(message)) {
        await this.tombstoneChild(child.activeSessionId);
      } else {
        this.bridge.recordError(`child ${agentId}: ${message}`);
      }
    } finally {
      this.childObserverPending.delete(child.activeSessionId);
    }
  }

  private async tombstoneChild(activeSessionId: string | undefined): Promise<void> {
    if (!activeSessionId) return;
    this.childTombstones.set(activeSessionId, Date.now());
    const observer = this.childObservers.get(activeSessionId);
    if (observer) {
      this.childObservers.delete(activeSessionId);
      observer.unsubscribe();
      await observer.connection.dispose().catch(() => undefined);
    }
    if (this.childTombstones.size > 10_000) {
      const cutoff = Date.now() - 60 * 60_000;
      for (const [id, observedAt] of this.childTombstones) {
        if (observedAt < cutoff || this.childTombstones.size > 10_000) this.childTombstones.delete(id);
      }
    }
  }

  emitPayload(payload: DashboardPayload): void {
    if (payload.type !== "stream.reset" && payload.type !== "session.closed") {
      // Resolve native task truth before recording status history. Otherwise each
      // daemon idle tick adds a spurious transition after a completed workflow.
      if (payload.type === "status.upsert") {
        const incoming = payload.status;
        const projected = this.bridge.enrichProjection({ ...this.projection,
          statuses: [...this.projection.statuses.filter((s) => s.agentId !== incoming.agentId), incoming] });
        payload = { ...payload, status: projected.statuses.find((s) => s.agentId === incoming.agentId) ?? incoming };
      }
      this.projection = compactDashboardSnapshot(applyDashboardPayload(this.projection, payload));
      this.projection = compactDashboardSnapshot(this.bridge.enrichProjection(this.projection));
      if (payload.type === "snapshot.replace") payload = { ...payload, snapshot: this.projection };
      if (payload.type === "status.upsert") { const id = payload.status.agentId; payload = { ...payload, status: this.projection.statuses.find((s) => s.agentId === id) ?? payload.status }; }
      if (payload.type === "agent.upsert") { const id = payload.agent.id; payload = { ...payload, agent: this.projection.agents.find((a) => a.id === id) ?? payload.agent }; }
    }
    this.sequence += 1;
    const envelope = makeEnvelope(
      this.publicRootId,
      { generation: this.adapterGeneration, sequence: this.sequence },
      payload,
    );
    this.bridge.persistEnvelope(this, envelope);
    this.bridge.broadcast(this, envelope);
  }

  snapshotEnvelope(): DashboardEnvelope {
    return makeEnvelope(
      this.publicRootId,
      { generation: this.adapterGeneration, sequence: this.sequence },
      { type: "snapshot.replace", snapshot: this.projection, reason: "attach" },
      `snapshot-${randomUUID()}`,
    );
  }

  outputStats(): { assistantTextMessages: number; agentsWithOutput: number; childObservers: number } {
    const outputMessages = this.projection.messages.filter((message) => message.role === "assistant" && Boolean(message.text));
    return {
      assistantTextMessages: outputMessages.length,
      agentsWithOutput: new Set(outputMessages.map((message) => message.agentId)).size,
      childObservers: this.childObservers.size,
    };
  }

  async resetAndRefresh(reason: "cursor_gap" | "generation_changed"): Promise<void> {
    if (this.suppressed) return;
    this.suppressed = true;
    this.enqueue(async () => {
      try {
        this.bridge.recordRecovery(this.publicRootId, reason);
        await this.refreshSnapshot("resync");
      } finally {
        this.suppressed = false;
      }
    });
  }

  async refreshSnapshot(reason: "attach" | "resync"): Promise<void> {
    const [snapshot, stats, contextTree] = await Promise.all([
      this.connection.getInitialSnapshot(),
      this.connection.getSessionStats().catch(() => undefined),
      this.connection.getContextTree().catch(() => undefined),
    ]);
    this.installSnapshot(snapshot, reason, stats, contextTree);
  }

  async refreshUsage(): Promise<void> {
    const [stats, contextTree] = await Promise.all([
      this.connection.getSessionStats().catch(() => undefined),
      this.connection.getContextTree().catch(() => undefined),
    ]);
    const childIds = new Map<string, string>();
    for (const agent of this.projection.agents) {
      if (agent.rlmChildId) childIds.set(agent.rlmChildId, agent.id);
    }
    const rows = normalizeUsage(this.publicRootId, this.rootAgentId, childIds, stats, contextTree);
    for (const usage of rows) this.emitPayload({ type: "usage.upsert", usage });

    // Compaction is expected to be quiet while Prime rebuilds context. Probe a
    // long-running compaction at a bounded cadence so a missed compaction_end
    // event cannot leave the observatory, or its operator, stuck indefinitely.
    const rootStatus = this.projection.statuses.find((status) => status.agentId === this.rootAgentId);
    const now = Date.now();
    if (
      rootStatus?.mode === "compacting"
      && now - Date.parse(rootStatus.since) >= 60_000
      && now - this.lastCompactionProbeAt >= 60_000
    ) {
      this.lastCompactionProbeAt = now;
      await this.refreshSnapshot("resync");
    }
  }

  async dispose(): Promise<void> {
    this.unsubscribe?.();
    for (const observer of this.childObservers.values()) {
      observer.unsubscribe();
      await observer.connection.dispose();
    }
    this.childObservers.clear();
    this.childTombstones.clear();
    await this.connection.dispose();
  }
}

export class PrimeDaemonBridge {
  client: DaemonClient;
  readonly history: BridgeHistoryStore;
  readonly attachments = new Map<string, RootAttachment>();
  readonly clients = new Set<SseClient>();
  lastError?: string;
  recoveryCount = 0;
  lastRecoveryReason?: string;
  hello?: Awaited<ReturnType<DaemonClient["waitForHello"]>>;
  private rosterTimer?: ReturnType<typeof setTimeout>;
  private usageTimer?: ReturnType<typeof setInterval>;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private rosterRefresh?: Promise<void>;
  private rosterFailures = 0;
  private lastRosterSuccessAt?: string;
  private liveRoster?: readonly SessionSummary[];
  private lastRosterFailureAt?: string;
  private persistenceHealth: Awaited<ReturnType<BridgeHistoryStore["health"]>> | null = null;
  private runControl?: DashboardSnapshot["runControl"];
  private runControlFingerprint?: string;
  private workflowMonitor = new NativeWorkflowMonitor();
  private workflowDiagnostic?: string;
  private runState?: RecursopusRunState;
  private daemonRecovery?: Promise<void>;
  private closing = false;
  private unsubscribeRaw?: () => void;
  private unsubscribeClose?: () => void;

  constructor(readonly options: BridgeOptions) {
    this.client = new DaemonClient(options.socketPath);
    this.history = new BridgeHistoryStore(options.stateDir, options.retention);
  }

  get isRecovering(): boolean {
    return this.daemonRecovery !== undefined;
  }

  recordError(message: string): void {
    this.lastError = message;
    process.stderr.write(`[recursopus] ${message}\n`);
  }

  private validateHello(hello: Awaited<ReturnType<DaemonClient["waitForHello"]>>): void {
    if (hello.protocol.name !== "prime-agent.daemon" || hello.protocol.version !== EXPECTED_PROTOCOL) {
      throw new Error(`Unsupported Prime daemon protocol ${hello.protocol.name}/${hello.protocol.version}`);
    }
    if (hello.schemaId !== EXPECTED_SCHEMA_ID) {
      throw new Error(`Unsupported Prime daemon schema ${hello.schemaId ?? "missing"}; expected ${EXPECTED_SCHEMA_ID}`);
    }
  }

  private installClientObservers(client: DaemonClient): void {
    this.unsubscribeRaw = client.onMessage((message) => this.observeRawMessage(message));
    this.unsubscribeClose = client.onClose((error) => {
      if (this.closing) return;
      void this.recoverDaemonConnection(error);
    });
  }

  private async ensureDaemonAvailable(): Promise<void> {
    await ensurePrimeDaemonAvailable(this.options.socketPath);
  }

  private recoverDaemonConnection(cause: unknown): Promise<void> {
    if (this.daemonRecovery) return this.daemonRecovery;
    const message = cause instanceof Error ? cause.message : String(cause);
    this.recordError(`telemetry transport reconnecting: ${message}`);

    const recovery = (async () => {
      const retained = new Map(
        [...this.attachments].map(([activeSessionId, attachment]) => [activeSessionId, attachment.projection] as const),
      );

      await this.ensureDaemonAvailable();
      const nextClient = new DaemonClient(this.options.socketPath);
      try {
        await nextClient.connect();
        const nextHello = await nextClient.waitForHello();
        this.validateHello(nextHello);

        // Do not tear down a still-useful projection merely because a replacement
        // daemon can complete the hello handshake. Under large fan-out, Prime can
        // accept connections while its roster endpoint is temporarily saturated.
        // Require one authoritative roster response before committing the swap.
        const rosterResponse = await nextClient.request({ type: "list", includeClientOwned: false });
        if (!rosterResponse.success) throw new Error(rosterResponse.error);
        const replacementRoots = validateListData(rosterResponse.data).sessions;

        const previousClient = this.client;
        const previousAttachments = [...this.attachments.values()];
        this.unsubscribeRaw?.();
        this.unsubscribeClose?.();
        this.unsubscribeRaw = undefined;
        this.unsubscribeClose = undefined;
        this.attachments.clear();
        await Promise.allSettled(previousAttachments.map((attachment) => attachment.dispose()));
        previousClient.close();

        this.client = nextClient;
        this.hello = nextHello;
        this.installClientObservers(nextClient);
        await this.refreshRoster(retained, replacementRoots);
        this.recoveryCount += 1;
        this.lastRecoveryReason = "daemon_reconnected";
        this.lastError = undefined;
      } catch (error) {
        if (nextClient !== this.client) nextClient.close();
        throw error;
      }
    })()
      .catch((error: unknown) => {
        this.recordError(`telemetry transport recovery failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        if (this.daemonRecovery === recovery) this.daemonRecovery = undefined;
      });
    this.daemonRecovery = recovery;
    return recovery;
  }

  recordRecovery(rootPublicId: string, reason: "cursor_gap" | "generation_changed"): void {
    this.recoveryCount += 1;
    this.lastRecoveryReason = `${rootPublicId}:${reason}`;
  }

  async start(): Promise<void> {
    await this.history.start();
    this.persistenceHealth = await this.history.health();
    await this.refreshRunControl();
    await this.ensureDaemonAvailable();
    await this.client.connect();
    this.hello = await this.client.waitForHello();
    this.validateHello(this.hello);
    this.installClientObservers(this.client);
    await this.refreshRoster();
    this.scheduleRosterPoll(ROSTER_POLL_MS);
    this.usageTimer = setInterval(() => {
      for (const attachment of this.attachments.values()) attachment.enqueue(() => attachment.refreshUsage());
      void this.refreshRunControl();
      void this.history.health().then((health) => {
        this.persistenceHealth = health;
        if (health.warning) this.recordError(`history retention warning: ${health.warning}`);
      });
    }, USAGE_POLL_MS);
    this.heartbeatTimer = setInterval(() => this.heartbeatClients(), SSE_HEARTBEAT_MS);
  }

  private scheduleRosterPoll(delayMs: number): void {
    if (this.closing || this.rosterTimer) return;
    this.rosterTimer = setTimeout(() => {
      this.rosterTimer = undefined;
      this.pollRoster();
    }, delayMs);
  }

  private pollRoster(): void {
    // Prime's list request has a 30-second timeout. `setInterval` previously
    // started another request every two seconds while one was stalled, which
    // flooded the daemon with overlapping work. Keep roster discovery
    // single-flight so a slow daemon cannot amplify its own load.
    if (this.rosterRefresh) {
      this.scheduleRosterPoll(nextRosterPollDelay(this.rosterFailures, ROSTER_POLL_MS, ROSTER_POLL_MAX_MS));
      return;
    }
    const refresh = this.refreshRoster();
    this.rosterRefresh = refresh;
    void refresh
      .catch((error: unknown) => {
        // A timed-out list call is not proof that the transport or observed
        // workers are dead. Keep the last good topology and live observers;
        // the client's close event remains the authoritative reconnect signal.
        this.rosterFailures += 1;
        this.lastRosterFailureAt = new Date().toISOString();
        this.recordError(`roster poll deferred: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        if (this.rosterRefresh === refresh) this.rosterRefresh = undefined;
        this.scheduleRosterPoll(nextRosterPollDelay(this.rosterFailures, ROSTER_POLL_MS, ROSTER_POLL_MAX_MS));
      });
  }

  private observeRawMessage(message: DaemonOutbound): void {
    const observed = outboundCursor(message);
    if (!observed) return;
    const attachment = this.attachments.get(observed.activeSessionId);
    if (!attachment) return;
    const previous = attachment.primeCursor;
    if (previous) {
      if (observed.cursor.generation !== previous.generation) {
        attachment.primeCursor = observed.cursor;
        void attachment.resetAndRefresh("generation_changed");
        return;
      }
      if (observed.cursor.sequence <= previous.sequence) return;
    }
    attachment.primeCursor = observed.cursor;
    if (!this.lastRosterSuccessAt || Date.now() - Date.parse(this.lastRosterSuccessAt) >= ROSTER_POLL_MS) {
      this.scheduleRosterPoll(250);
    }
  }

  async refreshRunControl(): Promise<void> {
    if (this.options.workflowStatePath) {
      const update = await this.workflowMonitor.refresh(this.options.workflowStatePath);
      if (update.diagnostic) { this.workflowDiagnostic = update.diagnostic; this.recordError(update.diagnostic); }
      else if (this.workflowMonitor.source?.status === "ready" && this.workflowDiagnostic) {
        if (this.lastError === this.workflowDiagnostic) this.lastError = undefined;
        this.workflowDiagnostic = undefined;
      }
      if (update.changed) {
        for (const attachment of this.attachments.values()) {
          attachment.projection = this.enrichProjection(attachment.projection);
          attachment.emitPayload({ type: "snapshot.replace", snapshot: attachment.projection, reason: "resync" });
        }
      }
    }
    if (!this.options.runStatePath) return;
    const state = await readRunState(this.options.runStatePath);
    if (!state) return;
    const fingerprint = `${state.updatedAt}:${state.continuationRevision}:${state.currentPhase}`;
    if (fingerprint === this.runControlFingerprint) return;
    this.runControlFingerprint = fingerprint;
    this.runState = state;
    this.runControl = {
      schema: "recursopus-run-state@1",
      runId: state.runId,
      observedAt: state.updatedAt,
      manifest: state as unknown as import("../app/lib/prime-telemetry.js").Json,
    };
    for (const attachment of this.attachments.values()) {
      if (state.activeSessionId && attachment.activeSessionId !== state.activeSessionId) continue;
      attachment.projection = this.enrichProjection(attachment.projection);
      attachment.emitPayload({ type: "snapshot.replace", snapshot: attachment.projection, reason: "resync" });
    }
  }

  enrichProjection(snapshot: DashboardSnapshot): DashboardSnapshot {
    if (this.liveRoster && this.lastRosterSuccessAt) snapshot = reconcileSessionLifecycles(snapshot, this.liveRoster, this.lastRosterSuccessAt);
    const { state: nativeState, source } = this.workflowMonitor;
    if (nativeState) snapshot = projectNativeWorkflow(snapshot, nativeState);
    if (source && (!nativeState || snapshot.workflow?.id === nativeState.spec.id)) snapshot = { ...snapshot, workflowSource: source };
    if (!this.runControl || !this.runState?.execution) return this.runControl ? { ...snapshot, runControl: this.runControl } : snapshot;
    const state = this.runState;
    const roles = new Map(state.topology?.roles.map((role) => [role.id, role]) ?? []);
    const agentForRole = (roleId: string) => {
      const role = roles.get(roleId);
      if (role?.parentRoleId === null) return snapshot.agents.find((agent) => agent.id === snapshot.rootAgentId);
      return snapshot.agents.find((agent) => (
        agent.sessionName === roleId
        || agent.role === roleId
        || agent.role === role?.runtimeName
        || agent.label === role?.runtimeName
      ));
    };
    const controllerTasks = state.execution.assignments.flatMap((assignment) => {
      const agent = agentForRole(assignment.roleId);
      if (!agent) return [];
      const attempt = assignment.attempts.at(-1);
      return [{
        id: opaqueId("controller-task", assignment.id),
        agentId: agent.parentAgentId ?? agent.id,
        kind: "controller_assignment" as const,
        state: assignment.state,
        label: `${assignment.runtimeName}: ${assignment.task}`,
        childAgentId: agent.id,
        assignmentId: assignment.id,
        ...(attempt ? { attemptId: attempt.id } : {}),
        attemptCount: assignment.attempts.length,
        resultVerified: assignment.state === "result_verified" || assignment.state === "complete",
      }];
    });
    const executionKnowledge = state.execution.knowledge.map((knowledge) => ({
      id: `execution:${knowledge.key}`,
      type: knowledge.type,
      title: knowledge.title,
      sourceAgent: roles.get(knowledge.sourceRoleId)?.runtimeName ?? knowledge.sourceRoleId,
      sourceRun: state.runId,
      trigger: knowledge.sourceAssignmentId ?? "Prime native continual harness",
      outcome: knowledge.reusedByAssignmentIds.length > 0
        ? `Verified reuse in ${knowledge.reusedByAssignmentIds.length} later assignment(s)`
        : "Versioned native harness knowledge captured",
      content: knowledge.content,
      tags: ["verified-lineage", knowledge.scope, knowledge.sourceRoleId, knowledge.contentDigest.slice(0, 12)],
      version: knowledge.version,
      updatedAt: knowledge.learnedAt,
    }));
    const knowledgeById = new Map((snapshot.knowledge ?? []).map((item) => [item.id, item]));
    for (const item of executionKnowledge) knowledgeById.set(item.id, item);
    return {
      ...snapshot,
      runControl: this.runControl,
      tasks: [...snapshot.tasks.filter((task) => task.kind !== "controller_assignment"), ...controllerTasks],
      knowledge: [...knowledgeById.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    };
  }

  async refreshRoster(
    retained = new Map<string, DashboardSnapshot>(),
    knownRoots?: readonly SessionSummary[],
  ): Promise<void> {
    let sessions: readonly SessionSummary[];
    if (knownRoots) {
      sessions = knownRoots;
    } else {
      const response = await this.client.request({ type: "list", includeClientOwned: false });
      if (!response.success) throw new Error(response.error);
      sessions = validateListData(response.data).sessions;
    }
    const roots = sessions.filter(isActiveRoot);
    this.liveRoster = sessions;
    this.rosterFailures = 0;
    this.lastRosterSuccessAt = new Date().toISOString();
    this.lastError = undefined;
    const liveIds = new Set(roots.map((root) => root.activeSessionId!));

    for (const root of roots) {
      const existing = this.attachments.get(root.activeSessionId!);
      if (existing) {
        existing.updateSummary(root);
        const updated = this.enrichProjection(existing.projection);
        if (JSON.stringify(updated.agents) !== JSON.stringify(existing.projection.agents)) existing.emitPayload({ type: "snapshot.replace", snapshot: updated, reason: "resync" });
        continue;
      }
      try {
        const attachment = await RootAttachment.create(root, this.client, this, retained.get(root.activeSessionId!));
        this.attachments.set(root.activeSessionId!, attachment);
        await this.history.checkpoint(attachment.publicRootId, attachment.projection);
        this.broadcast(attachment, attachment.snapshotEnvelope());
        this.assignWaitingClients(attachment);
      } catch (error) {
        this.recordError(`observer attach failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    for (const [activeSessionId, attachment] of this.attachments) {
      if (liveIds.has(activeSessionId)) continue;
      this.attachments.delete(activeSessionId);
      attachment.emitPayload({ type: "session.closed", agentId: attachment.rootAgentId, reason: "Session left the live Prime roster" });
      await this.history.finalize(attachment.publicRootId, attachment.projection).catch((error: unknown) => {
        this.recordError(`history finalization failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      await attachment.dispose();
    }
  }

  persistEnvelope(attachment: RootAttachment, envelope: DashboardEnvelope): void {
    this.history.persist(attachment.publicRootId, envelope, attachment.projection);
  }

  resolveRequestedRoot(requestedRoot: string):
    | { ok: true; rootId: string; redirected: boolean }
    | { ok: false; availableRoots: string[] } {
    const roots = [...this.attachments.values()].map((attachment) => attachment.publicRootId).sort();
    if (roots.includes(requestedRoot)) return { ok: true, rootId: requestedRoot, redirected: false };
    if (roots.length === 1) return { ok: true, rootId: roots[0], redirected: true };
    return { ok: false, availableRoots: roots };
  }

  private assignWaitingClients(attachment: RootAttachment): void {
    for (const client of this.clients) {
      if (client.assignedRoot) continue;
      if (client.requestedRoot && client.requestedRoot !== attachment.publicRootId) continue;
      client.assignedRoot = attachment.publicRootId;
      this.write(client, attachment.snapshotEnvelope());
    }
  }

  addClient(client: SseClient): void {
    this.clients.add(client);
    const choices = [...this.attachments.values()].sort((a, b) => a.publicRootId.localeCompare(b.publicRootId));
    const attachment = client.requestedRoot
      ? choices.find((item) => item.publicRootId === client.requestedRoot)
      : choices[0];
    if (attachment) {
      client.assignedRoot = attachment.publicRootId;
      this.write(client, attachment.snapshotEnvelope());
    }
  }

  removeClient(client: SseClient): void {
    this.clients.delete(client);
    if (client.drainHandler) {
      client.response.off("drain", client.drainHandler);
      client.drainHandler = undefined;
    }
  }

  broadcast(attachment: RootAttachment, envelope: DashboardEnvelope): void {
    const closed: SseClient[] = [];
    for (const client of this.clients) {
      if (client.assignedRoot !== attachment.publicRootId) continue;
      if (!this.write(client, envelope)) closed.push(client);
    }
    for (const client of closed) this.removeClient(client);
  }

  private write(client: SseClient, envelope: DashboardEnvelope): boolean {
    if (client.response.destroyed || client.response.writableEnded) return false;
    if (client.backpressured) {
      // Do not accumulate token-rate deltas behind a slow browser. The current
      // projection remains authoritative, so one replacement snapshot after
      // `drain` catches the client up without a cursor gap or reconnect loop.
      client.needsResync = true;
      return true;
    }
    const data = `id: ${envelope.eventId}\ndata: ${JSON.stringify(envelope)}\n\n`;
    this.writeFrame(client, data);
    return true;
  }

  private writeFrame(client: SseClient, data: string): void {
    client.lastWriteAt = Date.now();
    if (client.response.write(data)) return;

    client.backpressured = true;
    const onDrain = () => {
      client.drainHandler = undefined;
      client.backpressured = false;
      if (!this.clients.has(client) || client.response.destroyed || client.response.writableEnded) return;
      if (!client.needsResync) return;
      client.needsResync = false;
      const attachment = client.assignedRoot
        ? [...this.attachments.values()].find((item) => item.publicRootId === client.assignedRoot)
        : undefined;
      if (attachment) this.write(client, attachment.snapshotEnvelope());
    };
    client.drainHandler = onDrain;
    client.response.once("drain", onDrain);
  }

  private heartbeatClients(): void {
    const now = Date.now();
    for (const client of this.clients) {
      if (client.response.destroyed || client.response.writableEnded) {
        this.removeClient(client);
        continue;
      }
      if (client.backpressured || now - client.lastWriteAt < SSE_HEARTBEAT_MS) continue;
      this.writeFrame(client, `: keepalive ${now}\n\n`);
    }
  }

  health(): unknown {
    const rosterAgeMs = this.lastRosterSuccessAt ? Math.max(0, Date.now() - Date.parse(this.lastRosterSuccessAt)) : null;
    const memory = process.memoryUsage();
    const heapLimit = getHeapStatistics().heap_size_limit;
    return {
      ok: this.client.isConnected,
      source: "daemon",
      protocol: this.hello ? {
        name: this.hello.protocol.name,
        version: this.hello.protocol.version,
        schemaId: this.hello.schemaId,
        schemaRevision: this.hello.schemaRevision,
        appVersion: this.hello.appVersion,
      } : null,
      roots: [...this.attachments.values()].map((attachment) => ({
        id: attachment.publicRootId,
        lifecycle: attachment.summary.lifecycle,
        activity: attachment.summary.activity,
        depth: 0,
        output: attachment.outputStats(),
        agentPool: deriveAgentPoolHealth(attachment.projection, new Date().toISOString()),
      })),
      clients: this.clients.size,
      redaction: "credential-filtered-local-transcript; reasoning-protected",
      completeness: {
        activeRootRoster: rosterAgeMs !== null && rosterAgeMs <= ROSTER_STALE_MS
          ? "complete-at-last-poll"
          : "temporarily-stale-last-known-good",
        projection: "atomic-attach-and-resync",
        deltas: "sequenced-live-upserts",
        historicalReplay: "persisted-local-journal-plus-periodic-snapshots",
        sensitiveContent: "prompts and credential-filtered tool payloads included on authenticated loopback; raw hidden reasoning never emitted",
      },
      recoveries: {
        count: this.recoveryCount,
        lastReason: this.lastRecoveryReason,
      },
      roster: {
        consecutiveFailures: this.rosterFailures,
        lastSuccessAt: this.lastRosterSuccessAt,
        lastFailureAt: this.lastRosterFailureAt,
        ageMs: rosterAgeMs,
        state: rosterAgeMs !== null && rosterAgeMs <= ROSTER_STALE_MS ? "current" : "temporarily_stale",
      },
      persistence: this.persistenceHealth,
      memory: {
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        heapLimit,
        rss: memory.rss,
        external: memory.external,
        heapRatio: heapLimit > 0 ? memory.heapUsed / heapLimit : null,
        gracefulRestartRatio: GRACEFUL_RESTART_HEAP_RATIO,
      },
      lastError: this.lastError,
    };
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.rosterTimer) clearInterval(this.rosterTimer);
    if (this.usageTimer) clearInterval(this.usageTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.unsubscribeRaw?.();
    this.unsubscribeClose?.();
    for (const client of this.clients) {
      this.removeClient(client);
      client.response.end();
    }
    await Promise.allSettled([...this.attachments.values()].map((attachment) => attachment.dispose()));
    await this.history.close();
    this.client.close();
  }
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const bridge = new PrimeDaemonBridge(options);
  await bridge.start();

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${HOST}:${options.port}`}`);
    const origin = request.headers.origin;
    if (origin && origin !== ALLOWED_ORIGIN) {
      response.writeHead(403, { "content-type": "application/json", vary: "Origin" });
      response.end(JSON.stringify({ error: "origin_not_allowed" }));
      return;
    }
    const cors = origin === ALLOWED_ORIGIN
      ? {
          "access-control-allow-origin": ALLOWED_ORIGIN,
          "access-control-expose-headers": "x-recursopus-root-redirect",
          vary: "Origin",
        }
      : { vary: "Origin" };
    if (request.method === "OPTIONS") {
      response.writeHead(204, { ...cors, "access-control-allow-methods": "GET", "access-control-max-age": "600" });
      response.end();
      return;
    }
    if (request.method !== "GET") {
      response.writeHead(405, { ...cors, allow: "GET, OPTIONS" });
      response.end();
      return;
    }
    if (url.pathname === "/health") {
      response.writeHead(200, { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify(bridge.health()));
      return;
    }
    if (url.pathname !== "/events") {
      response.writeHead(404, { ...cors, "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    if (url.searchParams.get("token") !== options.token) {
      response.writeHead(401, { ...cors, "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const requestedRoot = url.searchParams.get("root") ?? undefined;
    const rootResolution = requestedRoot ? bridge.resolveRequestedRoot(requestedRoot) : undefined;
    if (rootResolution && !rootResolution.ok) {
      response.writeHead(409, { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({
        error: "root_not_found",
        requestedRoot,
        availableRoots: rootResolution.availableRoots,
      }));
      return;
    }
    response.writeHead(200, {
      ...cors,
      ...(rootResolution?.redirected ? { "x-recursopus-root-redirect": rootResolution.rootId } : {}),
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const client: SseClient = {
      response,
      requestedRoot: rootResolution?.rootId ?? requestedRoot,
      backpressured: false,
      needsResync: false,
      lastWriteAt: Date.now(),
    };
    response.write("retry: 1000\n: recursopus connected\n\n");
    bridge.addClient(client);
    request.once("close", () => bridge.removeClient(client));
  });

  server.listen(options.port, HOST);
  await once(server, "listening");
  const eventsUrl = `http://${HOST}:${options.port}/events?token=${encodeURIComponent(options.token)}`;
  const dashboardUrl = `${ALLOWED_ORIGIN}/?telemetry=${encodeURIComponent(eventsUrl)}`;
  process.stdout.write(`Recursopus bridge for Prime Agent: http://${HOST}:${options.port}/health\n`);
  process.stdout.write(`Dashboard: ${dashboardUrl}\n`);
  process.stdout.write(`CORS: ${ALLOWED_ORIGIN}; bind: ${HOST}; transcript: prompts + credential-filtered tool payloads; reasoning protected\n`);

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(memoryTimer);
    server.close();
    await bridge.close();
  };
  const memoryTimer = setInterval(() => {
    const heapLimit = getHeapStatistics().heap_size_limit;
    const heapUsed = process.memoryUsage().heapUsed;
    if (heapLimit <= 0 || heapUsed / heapLimit < GRACEFUL_RESTART_HEAP_RATIO || shuttingDown) return;
    process.stderr.write(
      `[recursopus] telemetry bridge heap reached ${Math.round((heapUsed / heapLimit) * 100)}%; `
      + "checkpointing and requesting a supervised restart.\n",
    );
    const forcedExit = setTimeout(() => process.exit(75), 10_000);
    forcedExit.unref();
    void shutdown().finally(() => process.exit(75));
  }, MEMORY_WATCH_MS);
  memoryTimer.unref();
  process.once("SIGINT", () => void shutdown().finally(() => process.exit(0)));
  process.once("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
