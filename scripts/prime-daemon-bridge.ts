import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";

import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import { defaultDaemonSocketPath } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-socket.js";
import type { DaemonEventCursor, DaemonOutbound } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-protocol.js";
import type { SessionSummary } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js";
import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import type {
  AgentConnectionEvent,
  AgentConnectionRlmChildAgentSnapshot,
  AgentConnectionSnapshot,
} from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import type { DashboardEnvelope, DashboardPayload, DashboardSnapshot } from "../app/lib/prime-telemetry.js";
import { mergeDashboardSnapshotHistory } from "../app/lib/prime-telemetry.js";
import {
  applyDashboardPayload,
  isRecord,
  makeEnvelope,
  mergeCursorWithoutRegression,
  normalizeAgentMessages,
  normalizeConnectionEvent,
  normalizeRlmChildUpdate,
  normalizeSnapshot,
  normalizeUsage,
  opaqueId,
} from "./prime-daemon-contract.js";

const HOST = "127.0.0.1";
const ALLOWED_ORIGIN = "http://localhost:3000";
const EXPECTED_PROTOCOL = 7;
const EXPECTED_SCHEMA_ID = "protocol-7-schema-14-816309b1cd50";
const ROSTER_POLL_MS = 5_000;
const USAGE_POLL_MS = 10_000;
const SSE_HEARTBEAT_MS = 15_000;

