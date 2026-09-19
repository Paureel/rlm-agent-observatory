import { randomBytes, randomUUID, createHash } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import type {
  AgentConnectionRlmChildAgentSnapshot,
  AgentConnectionSnapshot,
} from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import type { SessionSummary } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js";
import { digestArtifacts, freezeArtifacts, validateArtifactBoundary } from "./artifact-integrity.js";
import { bridgeNodeOptions } from "./bridge-supervisor.js";
import {
  allPhaseAssignmentsComplete,
  assignKnowledgeInputs,
  beginAssignmentAttempt,
  bindAssignmentSession,
  buildAssignmentPrompt,
  buildDispatchWavePrompt,
  createExecutionControlState,
  currentAttempt,
  ensurePhaseAssignments,
  parseResultMarker,
  parseResultReceipt,
  planDispatchWave,
  planTimedOutRedispatches,
  recordRedispatch,
  resultMarkerMatchesAttempt,
  submitAssignmentResult,
  verifyAssignmentResult,
  type ExecutionAssignment,
} from "./execution-control.js";
import { capturePrimeHarnessKnowledge, type HarnessAgentBinding } from "./harness-continuity.js";
import { opaqueId } from "./prime-daemon-contract.js";
import {
  createRunState,
  evaluateCleanupBarrier,
  evaluateCompactionWatchdog,
  evaluateTopologyAdmissionWatchdog,
  isTransientDaemonWorkerError,
  resolveRootStart,
  topologyAdmissionProgress,
  topologyRoleForRuntimeAgent,
  transitionResultDelivery,
  validateRunSpecification,
  type ChildBarrierObservation,
  type ExistingRoot,
  type RecursopusRunSpecification,
  type RecursopusRunState,
  type ResultDeliveryState,
  type TopologyManifest,
} from "./run-controller-contract.js";
import { reconcileTopologyAdmission } from "./topology-reconciler.js";
import {
  findLatestResumableRunState,
  preflightJournalDirectory,
  resolveRuntimeDirectory,
  writeRunState,
} from "./run-state-store.js";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DASHBOARD_PORT = 3000;
const DEFAULT_JOIN_TIMEOUT_MS = 6 * 60 * 60 * 1_000;
const DEFAULT_COMPACTION_STALL_MS = 2 * 60_000;
const MAX_COMPACTION_RECOVERIES = 1;
const DEFAULT_WORKER_RECOVERY_STALL_MS = 60_000;
const MAX_WORKER_RECOVERIES = 1;
const DEFAULT_TOPOLOGY_STALL_MS = 90_000;
const MAX_TOPOLOGY_RECOVERIES = 2;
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

function primeAuthPath(): string {
  return resolve(process.env.PRIME_AGENT_CODING_AGENT_DIR || join(homedir(), ".prime", "agent"), "auth.json");
}

function primeOAuthCredential(provider: string): Record<string, unknown> {
  const authPath = primeAuthPath();
  let auth: Record<string, unknown>;
  try {
    auth = JSON.parse(readFileSync(authPath, "utf8")) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `Prime Agent OAuth preflight could not read ${authPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const credential = auth[provider];
  if (!credential || typeof credential !== "object" || Array.isArray(credential)) {
    throw new Error(`Prime Agent has no stored ${provider} credential. Run Prime Agent /login first.`);
  }
  const record = credential as Record<string, unknown>;
  if (record.type !== "oauth" || typeof record.access !== "string" || typeof record.refresh !== "string") {
    throw new Error(`Prime Agent's ${provider} credential is not a usable renewable OAuth credential.`);
  }
  return record;
}

