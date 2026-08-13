import { randomBytes, randomUUID, createHash } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import type { AgentConnectionRlmChildAgentSnapshot } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import type { SessionSummary } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js";
import { freezeArtifacts, validateArtifactBoundary } from "./artifact-integrity.js";
import { opaqueId } from "./prime-daemon-contract.js";
import {
  createRunState,
  evaluateCleanupBarrier,
  evaluateCompactionWatchdog,
  resolveRootStart,
  transitionResultDelivery,
  validateRunSpecification,
  type ChildBarrierObservation,
  type ExistingRoot,
  type RecursopusRunSpecification,
  type RecursopusRunState,
  type ResultDeliveryState,
  type TopologyManifest,
} from "./run-controller-contract.js";
import {
  preflightJournalDirectory,
  resolveRuntimeDirectory,
  writeRunState,
} from "./run-state-store.js";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DASHBOARD_PORT = 3000;
const DEFAULT_JOIN_TIMEOUT_MS = 6 * 60 * 60 * 1_000;
const DEFAULT_COMPACTION_STALL_MS = 2 * 60_000;
const MAX_COMPACTION_RECOVERIES = 1;
const MAX_PROCESS_LOG_BYTES = 16 * 1024 * 1024;

interface CliOptions {
  specificationPath: string;
  dashboardPort: number;
  bridgePort: number;
  socketPath: string;
  openBrowser: boolean;
  modelProbe: boolean;
}

interface AuthenticationPreflight {
  provider: string;
  account: string;
  authentication: "subscription-oauth" | "api-key" | "unknown";
  refresh: "available" | "not-reported";
  model: string;
  reasoning: string;
  serviceTier: string;
  maxDepth: number;
  modelProbe: "passed" | "skipped";
}

interface StartedProcess {
  label: string;
  child: ChildProcess;
}

function parseOptions(argv: readonly string[]): CliOptions {
  const specificationPath = argv.find((value) => !value.startsWith("--"));
  if (!specificationPath) {
    throw new Error(
      "Usage: npm run run -- <recursopus-run.json> [--dashboard-port 3000] [--bridge-port 4319] [--socket path] [--no-open] [--skip-model-probe]",
    );
  }
  let dashboardPort = DEFAULT_DASHBOARD_PORT;
  let bridgePort = 0;
  let socketPath = process.platform === "win32"
    ? "\\\\.\\pipe\\recursopus-prime-agent"
    : join(resolveRuntimeDirectory(), "prime-daemon.sock");
  let openBrowser = true;
  let modelProbe = true;
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === "--dashboard-port" && value) {
      dashboardPort = Number(value);
      index += 1;
    } else if (name === "--bridge-port" && value) {
      bridgePort = Number(value);
      index += 1;
    } else if (name === "--socket" && value) {
      socketPath = value;
      index += 1;
    } else if (name === "--no-open") {
      openBrowser = false;
    } else if (name === "--skip-model-probe") {
      modelProbe = false;
    }
  }
  for (const [label, port] of [["dashboard", dashboardPort], ["bridge", bridgePort]] as const) {
    if (!Number.isInteger(port) || port < 0 || port > 65_535 || (label === "dashboard" && port === 0)) {
      throw new Error(`${label} port must be an integer from ${label === "dashboard" ? 1 : 0} to 65535.`);
    }
  }
  return { specificationPath: resolve(specificationPath), dashboardPort, bridgePort, socketPath, openBrowser, modelProbe };
}

async function availablePort(requested: number): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(requested, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : requested;
      server.close((error) => error ? reject(error) : resolvePort(port));
    });
  });
}

function resolveCodexBinary(): string {
  if (process.env.CODEX_BIN) return resolve(process.env.CODEX_BIN);
  const local = resolve(
    REPOSITORY_ROOT,
    "designer/node_modules/.bin",
    process.platform === "win32" ? "codex.cmd" : "codex",
  );
  if (existsSync(local)) return local;
  return process.platform === "win32" ? "codex.cmd" : "codex";
}

function runSync(command: string, args: readonly string[], cwd = REPOSITORY_ROOT): string {
  const result = spawnSync(command, [...args], {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32" && command.toLowerCase().endsWith(".cmd"),
    windowsHide: true,
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || "unknown failure").trim();
    throw new Error(`${command} ${args.join(" ")} failed: ${detail}`);
  }
  return (result.stdout || result.stderr).trim();
}