interface BridgeOptions {
  port: number;
  socketPath: string;
  token: string;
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

function parseOptions(argv: readonly string[]): BridgeOptions {
  let port = 4319;
  let socketPath = defaultDaemonSocketPath();
  let token = randomBytes(24).toString("base64url");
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
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port must be an integer from 1 to 65535");
  if (token.length < 24) throw new Error("--token must contain at least 24 characters");
  return { port, socketPath, token };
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
  private queue: Promise<void> = Promise.resolve();
  private unsubscribe?: () => void;
  private readonly childObserverPending = new Set<string>();
  private readonly childObservers = new Map<string, {
    connection: DaemonAgentConnection;
    agentId: string;
    unsubscribe: () => void;
  }>();

  private constructor(
    readonly summary: SessionSummary,
    readonly connection: DaemonAgentConnection,
    private readonly bridge: PrimeDaemonBridge,
  ) {
    this.activeSessionId = summary.activeSessionId!;
    this.publicRootId = opaqueId("root", summary.sessionId);
    this.rootAgentId = opaqueId("agent", summary.sessionId);
  }

  static async create(summary: SessionSummary, client: DaemonClient, bridge: PrimeDaemonBridge): Promise<RootAttachment> {
    const connection = await DaemonAgentConnection.attach(client, summary.activeSessionId!, {
      closeClientOnDispose: false,
      sendClientEnv: false,
      supportsExtensionUi: false,
      ownedSession: false,
    });
    const attachment = new RootAttachment(summary, connection, bridge);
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
    this.projection = this.projection
      ? mergeDashboardSnapshotHistory(this.projection, normalized.snapshot)
      : normalized.snapshot;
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
        await this.ensureChildObserver(event.event.child);
        return;
      }
      const payloads = normalizeConnectionEvent(this.publicRootId, this.rootAgentId, event, new Date().toISOString());
      for (const payload of payloads) this.emitPayload(payload);
    });
  }

  private async ensureChildObserver(child: AgentConnectionRlmChildAgentSnapshot): Promise<void> {
    if (!child?.activeSessionId || this.childObservers.has(child.activeSessionId) || this.childObserverPending.has(child.activeSessionId)) return;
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
      this.bridge.recordError(`child ${agentId}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.childObserverPending.delete(child.activeSessionId);
    }
  }

  emitPayload(payload: DashboardPayload): void {
    if (payload.type !== "stream.reset" && payload.type !== "session.closed") {
      this.projection = applyDashboardPayload(this.projection, payload);
    }
    this.sequence += 1;
    const envelope = makeEnvelope(
      this.publicRootId,
      { generation: this.adapterGeneration, sequence: this.sequence },
      payload,
    );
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
  }

  async dispose(): Promise<void> {
    this.unsubscribe?.();
    for (const observer of this.childObservers.values()) {
      observer.unsubscribe();
      await observer.connection.dispose();
    }
    this.childObservers.clear();
    await this.connection.dispose();
  }
}

class PrimeDaemonBridge {
  readonly client: DaemonClient;
  readonly attachments = new Map<string, RootAttachment>();
  readonly clients = new Set<SseClient>();
  lastError?: string;
  recoveryCount = 0;
  lastRecoveryReason?: string;
  hello?: Awaited<ReturnType<DaemonClient["waitForHello"]>>;
  private rosterTimer?: ReturnType<typeof setInterval>;
  private usageTimer?: ReturnType<typeof setInterval>;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private rosterRefresh?: Promise<void>;
  private unsubscribeRaw?: () => void;

  constructor(readonly options: BridgeOptions) {
    this.client = new DaemonClient(options.socketPath);
  }

  recordError(message: string): void {
    this.lastError = message;
    process.stderr.write(`[rlm-agent-observatory] ${message}\n`);
  }

  recordRecovery(rootPublicId: string, reason: "cursor_gap" | "generation_changed"): void {
    this.recoveryCount += 1;
    this.lastRecoveryReason = `${rootPublicId}:${reason}`;
  }

  async start(): Promise<void> {
    await this.client.connect();
    this.hello = await this.client.waitForHello();
    if (this.hello.protocol.name !== "prime-agent.daemon" || this.hello.protocol.version !== EXPECTED_PROTOCOL) {
      throw new Error(`Unsupported Prime daemon protocol ${this.hello.protocol.name}/${this.hello.protocol.version}`);
    }
    if (this.hello.schemaId !== EXPECTED_SCHEMA_ID) {
      throw new Error(`Unsupported Prime daemon schema ${this.hello.schemaId ?? "missing"}; expected ${EXPECTED_SCHEMA_ID}`);
    }
    this.unsubscribeRaw = this.client.onMessage((message) => this.observeRawMessage(message));
    await this.refreshRoster();
    this.rosterTimer = setInterval(() => this.pollRoster(), ROSTER_POLL_MS);
    this.usageTimer = setInterval(() => {
      for (const attachment of this.attachments.values()) attachment.enqueue(() => attachment.refreshUsage());
    }, USAGE_POLL_MS);
    this.heartbeatTimer = setInterval(() => this.heartbeatClients(), SSE_HEARTBEAT_MS);
  }

  private pollRoster(): void {
    // Prime's list request has a 30-second timeout. `setInterval` previously
    // started another request every two seconds while one was stalled, which
    // flooded the daemon with overlapping work. Keep roster discovery
    // single-flight so a slow daemon cannot amplify its own load.
    if (this.rosterRefresh) return;
    const refresh = this.refreshRoster();
    this.rosterRefresh = refresh;
    void refresh
      .catch((error: unknown) => this.recordError(String(error)))
      .finally(() => {
        if (this.rosterRefresh === refresh) this.rosterRefresh = undefined;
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
  }

  async refreshRoster(): Promise<void> {
    const response = await this.client.request({ type: "list", includeClientOwned: false });
    if (!response.success) throw new Error(response.error);
    const roots = validateListData(response.data).sessions.filter(isActiveRoot);
    const liveIds = new Set(roots.map((root) => root.activeSessionId!));

    for (const root of roots) {
      if (this.attachments.has(root.activeSessionId!)) continue;
      try {
        const attachment = await RootAttachment.create(root, this.client, this);
        this.attachments.set(root.activeSessionId!, attachment);
        this.assignWaitingClients(attachment);
      } catch (error) {
        this.recordError(`observer attach failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    for (const [activeSessionId, attachment] of this.attachments) {
      if (liveIds.has(activeSessionId)) continue;
      this.attachments.delete(activeSessionId);
      attachment.emitPayload({ type: "session.closed", agentId: attachment.rootAgentId, reason: "Session left the live Prime roster" });
      await attachment.dispose();
    }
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
      })),
      clients: this.clients.size,
      redaction: "credential-filtered-local-transcript; reasoning-protected",
      completeness: {
        activeRootRoster: "complete-at-last-poll",
        projection: "atomic-attach-and-resync",
        deltas: "sequenced-live-upserts",
        historicalReplay: "not-available-from-prime-daemon",
        sensitiveContent: "prompts and credential-filtered tool payloads included on authenticated loopback; raw hidden reasoning never emitted",
      },
      recoveries: {
        count: this.recoveryCount,
        lastReason: this.lastRecoveryReason,
      },
      lastError: this.lastError,
    };
  }

  async close(): Promise<void> {
    if (this.rosterTimer) clearInterval(this.rosterTimer);
    if (this.usageTimer) clearInterval(this.usageTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.unsubscribeRaw?.();
    for (const client of this.clients) {
      this.removeClient(client);
      client.response.end();
    }
    await Promise.allSettled([...this.attachments.values()].map((attachment) => attachment.dispose()));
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
      ? { "access-control-allow-origin": ALLOWED_ORIGIN, vary: "Origin" }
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
    response.writeHead(200, {
      ...cors,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const client: SseClient = {
      response,
      requestedRoot: url.searchParams.get("root") ?? undefined,
      backpressured: false,
      needsResync: false,
      lastWriteAt: Date.now(),
    };
    response.write("retry: 1000\n: rlm-agent-observatory connected\n\n");
    bridge.addClient(client);
    request.once("close", () => bridge.removeClient(client));
  });

  server.listen(options.port, HOST);
  await once(server, "listening");
  const eventsUrl = `http://${HOST}:${options.port}/events?token=${encodeURIComponent(options.token)}`;
  const dashboardUrl = `${ALLOWED_ORIGIN}/?telemetry=${encodeURIComponent(eventsUrl)}`;
  process.stdout.write(`RLM Agent Observatory bridge for Prime Agent: http://${HOST}:${options.port}/health\n`);
  process.stdout.write(`Dashboard: ${dashboardUrl}\n`);
  process.stdout.write(`CORS: ${ALLOWED_ORIGIN}; bind: ${HOST}; transcript: prompts + credential-filtered tool payloads; reasoning protected\n`);

  const shutdown = async (): Promise<void> => {
    server.close();
    await bridge.close();
  };
  process.once("SIGINT", () => void shutdown().finally(() => process.exit(0)));
  process.once("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