function maskedAccountHint(credential: Record<string, unknown>): string {
  try {
    const email = findEmail(credential);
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

  const credential = primeOAuthCredential(provider);
  if (runModelProbe) {
    const primeAgentRoot = resolve(REPOSITORY_ROOT, "upstream/prime-agent");
    const output = process.platform === "win32"
      ? runSync(
          resolve(process.env.ProgramFiles || "C:\\Program Files", "Git/bin/bash.exe"),
          ["./prime-agent.sh", "model", "list", specification.prime.model],
          primeAgentRoot,
        )
      : runSync(resolve(primeAgentRoot, "prime-agent.sh"), ["model", "list", specification.prime.model], primeAgentRoot);
    if (!output.includes(specification.prime.model) || !output.includes(provider)) {
      throw new Error(`Prime Agent model preflight did not find ${provider}/${specification.prime.model}.`);
    }
  }
  return {
    provider,
    account: maskedAccountHint(credential),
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
  const roleByChildId = new Map<string, string>();
  for (const child of children) {
    const role = topology ? topologyRoleForRuntimeAgent(child, topology) : undefined;
    if (role) roleByChildId.set(child.id, role.id);
  }
  const currentIds = new Set(children.map((child) => child.id));
  for (const child of children) {
    const runtimeName = child.sessionName ?? child.label;
    const role = topology ? topologyRoleForRuntimeAgent(child, topology) : undefined;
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

function messageText(message: unknown): string {
  if (!message || typeof message !== "object" || Array.isArray(message)) return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => {
      if (!part || typeof part !== "object" || Array.isArray(part)) return [];
      const record = part as Record<string, unknown>;
      return record.type === "text" && typeof record.text === "string" ? [record.text] : [];
    })
    .join("\n");
}

async function latestAssistantText(connection: DaemonAgentConnection): Promise<string | undefined> {
  const context = await connection.getSessionContext();
  for (let index = context.messages.length - 1; index >= 0; index -= 1) {
    const message = context.messages[index] as unknown as { role?: string };
    if (message.role !== "assistant") continue;
    const text = messageText(message);
    if (text) return text;
  }
  return undefined;
}

function rootArtifactDirectory(snapshot: AgentConnectionSnapshot): string | undefined {
  const sessionDir = snapshot.state.sessionDir;
  const sessionId = snapshot.state.sessionId;
  return sessionDir && sessionId ? join(dirname(sessionDir), "session-artifacts", sessionId) : undefined;
}

function executionBindings(
  state: RecursopusRunState,
  snapshot: AgentConnectionSnapshot,
  topology: TopologyManifest,
  phaseId: string,
): HarnessAgentBinding[] {
  if (!state.execution || !state.rootSessionId) return [];
  const bindings: HarnessAgentBinding[] = [];
  const rootRole = topology.roles.find((role) => role.parentRoleId === null);
  if (rootRole) {
    const assignment = state.execution.assignments.find((candidate) => candidate.phaseId === phaseId && candidate.roleId === rootRole.id);
    bindings.push({
      roleId: rootRole.id,
      runtimeName: rootRole.runtimeName,
      sessionId: state.rootSessionId,
      sessionArtifactDir: rootArtifactDirectory(snapshot),
      assignmentId: assignment?.id ?? null,
      attemptId: assignment ? currentAttempt(assignment)?.id ?? null : null,
    });
  }
  for (const child of snapshot.children ?? []) {
    const role = topologyRoleForRuntimeAgent(child, topology);
    if (!role) continue;
    const assignment = state.execution.assignments.find((candidate) => candidate.phaseId === phaseId && candidate.roleId === role.id);
    bindings.push({
      roleId: role.id,
      runtimeName: role.runtimeName,
      sessionId: child.id,
      sessionArtifactDir: child.sessionDir,
      assignmentId: assignment?.id ?? null,
      attemptId: assignment ? currentAttempt(assignment)?.id ?? null : null,
    });
  }
  return bindings;
}

function syncExecutionSessions(
  state: RecursopusRunState,
  snapshot: AgentConnectionSnapshot,
  topology: TopologyManifest,
  phaseId: string,
  now: string,
): void {
  if (!state.execution || !state.rootSessionId) return;
  const rootRole = topology.roles.find((role) => role.parentRoleId === null);
  if (rootRole) {
    bindAssignmentSession(
      state.execution,
      rootRole.id,
      { sessionId: state.rootSessionId, activeSessionId: state.activeSessionId },
      now,
      phaseId,
    );
  }
  for (const child of snapshot.children ?? []) {
    const role = topologyRoleForRuntimeAgent(child, topology);
    if (!role) continue;
    bindAssignmentSession(
      state.execution,
      role.id,
      { sessionId: child.id, activeSessionId: child.activeSessionId },
      now,
      phaseId,
    );
  }
}

async function readResultReceipt(path: string): Promise<ReturnType<typeof parseResultReceipt> | undefined> {
  try {
    return parseResultReceipt(JSON.parse(await readFile(path, "utf8")) as unknown);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function reconcileExecutionResults(
  connection: DaemonAgentConnection,
  specification: RecursopusRunSpecification,
  state: RecursopusRunState,
  statePath: string,
  snapshot: AgentConnectionSnapshot,
  topology: TopologyManifest,
  phaseId: string,
  observedAt: string,
): Promise<void> {
  if (!state.execution) return;
  const rootRole = topology.roles.find((role) => role.parentRoleId === null);
  const childByRole = new Map(
    (snapshot.children ?? []).flatMap((child) => {
      const role = topologyRoleForRuntimeAgent(child, topology);
      return role ? [[role.id, child] as const] : [];
    }),
  );
  let rootOutput: string | undefined;
  for (const assignment of state.execution.assignments.filter((candidate) => candidate.phaseId === phaseId)) {
    if (assignment.state === "working") {
      const attempt = currentAttempt(assignment);
      if (!attempt) continue;
      let output: string | undefined;
      let observedSessionId: string | undefined;
      if (assignment.roleId === rootRole?.id) {
        rootOutput ??= await latestAssistantText(connection);
        output = rootOutput;
        observedSessionId = state.rootSessionId ?? undefined;
      } else {
        const child = childByRole.get(assignment.roleId);
        if (child?.id !== attempt.agentSessionId) continue;
        output = child.answerPreview;
        observedSessionId = child.id;
      }
      const marker = parseResultMarker(output);
      if (!marker || !observedSessionId) continue;
      // A new receipt can arrive before the daemon replaces an older answer preview.
      // Wait for this attempt's marker; never admit a stale or relayed result as its own.
      if (!resultMarkerMatchesAttempt(assignment, marker, observedSessionId)) continue;
      const receipt = await readResultReceipt(attempt.receiptPath);
      if (!receipt) continue;
      submitAssignmentResult(state.execution, assignment.id, marker, receipt, observedSessionId, observedAt);
      await persistState(statePath, state);
    }
    if (assignment.state === "result_submitted") {
      const artifacts = await digestArtifacts(
        specification.artifacts?.visibleRoot ?? specification.cwd,
        assignment.expectedArtifacts,
      );
      verifyAssignmentResult(
        state.execution,
        assignment.id,
        artifacts.map(({ logicalPath, sha256, bytes }) => ({ logicalPath, sha256, bytes })),
        observedAt,
      );
      await persistState(statePath, state);
    }
  }
}

async function dispatchAssignments(
  connection: DaemonAgentConnection,
  state: RecursopusRunState,
  statePath: string,
  topology: TopologyManifest,
  assignments: readonly ExecutionAssignment[],
  resultDirectory: string,
  now: string,
  redispatch = false,
): Promise<void> {
  if (!state.execution || assignments.length === 0) return;
  for (const assignment of assignments) {
    assignKnowledgeInputs(state.execution, assignment);
    if (redispatch) recordRedispatch(state.execution, assignment.id, now);
    else beginAssignmentAttempt(state.execution, assignment.id, resultDirectory, now);
  }
  // Write the dispatch intent before sending anything. A crash after this point
  // reuses the same attempt nonce, so acceptance is exactly-once even if the
  // control message itself must be delivered again.
  await persistState(statePath, state);
  const rootRole = topology.roles.find((role) => role.parentRoleId === null);
  const rootAssignment = assignments.find((assignment) => assignment.roleId === rootRole?.id);
  if (rootAssignment) {
    const attempt = currentAttempt(rootAssignment);
    if (!attempt) throw new Error(`Root assignment ${rootAssignment.id} has no attempt.`);
    await connection.steer(buildAssignmentPrompt(state.execution, rootAssignment, attempt));
    return;
  }
  await connection.steer(buildDispatchWavePrompt(state.execution, assignments, topology.roles));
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
  topologyMessagesPausedInitially = false,
): Promise<void> {
  const phaseSpec = specification.phases?.[phaseIndex];
  const phase = state.phases[phaseIndex];
  const topology = topologyForPhase(specification.topology, phaseSpec?.topologyRoleIds);
  const resultDirectory = join(dirname(statePath), "results", createHash("sha256").update(phase.id).digest("hex").slice(0, 16));
  await mkdir(resultDirectory, { recursive: true });
  if (!state.execution) state.execution = createExecutionControlState(specification.scheduler);
  if (topology) {
    ensurePhaseAssignments(state.execution, state.runId, phase.id, topology.roles, resultDirectory, new Date().toISOString());
  }
  const seen = new Map<string, ChildBarrierObservation>();
  const retried = new Set<string>();
  let compactionStartedAt: number | null = null;
  let compactionLastProgressAt: number | null = null;
  let lastMessageCount = -1;
  let recoveryAttempts = 0;
  let workerRecoveryStartedAt: number | null = null;
  let workerRecoveryAttempts = 0;
  let topologyMessagesPaused = topologyMessagesPausedInitially;
  let topologyRecoveryAttempts = 0;
  let topologyLastProgressAt = Date.now();
  let topologyObservedCount = 0;
  let topologyGateAnnounced = phase.topologyGateComplete;
  let idleSince: number | null = null;
  const deadline = Date.now() + DEFAULT_JOIN_TIMEOUT_MS;
  phase.status = "running";
  phase.startedAt ??= new Date().toISOString();
  phase.harnessDigestsConsumed = [...new Set(topology?.roles.flatMap((role) => role.requiredHarnessDigests) ?? [])];
  await persistState(statePath, state);

  while (Date.now() < deadline) {
    let snapshot;
    try {
      snapshot = await connection.getInitialSnapshot();
      workerRecoveryStartedAt = null;
    } catch (error) {
      if (!isTransientDaemonWorkerError(error)) throw error;
      workerRecoveryStartedAt ??= Date.now();
      phase.status = "barrier";
      await persistState(statePath, state);
      if (
        Date.now() - workerRecoveryStartedAt >= DEFAULT_WORKER_RECOVERY_STALL_MS
        && workerRecoveryAttempts < MAX_WORKER_RECOVERIES
        && state.activeSessionId
      ) {
        const recovered = await client.request(
          { type: "retry_worker", activeSessionId: state.activeSessionId },
          5 * 60_000,
        );
        if (!recovered.success) throw new Error(recovered.error, { cause: error });
        workerRecoveryAttempts += 1;
        workerRecoveryStartedAt = Date.now();
        process.stderr.write(
          `Recovered Prime's resident worker from its durable journal after a sustained observer timeout `
          + `(attempt ${workerRecoveryAttempts}/${MAX_WORKER_RECOVERIES}).\n`,
        );
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
        continue;
      }
      if (Date.now() - workerRecoveryStartedAt > DEFAULT_COMPACTION_STALL_MS * 5) {
        throw new Error(
          `Prime's session worker remained unavailable for ${DEFAULT_COMPACTION_STALL_MS * 5} milliseconds; `
          + "the root was preserved for an explicit resume.",
          { cause: error },
        );
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
      continue;
    }
    const now = Date.now();
    if (topology) {
      const admission = topologyAdmissionProgress(snapshot.children ?? [], topology);
      if (admission.availableCount > topologyObservedCount) {
        topologyObservedCount = admission.availableCount;
        topologyLastProgressAt = now;
        topologyRecoveryAttempts = 0;
      }
      const topologyComplete = admission.availableCount >= admission.expectedCount;
      if (topologyComplete) phase.topologyGateComplete = true;
      const topologyWatchdog = evaluateTopologyAdmissionWatchdog(
        {
          expectedCount: admission.expectedCount,
          observedCount: admission.availableCount,
          lastProgressAt: topologyLastProgressAt,
          now,
          queuedMessages: snapshot.state.sessionActions.queuedCount,
          messagesPaused: topologyMessagesPaused,
          recoveryAttempts: topologyRecoveryAttempts,
        },
        {
          stallMs: DEFAULT_TOPOLOGY_STALL_MS,
          maximumRecoveries: MAX_TOPOLOGY_RECOVERIES,
        },
      );
      if (topologyWatchdog.action === "pause_clear_reconcile" || topologyWatchdog.action === "abort_reconcile") {
        phase.status = "barrier";
        await persistState(statePath, state);
        const recovery = await reconcileTopologyAdmission({
          client,
          rootConnection: connection,
          topology,
          children: snapshot.children ?? [],
          abortCurrentWork: topologyWatchdog.action === "abort_reconcile",
          abortAllChildren: topologyWatchdog.action === "abort_reconcile",
        });
        topologyMessagesPaused = recovery.messagesPaused;
        topologyRecoveryAttempts += 1;
        topologyLastProgressAt = now;
        process.stderr.write(
          `Topology recovery ${topologyRecoveryAttempts}: ${topologyWatchdog.reason} `
          + `Prompted ${recovery.promptedParentRoleIds.length} parents; `
          + `${recovery.progress.observedCount}/${recovery.progress.expectedCount} roles observed and `
          + `${recovery.progress.availableCount}/${recovery.progress.expectedCount} ready.\n`,
        );
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
        continue;
      }
      if (topologyWatchdog.action === "escalate") throw new Error(topologyWatchdog.reason);
      if (topologyWatchdog.action === "resume_messages") {
        await connection.clearAgentMessages();
        await connection.resumeAgentMessages();
        topologyMessagesPaused = false;
        phase.topologyGateComplete = true;
        await persistState(statePath, state);
        if (!topologyGateAnnounced) {
          await connection.steer(
            "The external controller verified the complete declared topology and resumed agent messaging. "
            + "Remain idle until a RECUSOPUS BOUNDED DISPATCH WAVE arrives. The controller, not the agents, owns work admission, "
            + "dependency ordering, retry identity, and queue backpressure. Do not independently start, delegate, or repeat phase work. "
            + "Do not send heartbeats, availability notices, acknowledgement loops, or repeated status messages.",
          );
          topologyGateAnnounced = true;
        }
      }
      if (topologyComplete && !topologyGateAnnounced) {
        await connection.steer(
          "RECUSOPUS TOPOLOGY GATE COMPLETE. Remain idle until a bounded dispatch wave arrives. "
          + "Do not independently start or delegate phase work; the durable scheduler will release dependency-ready assignments.",
        );
        topologyGateAnnounced = true;
      }
    }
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

    if (topology && state.execution) {
      const beforeRevision = state.execution.revision;
      const observedAt = new Date(now).toISOString();
      syncExecutionSessions(state, snapshot, topology, phase.id, observedAt);
      capturePrimeHarnessKnowledge(
        state.execution,
        executionBindings(state, snapshot, topology, phase.id),
        state.createdAt,
      );
      if (state.execution.revision !== beforeRevision) await persistState(statePath, state);

      await reconcileExecutionResults(
        connection,
        specification,
        state,
        statePath,
        snapshot,
        topology,
        phase.id,
        observedAt,
      );

      const rootBusy = snapshot.state.isStreaming
        || snapshot.state.isCompacting
        || snapshot.state.isBashRunning
        || snapshot.state.sessionActions.queuedCount > 0;
      const observedWorkingSessionIds = new Set(
        (snapshot.children ?? [])
          .filter((child) => child.status === "queued" || child.status === "running")
          .map((child) => child.id),
      );
      if (snapshot.state.isStreaming && state.rootSessionId) observedWorkingSessionIds.add(state.rootSessionId);

      if (phase.topologyGateComplete && !rootBusy) {
        const timedOut = planTimedOutRedispatches(state.execution, observedWorkingSessionIds, now)
          .filter((assignment) => assignment.phaseId === phase.id);
        if (timedOut.length > 0 && snapshot.state.sessionActions.queuedCount < state.execution.policy.queueHighWatermark) {
          await dispatchAssignments(
            connection,
            state,
            statePath,
            topology,
            timedOut.slice(0, state.execution.policy.maxDispatchPerParent),
            resultDirectory,
            observedAt,
            true,
          );
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
          continue;
        }
        const exhausted = state.execution.assignments.filter((assignment) => {
          if (assignment.phaseId !== phase.id || assignment.state !== "working") return false;
          const attempt = currentAttempt(assignment);
          return Boolean(
            attempt
            && !observedWorkingSessionIds.has(attempt.agentSessionId)
            && attempt.dispatchCount >= state.execution!.policy.maxDispatchAttempts
            && now - Date.parse(attempt.lastDispatchedAt) >= state.execution!.policy.attemptTimeoutMs,
          );
        });
        if (exhausted.length > 0) {
          throw new Error(
            `Verified work did not produce a session-bound receipt after the bounded retry budget: `
            + exhausted.map((assignment) => assignment.runtimeName).join(", "),
          );
        }
        const plan = planDispatchWave(state.execution, snapshot.state.sessionActions.queuedCount);
        const wave = plan.assignments.filter((assignment) => assignment.phaseId === phase.id);
        if (wave.length > 0) {
          await dispatchAssignments(connection, state, statePath, topology, wave, resultDirectory, observedAt);
          phase.status = "running";
          await persistState(statePath, state);
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
          continue;
        }
      }

      if (!rootBusy && allPhaseAssignmentsComplete(state.execution, phase.id)) {
        idleSince ??= now;
        if (now - idleSince >= 2_000) {
          phase.cleanupComplete = true;
          phase.status = "complete";
          phase.completedAt = observedAt;
          phase.harnessDigestsCreated = state.execution.knowledge
            .filter((knowledge) => knowledge.sourceAssignmentId && state.execution!.assignments.some((assignment) => (
              assignment.phaseId === phase.id && assignment.id === knowledge.sourceAssignmentId
            )))
            .map((knowledge) => knowledge.contentDigest)
            .sort();
          if (specification.artifacts && phaseSpec?.requiredArtifacts?.length) {
            phase.artifacts = await freezeArtifacts(specification.artifacts.visibleRoot, phaseSpec.requiredArtifacts);
          }
          await persistState(statePath, state);
          return;
        }
      } else {
        idleSince = null;
        phase.status = phase.topologyGateComplete ? "running" : "barrier";
      }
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
  const specificationDigest = createHash("sha256").update(JSON.stringify(specification)).digest("hex");
  const controllerRoot = resolve(runtimeRoot, "controller");
  const recovery = specification.prime.rootMode === "resume"
    ? await findLatestResumableRunState(controllerRoot, specification.name, specificationDigest)
    : undefined;
  const runId = recovery?.state.runId ?? randomUUID();
  const runDirectory = recovery ? dirname(recovery.path) : resolve(controllerRoot, runId);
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
  let rootExecutionStarted = false;
  let client: DaemonClient | undefined;
  let connection: DaemonAgentConnection | undefined;
  const state = recovery?.state ?? createRunState(specification, {
    runId,
    runtimeName: specification.name,
    socketPath: options.socketPath,
    bridgePort,
    now: new Date().toISOString(),
  });
  if (recovery && state.socketPath !== options.socketPath) {
    throw new Error(`Recovery state uses daemon socket ${state.socketPath}, not ${options.socketPath}.`);
  }
  state.specificationDigest = specificationDigest;
  state.bridgePort = bridgePort;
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
    environment.NODE_OPTIONS = bridgeNodeOptions(
      environment.NODE_OPTIONS,
      environment.RECURSOPUS_BRIDGE_HEAP_MB,
    );
    if (process.platform === "win32") {
      const shim = resolve(REPOSITORY_ROOT, "scripts/windows-directory-fsync-shim.mjs");
      environment.NODE_OPTIONS = `${environment.NODE_OPTIONS ?? ""} --import=${pathToFileURL(shim).href}`.trim();
    }
    started.push(spawnLogged(
      process.execPath,
      [
        tsx,
        resolve(REPOSITORY_ROOT, "scripts/bridge-supervisor.ts"),
        "--",
        process.execPath,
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
    if (state.rootSessionId && state.rootSessionId !== root.summary.sessionId) {
      throw new Error(
        `Recovery state is bound to root session ${state.rootSessionId}; refusing different root ${root.summary.sessionId}.`,
      );
    }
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
    const firstPhaseTopology = topologyForPhase(specification.topology, specification.phases?.[0]?.topologyRoleIds);
    const controllerManagedTopology = Boolean(firstPhaseTopology && firstPhaseTopology.roles.length > 1);
    const messageSafety = controllerManagedTopology ? await connection.getAgentMessageStatus() : undefined;
    const startingFresh = !state.initialPromptSubmittedAt;
    if (controllerManagedTopology && startingFresh && !messageSafety?.paused) await connection.pauseAgentMessages();
    const projectPrompt = await readFile(
      resolve(specification.phases?.[0]?.promptFile ?? specification.promptFile),
      "utf8",
    );
    const initialPrompt = controllerManagedTopology
      ? [
          "RECUSOPUS CONTROLLER NOTICE",
          "Agent-to-agent messaging is temporarily paused while the declared topology is admitted.",
          "Create the declared persistent sessions idempotently, but do not exchange heartbeats, availability notices, or acknowledgement messages.",
          "The external controller observes the daemon roster, reconciles missing roles, and will resume messaging once every declared identity exists.",
          "Do not begin phase work that depends on a complete topology until that controller confirmation arrives.",
          "",
          projectPrompt,
        ].join("\n")
      : projectPrompt;
    if (startingFresh) {
      // Persist intent first. If the controller dies after this write, topology
      // reconciliation is idempotent and resumes from the same declared roles;
      // it never submits a second scientific assignment.
      state.initialPromptSubmittedAt = new Date().toISOString();
      await persistState(statePath, state);
      await connection.prompt(initialPrompt);
    }
    rootExecutionStarted = true;
    process.stdout.write(`Run state: ${statePath}\nDashboard: ${state.dashboardUrl}\n`);
    if (options.openBrowser) openDashboard(state.dashboardUrl);

    for (let phaseIndex = state.currentPhase; phaseIndex < state.phases.length; phaseIndex += 1) {
      state.currentPhase = phaseIndex;
      await monitorPhase(
        client,
        connection,
        specification,
        state,
        statePath,
        phaseIndex,
        phaseIndex === 0 && controllerManagedTopology && Boolean(messageSafety?.paused || startingFresh),
      );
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
    if (createdRoot && client && !rootExecutionStarted) {
      await client.request({ type: "kill", activeSessionId: createdRoot.activeSessionId }).catch(() => undefined);
    }
    if (!rootExecutionStarted) {
      for (const processEntry of started.reverse()) {
        processEntry.child.kill();
      }
    } else {
      process.stderr.write(
        "Controller monitoring stopped after execution began; preserving the Prime root and telemetry processes for safe resume.\n",
      );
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