function findEmail(value: unknown, depth = 0): string | undefined {
  if (depth > 8 || value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const direct = value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
    if (direct) return direct;
    const segments = value.split(".");
    if (segments.length === 3) {
      try {
        const payload = JSON.parse(Buffer.from(segments[1], "base64url").toString("utf8")) as unknown;
        return findEmail(payload, depth + 1);
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const email = findEmail(entry, depth + 1);
      if (email) return email;
    }
    return undefined;
  }
  if (typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      const email = findEmail(entry, depth + 1);
      if (email) return email;
    }
  }
  return undefined;
}

function maskedAccountHint(): string {
  const authPath = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json");
  try {
    const email = findEmail(JSON.parse(readFileSync(authPath, "utf8")) as unknown);
    if (!email) return "authenticated account (identifier not reported)";
    const [local, domain] = email.split("@");
    const masked = local.length <= 2 ? `${local[0] ?? "*"}*` : `${local.slice(0, 2)}***${local.slice(-1)}`;
    return `${masked}@${domain}`;
  } catch {
    return "authenticated account (identifier not reported)";
  }
}

function authenticationPreflight(
  specification: RecursopusRunSpecification,
  runModelProbe: boolean,
): AuthenticationPreflight {
  const provider = specification.prime.provider;
  if (provider !== "openai-codex") {
    if (!process.env.OPENAI_API_KEY) {
      throw new Error(`Provider ${provider} requires an explicitly configured credential before launch.`);
    }
    return {
      provider,
      account: "API credential configured",
      authentication: "api-key",
      refresh: "not-reported",
      model: specification.prime.model,
      reasoning: specification.prime.reasoning,
      serviceTier: specification.prime.serviceTier,
      maxDepth: specification.prime.maxDepth,
      modelProbe: "skipped",
    };
  }

  const codex = resolveCodexBinary();
  const status = runSync(codex, ["login", "status"]);
  if (!/logged in/i.test(status) || /not logged in/i.test(status)) {
    throw new Error("Codex OAuth preflight failed. Run `codex login` for the account Prime Agent should use.");
  }
  if (runModelProbe) {
    runSync(codex, [
      "exec",
      "--ephemeral",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "--model",
      specification.prime.model,
      "-c",
      `model_reasoning_effort="${specification.prime.reasoning}"`,
      "Reply with READY only. Do not inspect or modify files.",
    ]);
  }
  return {
    provider,
    account: maskedAccountHint(),
    authentication: "subscription-oauth",
    refresh: "available",
    model: specification.prime.model,
    reasoning: specification.prime.reasoning,
    serviceTier: specification.prime.serviceTier,
    maxDepth: specification.prime.maxDepth,
    modelProbe: runModelProbe ? "passed" : "skipped",
  };
}

function printPreflight(preflight: AuthenticationPreflight): void {
  const rows = [
    ["Provider", preflight.provider],
    ["Account", preflight.account],
    ["Authentication", preflight.authentication],
    ["Refresh", preflight.refresh],
    ["Model", preflight.model],
    ["Reasoning", preflight.reasoning],
    ["Service tier", preflight.serviceTier],
    ["Recursion depth", String(preflight.maxDepth)],
    ["Model probe", preflight.modelProbe],
  ];
  process.stdout.write(`${rows.map(([label, value]) => `${label.padEnd(16)} ${value}`).join("\n")}\n`);
}

function spawnLogged(
  command: string,
  args: readonly string[],
  label: string,
  logDirectory: string,
  environment: NodeJS.ProcessEnv = process.env,
): StartedProcess {
  const child = spawn(command, [...args], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    detached: false,
    shell: process.platform === "win32" && command.toLowerCase().endsWith(".cmd"),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  attachBoundedLog(child.stdout, join(logDirectory, `${label}.out.log`));
  attachBoundedLog(child.stderr, join(logDirectory, `${label}.err.log`));
  return { label, child };
}

function attachBoundedLog(
  stream: NodeJS.ReadableStream | null,
  path: string,
  maximumBytes = MAX_PROCESS_LOG_BYTES,
): void {
  if (!stream) return;
  let queue = Promise.resolve();
  stream.on("data", (value: Buffer | string) => {
    const received = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const chunk = received.length > maximumBytes ? received.subarray(received.length - maximumBytes) : received;
    queue = queue.then(async () => {
      const current = await stat(path).then((entry) => entry.size).catch(() => 0);
      if (current + chunk.length > maximumBytes) {
        const archive = `${path}.1`;
        await rm(archive, { force: true });
        await rename(path, archive).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      await appendFile(path, chunk, { mode: 0o600 });
    }).catch((error: unknown) => {
      process.stderr.write(`Log writer failed for ${path}: ${error instanceof Error ? error.message : String(error)}\n`);
    });
  });
}

async function waitForHealth(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "not reachable";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.ok) return;
      last = `${response.status} ${response.statusText}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  throw new Error(`Readiness gate timed out for ${url}: ${last}`);
}

function sessionRoots(sessions: readonly SessionSummary[]): ExistingRoot[] {
  return sessions.flatMap((summary) => summary.activeSessionId && summary.runtimeKind !== "subagent" && (summary.rlmDepth ?? 0) === 0
    ? [{
        sessionId: summary.sessionId,
        activeSessionId: summary.activeSessionId,
        runtimeName: summary.sessionName ?? summary.firstMessage ?? summary.sessionId,
        lifecycle: summary.lifecycle,
        activity: summary.activity,
      }]
    : []);
}

async function listSessions(client: DaemonClient): Promise<SessionSummary[]> {
  const response = await client.request({ type: "list", includeClientOwned: false });
  if (!response.success) throw new Error(response.error);
  const value = response.data as { sessions?: unknown } | undefined;
  if (!value || !Array.isArray(value.sessions)) throw new Error("Prime daemon list response is malformed.");
  return value.sessions as SessionSummary[];
}

async function waitForRootRelease(client: DaemonClient, activeSessionId: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await listSessions(client)).some((session) => session.activeSessionId === activeSessionId)) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  throw new Error(`Timed out waiting for Prime to release root ${activeSessionId}.`);
}

async function createOrResolveRoot(
  client: DaemonClient,
  specification: RecursopusRunSpecification,
): Promise<{ summary: ExistingRoot; created: boolean }> {
  const resolution = resolveRootStart(
    sessionRoots(await listSessions(client)),
    specification.name,
    specification.prime.rootMode,
  );
  if (resolution.action === "resume") return { summary: resolution.root, created: false };
  if (resolution.action === "replace") {
    const killed = await client.request({ type: "kill", activeSessionId: resolution.root.activeSessionId });
    if (!killed.success) throw new Error(killed.error);
    await waitForRootRelease(client, resolution.root.activeSessionId);
  }
  const created = await client.request({
    type: "create",
    lifecycle: "resident",
    name: resolution.runtimeName,
    config: {
      cwd: resolve(specification.cwd),
      provider: specification.prime.provider,
      model: specification.prime.model,
      thinking: specification.prime.reasoning,
      executionMode: "print",
      noContextFiles: false,
      telemetryDisabled: true,
    },
  });
  if (!created.success) throw new Error(created.error);
  const data = created.data as { activeSessionId?: string; sessionId?: string } | undefined;
  if (!data?.activeSessionId) throw new Error("Prime did not return an active session ID for the root.");
  return {
    created: true,
    summary: {
      sessionId: data.sessionId ?? data.activeSessionId,
      activeSessionId: data.activeSessionId,
      runtimeName: resolution.runtimeName,
      lifecycle: "live",
      activity: "idle",
    },
  };
}

function topologyForPhase(
  topology: TopologyManifest | undefined,
  roleIds: readonly string[] | undefined,
): TopologyManifest | undefined {
  if (!topology || !roleIds || roleIds.length === 0) return topology;
  const wanted = new Set(roleIds);
  const byId = new Map(topology.roles.map((role) => [role.id, role]));
  for (const roleId of [...wanted]) {
    let cursor = byId.get(roleId);
    while (cursor?.parentRoleId) {
      wanted.add(cursor.parentRoleId);
      cursor = byId.get(cursor.parentRoleId);
    }
  }
  const selected = topology.roles.filter((role) => wanted.has(role.id));
  const childCounts = new Map(selected.map((role) => [role.id, 0]));
  for (const role of selected) {
    if (role.parentRoleId && childCounts.has(role.parentRoleId)) {
      childCounts.set(role.parentRoleId, (childCounts.get(role.parentRoleId) ?? 0) + 1);
    }
  }
  return { roles: selected.map((role) => ({ ...role, expectedChildCount: childCounts.get(role.id) ?? 0 })) };
}

function childObservations(
  children: readonly AgentConnectionRlmChildAgentSnapshot[],
  topology: TopologyManifest | undefined,
  seen: Map<string, ChildBarrierObservation>,
): ChildBarrierObservation[] {
  const rolesByName = new Map(topology?.roles.map((role) => [role.runtimeName, role]) ?? []);
  const roleByChildId = new Map<string, string>();
  for (const child of children) {
    const role = rolesByName.get(child.sessionName ?? child.label);
    if (role) roleByChildId.set(child.id, role.id);
  }
  const currentIds = new Set(children.map((child) => child.id));
  for (const child of children) {
    const runtimeName = child.sessionName ?? child.label;
    const role = rolesByName.get(runtimeName);
    const previous = seen.get(child.id);
    let resultState: ResultDeliveryState = previous?.resultState ?? "running";
    if ((child.repliedSinceTask || Boolean(child.answerPreview)) && resultState === "running") {
      resultState = transitionResultDelivery(resultState, "submit");
    }
    if (resultState === "result_submitted") resultState = transitionResultDelivery(resultState, "acknowledge");
    seen.set(child.id, {
      id: child.id,
      logicalRoleId: role?.id,
      runtimeName,
      parentRoleId: child.parentId ? roleByChildId.get(child.parentId) ?? null : role?.parentRoleId ?? null,
      depth: role?.depth ?? 1,
      status: child.status,
      leaseAttached: Boolean(child.activeSessionId),
      resultState,
      closing: false,
    });
  }
  for (const [id, child] of seen) {
    if (currentIds.has(id)) continue;
    seen.set(id, {
      ...child,
      leaseAttached: false,
      closing: false,
      status: child.status === "queued" || child.status === "running" ? "done" : child.status,
    });
  }
  return [...seen.values()];
}

async function persistState(path: string, state: RecursopusRunState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  await writeRunState(path, state);
}

async function monitorPhase(
  client: DaemonClient,
  connection: DaemonAgentConnection,
  specification: RecursopusRunSpecification,
  state: RecursopusRunState,
  statePath: string,
  phaseIndex: number,
): Promise<void> {
  const phaseSpec = specification.phases?.[phaseIndex];
  const phase = state.phases[phaseIndex];
  const topology = topologyForPhase(specification.topology, phaseSpec?.topologyRoleIds);
  const seen = new Map<string, ChildBarrierObservation>();
  const retried = new Set<string>();
  let compactionStartedAt: number | null = null;
  let compactionLastProgressAt: number | null = null;
  let lastMessageCount = -1;
  let recoveryAttempts = 0;
  let idleSince: number | null = null;
  const deadline = Date.now() + DEFAULT_JOIN_TIMEOUT_MS;
  phase.status = "running";
  phase.startedAt ??= new Date().toISOString();
  phase.harnessDigestsConsumed = [...new Set(topology?.roles.flatMap((role) => role.requiredHarnessDigests) ?? [])];
  await persistState(statePath, state);

  while (Date.now() < deadline) {
    const snapshot = await connection.getInitialSnapshot();
    const now = Date.now();
    if (snapshot.state.isCompacting) {
      compactionStartedAt ??= now;
      if (snapshot.state.messageCount !== lastMessageCount) compactionLastProgressAt = now;
    } else {
      compactionStartedAt = null;
      compactionLastProgressAt = null;
    }
    lastMessageCount = snapshot.state.messageCount;
    const watchdog = evaluateCompactionWatchdog(
      {
        compacting: snapshot.state.isCompacting,
        startedAt: compactionStartedAt,
        lastProgressAt: compactionLastProgressAt,
        phaseBlocked: true,
        recoveryAttempts,
      },
      now,
      DEFAULT_COMPACTION_STALL_MS,
      MAX_COMPACTION_RECOVERIES,
    );
    if (watchdog.action === "escalate") throw new Error(watchdog.reason);
    if (watchdog.action === "checkpoint_abort_resume") {
      phase.status = "barrier";
      await persistState(statePath, state);
      await connection.abortCompaction();
      recoveryAttempts += 1;
      state.continuationRevision += 1;
      await persistState(statePath, state);
      await connection.steer(phaseSpec?.continuation ?? "Resume the pending workflow phase from the last durable checkpoint.");
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
      continue;
    }

    const observations = childObservations(snapshot.children ?? [], topology, seen);
    for (const child of snapshot.children ?? []) {
      const observation = seen.get(child.id);
      if (
        observation
        && (child.status === "done" || child.status === "error" || child.status === "cancelled")
        && observation.resultState === "running"
        && child.activeSessionId
        && !retried.has(child.id)
      ) {
        retried.add(child.id);
        await client.request({
          type: "send_message",
          targetActiveSessionId: child.activeSessionId,
          fromActiveSessionId: state.activeSessionId ?? undefined,
          message: "Submit the required structured result to your parent now, then wait for acknowledgement.",
        });
      }
    }

    const barrier = evaluateCleanupBarrier(observations, topology);
    const busy = snapshot.state.isStreaming
      || snapshot.state.isCompacting
      || snapshot.state.isBashRunning
      || (snapshot.children ?? []).some((child) => child.status === "queued" || child.status === "running");
    if (!busy && barrier.ready) {
      idleSince ??= now;
      if (now - idleSince >= 2_000) {
        phase.topologyGateComplete = true;
        phase.cleanupComplete = true;
        phase.status = "complete";
        phase.completedAt = new Date().toISOString();
        if (specification.artifacts && phaseSpec?.requiredArtifacts?.length) {
          phase.artifacts = await freezeArtifacts(
            specification.artifacts.visibleRoot,
            phaseSpec.requiredArtifacts,
          );
        }
        await persistState(statePath, state);
        return;
      }
    } else {
      idleSince = null;
      phase.status = "barrier";
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
  }
  throw new Error(`Phase ${phase.id} exceeded its ${DEFAULT_JOIN_TIMEOUT_MS}-millisecond controller timeout.`);
}

function openDashboard(url: string): void {
  if (process.platform === "win32") {
    spawn("cmd.exe", ["/d", "/s", "/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  }
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const specification = validateRunSpecification(JSON.parse(await readFile(options.specificationPath, "utf8")) as unknown);
  if (specification.artifacts) validateArtifactBoundary(specification.artifacts);

  const runtimeRoot = resolveRuntimeDirectory();
  const runId = randomUUID();
  const runDirectory = resolve(runtimeRoot, "controller", runId);
  await mkdir(runDirectory, { recursive: true });
  await preflightJournalDirectory(runDirectory);
  const descriptorKey = createHash("sha256").update(options.socketPath).digest("hex").slice(0, 12);
  const primeAgentDir = resolve(process.env.PRIME_AGENT_CODING_AGENT_DIR || join(homedir(), ".prime", "agent"));
  await preflightJournalDirectory(join(primeAgentDir, "daemon-workers", descriptorKey));

  runSync(process.execPath, [resolve(REPOSITORY_ROOT, "scripts/setup-prime-agent.mjs")]);
  runSync(process.execPath, [resolve(REPOSITORY_ROOT, "scripts/configure-prime-oauth.mjs")]);
  runSync(process.execPath, [resolve(REPOSITORY_ROOT, "scripts/doctor.mjs")]);
  const auth = authenticationPreflight(specification, options.modelProbe);
  printPreflight(auth);

  const bridgePort = await availablePort(options.bridgePort);
  const token = randomBytes(24).toString("base64url");
  const eventsUrl = `http://127.0.0.1:${bridgePort}/events?token=${encodeURIComponent(token)}`;
  const baseDashboard = `http://localhost:${options.dashboardPort}`;
  const started: StartedProcess[] = [];
  let createdRoot: ExistingRoot | undefined;
  let client: DaemonClient | undefined;
  let connection: DaemonAgentConnection | undefined;
  const state = createRunState(specification, {
    runId,
    runtimeName: specification.name,
    socketPath: options.socketPath,
    bridgePort,
    now: new Date().toISOString(),
  });
  const statePath = join(runDirectory, "run-state.json");
  await persistState(statePath, state);

  try {
    try {
      await waitForHealth(`${baseDashboard}/api/health`, 1_000);
    } catch {
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      started.push(spawnLogged(npm, ["run", "dev"], "dashboard", runDirectory));
      await waitForHealth(`${baseDashboard}/api/health`, 30_000);
    }

    const tsx = resolve(REPOSITORY_ROOT, "upstream/prime-agent/node_modules/tsx/dist/cli.mjs");
    const environment = { ...process.env };
    if (process.platform === "win32") {
      const shim = resolve(REPOSITORY_ROOT, "scripts/windows-directory-fsync-shim.mjs");
      environment.NODE_OPTIONS = `${environment.NODE_OPTIONS ?? ""} --import=${pathToFileURL(shim).href}`.trim();
    }
    started.push(spawnLogged(
      process.execPath,
      [
        tsx,
        resolve(REPOSITORY_ROOT, "scripts/prime-daemon-bridge.ts"),
        "--port",
        String(bridgePort),
        "--socket",
        options.socketPath,
        "--token",
        token,
        "--state-dir",
        join(runtimeRoot, "bridge"),
        "--run-state",
        statePath,
        "--max-journal-bytes",
        String(specification.retention.maxJournalBytes),
        "--max-run-bytes",
        String(specification.retention.maxRunBytes),
        "--max-total-bytes",
        String(specification.retention.maxTotalBytes),
        "--minimum-free-bytes",
        String(specification.retention.minimumFreeBytes),
      ],
      "bridge",
      runDirectory,
      environment,
    ));
    await waitForHealth(`http://127.0.0.1:${bridgePort}/health`, 30_000);

    client = new DaemonClient(options.socketPath);
    await client.connect();
    const root = await createOrResolveRoot(client, specification);
    createdRoot = root.created ? root.summary : undefined;
    state.runtimeName = root.summary.runtimeName;
    state.rootSessionId = root.summary.sessionId;
    state.activeSessionId = root.summary.activeSessionId;
    const publicRootId = opaqueId("root", root.summary.sessionId);
    const rootedEventsUrl = `${eventsUrl}&root=${encodeURIComponent(publicRootId)}`;
    state.dashboardUrl = `${baseDashboard}/?telemetry=${encodeURIComponent(rootedEventsUrl)}`;
    await persistState(statePath, state);

    connection = await DaemonAgentConnection.attach(client, root.summary.activeSessionId, {
      closeClientOnDispose: false,
      sendClientEnv: false,
      supportsExtensionUi: false,
      ownedSession: false,
    });
    await connection.setServiceTier(specification.prime.serviceTier);
    await connection.setRlmMaxDepth(specification.prime.maxDepth);
    const initialPrompt = await readFile(
      resolve(specification.phases?.[0]?.promptFile ?? specification.promptFile),
      "utf8",
    );
    await connection.prompt(initialPrompt);
    process.stdout.write(`Run state: ${statePath}\nDashboard: ${state.dashboardUrl}\n`);
    if (options.openBrowser) openDashboard(state.dashboardUrl);

    for (let phaseIndex = state.currentPhase; phaseIndex < state.phases.length; phaseIndex += 1) {
      state.currentPhase = phaseIndex;
      await monitorPhase(client, connection, specification, state, statePath, phaseIndex);
      const next = specification.phases?.[phaseIndex + 1];
      if (!next) continue;
      state.currentPhase = phaseIndex + 1;
      state.continuationRevision += 1;
      await persistState(statePath, state);
      const nextPrompt = next.promptFile
        ? await readFile(resolve(next.promptFile), "utf8")
        : next.continuation ?? "Continue with the next declared run phase using the persisted harness and identical logical topology.";
      await connection.steer(nextPrompt);
    }
  } catch (error) {
    if (createdRoot && client) {
      await client.request({ type: "kill", activeSessionId: createdRoot.activeSessionId }).catch(() => undefined);
    }
    for (const processEntry of started.reverse()) {
      processEntry.child.kill();
    }
    throw error;
  } finally {
    await connection?.dispose().catch(() => undefined);
    client?.close();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
