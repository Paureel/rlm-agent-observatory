import { createHash, randomUUID } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import {
  createPrimeTelemetryState,
  type DashboardEnvelope,
  type DashboardSnapshot,
} from "../app/lib/prime-telemetry.js";
import {
  WORKSPACE_STATE_SCHEMA,
  serializeWorkspaceProjectFile,
  type WorkspaceStatePayload,
} from "../app/lib/workspace-state.js";
import type { RunRetentionPolicy } from "./run-controller-contract.js";
import {
  validateRunState,
  type RecursopusRunState,
} from "./run-controller-contract.js";

const gzipAsync = promisify(gzip);
const BRIDGE_SNAPSHOT_SCHEMA = "recursopus-bridge-snapshot@1" as const;

interface StoredBridgeSnapshot {
  schema: typeof BRIDGE_SNAPSHOT_SCHEMA;
  rootId: string;
  observedAt: string;
  snapshot: DashboardSnapshot;
}

interface RunStoreMetadata {
  rootId: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  finalizedAt?: string;
  events: number;
  bytes: number;
}

export interface PersistenceHealth {
  directory: string;
  journalHealthy: boolean;
  lastError: string | null;
  totalBytes: number;
  freeBytes: number | null;
  warning: string | null;
  roots: number;
  pendingEvents: number;
  pendingBytes: number;
  coalescedEvents: number;
}

interface PendingJournalWrite {
  rootId: string;
  line: string;
  bytes: number;
  observedAt: string;
}

function isInside(parent: string, candidate: string): boolean {
  const path = relative(resolve(parent), resolve(candidate));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

function safeRootKey(rootId: string): string {
  return createHash("sha256").update(rootId).digest("hex").slice(0, 24);
}

export function resolveRuntimeDirectory(explicit?: string): string {
  if (explicit) return resolve(explicit);
  if (process.env.RECURSOPUS_RUNTIME_DIR) return resolve(process.env.RECURSOPUS_RUNTIME_DIR);
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    return resolve(local, "Recursopus", "runtime");
  }
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return resolve(stateHome, "recursopus");
}

async function atomicWrite(path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temp, content, { mode: 0o600 });
  const descriptor = await open(temp, "r+");
  try {
    await descriptor.sync();
  } finally {
    await descriptor.close();
  }
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temp, path);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const transientWindowsReplace = process.platform === "win32"
          && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
        if (!transientWindowsReplace || attempt >= 6) throw error;
        await delay(10 * (2 ** attempt));
      }
    }
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
  await chmod(path, 0o600).catch(() => undefined);
}

export async function writeRunState(path: string, state: RecursopusRunState): Promise<void> {
  validateRunState(state);
  await atomicWrite(resolve(path), `${JSON.stringify(state, null, 2)}\n`);
}

export async function readRunState(path: string): Promise<RecursopusRunState | undefined> {
  try {
    return validateRunState(JSON.parse(await readFile(resolve(path), "utf8")) as unknown);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function findLatestResumableRunState(
  controllerRoot: string,
  displayName: string,
  specificationDigest: string,
): Promise<{ path: string; state: RecursopusRunState } | undefined> {
  const root = resolve(controllerRoot);
  const candidates: Array<{ path: string; state: RecursopusRunState }> = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const path = resolve(root, entry.name, "run-state.json");
    if (!isInside(root, path)) continue;
    try {
      const state = await readRunState(path);
      if (!state || state.displayName !== displayName || state.specificationDigest !== specificationDigest) continue;
      if (state.phases.every((phase) => phase.status === "complete")) continue;
      candidates.push({ path, state });
    } catch {
      // A corrupt or foreign state file is never a recovery candidate.
    }
  }
  candidates.sort((left, right) => right.state.updatedAt.localeCompare(left.state.updatedAt));
  if (candidates.length > 1 && candidates[0].state.updatedAt === candidates[1].state.updatedAt) {
    throw new Error(`Multiple equally recent resumable controller states exist for ${displayName}.`);
  }
  return candidates[0];
}

export async function preflightJournalDirectory(path: string): Promise<void> {
  const directory = resolve(path);
  await mkdir(directory, { recursive: true });
  const source = join(directory, `.recursopus-preflight-${process.pid}-${randomUUID()}.tmp`);
  const target = `${source}.renamed`;
  try {
    await writeFile(source, "journal-preflight\n", { mode: 0o600 });
    const descriptor = await open(source, "r+");
    try {
      await descriptor.sync();
    } finally {
      await descriptor.close();
    }
    await rename(source, target);
    const renamed = await open(target, "r+");
    try {
      await renamed.sync();
    } finally {
      await renamed.close();
    }
  } catch (error) {
    throw new Error(
      `Recovery journal preflight failed in ${directory}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await rm(source, { force: true }).catch(() => undefined);
    await rm(target, { force: true }).catch(() => undefined);
  }
}

async function directoryBytes(path: string): Promise<number> {
  let total = 0;
  const stack = [resolve(path)];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const candidate = join(current, entry.name);
      if (entry.isDirectory()) stack.push(candidate);
      else if (entry.isFile()) {
        try {
          total += (await stat(candidate)).size;
        } catch (error) {
          // Atomic writers create short-lived sibling files. A retention scan can
          // legitimately observe one in readdir after it has already been renamed
          // or removed, so a vanished candidate is not a bridge-fatal condition.
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
  }
  return total;
}

function defaultProjectPayload(rootId: string, snapshot: DashboardSnapshot, capturedAt: string): WorkspaceStatePayload {
  const telemetry = {
    ...createPrimeTelemetryState(),
    snapshot,
    rootSessionId: rootId,
    projectionSource: "daemon" as const,
    sync: "ready" as const,
    lastObservedAt: capturedAt,
    lastSource: "daemon" as const,
  };
  const knowledge = (snapshot.knowledge ?? []).map((item) => ({ ...item }));
  return {
    schema: WORKSPACE_STATE_SCHEMA,
    kind: "run",
    capturedAt,
    run: {
      source: {
        mode: "saved",
        telemetryUrl: null,
        rootSessionId: rootId,
        observedAt: capturedAt,
      },
      telemetryState: telemetry,
      ui: {
        selectedId: snapshot.rootAgentId,
        live: false,
        query: "",
        activeTab: "overview",
        investigationTime: null,
        investigationLabel: null,
        investigationEventId: null,
      },
    },
    knowledge: {
      items: knowledge,
      ui: {
        selectedId: knowledge[0]?.id ?? "none",
        activeType: "All",
        query: "",
        sortNewest: true,
        columnWidths: { type: 160, title: 300, source: 240 },
      },
    },
    ui: { activeSurface: "overview" },
  };
}

export class BridgeHistoryStore {
  private readonly root: string;
  private lastError: string | null = null;
  private eventsSinceSnapshot = new Map<string, number>();
  private lastSnapshotAt = new Map<string, number>();
  private latestSnapshots = new Map<string, DashboardSnapshot>();
  private pending: PendingJournalWrite[] = [];
  private pendingBytes = 0;
  private coalescedEvents = 0;
  private forceCheckpoints = new Set<string>();
  private drainPromise: Promise<void> | null = null;
  private readonly maximumPendingBytes: number;

  constructor(
    root: string,
    private readonly retention: RunRetentionPolicy,
  ) {
    this.root = resolve(root);
    this.maximumPendingBytes = Math.max(
      4 * 1024 * 1024,
      Math.min(32 * 1024 * 1024, Math.floor(retention.maxJournalBytes / 4)),
    );
  }

  async start(): Promise<void> {
    await preflightJournalDirectory(this.root);
  }

  private rootDirectory(rootId: string): string {
    const directory = resolve(this.root, safeRootKey(rootId));
    if (!isInside(this.root, directory)) throw new Error("Resolved bridge history directory escaped its root.");
    return directory;
  }

  private async metadata(rootId: string): Promise<RunStoreMetadata> {
    const directory = this.rootDirectory(rootId);
    const path = join(directory, "metadata.json");
    try {
      return JSON.parse(await readFile(path, "utf8")) as RunStoreMetadata;
    } catch {
      const now = new Date().toISOString();
      return { rootId, active: true, createdAt: now, updatedAt: now, events: 0, bytes: 0 };
    }
  }

  async loadProjection(rootId: string): Promise<DashboardSnapshot | undefined> {
    const path = join(this.rootDirectory(rootId), "snapshot.json");
    try {
      const value = JSON.parse(await readFile(path, "utf8")) as StoredBridgeSnapshot;
      if (value.schema !== BRIDGE_SNAPSHOT_SCHEMA || value.rootId !== rootId || !value.snapshot) return undefined;
      return value.snapshot;
    } catch {
      return undefined;
    }
  }

  persist(rootId: string, envelope: DashboardEnvelope, snapshot: DashboardSnapshot): void {
    this.latestSnapshots.set(rootId, snapshot);

    // Replacement snapshots are already persisted atomically by checkpoint().
    // Appending the same multi-megabyte object to JSONL doubles peak memory and
    // disk traffic without adding replay information.
    if (envelope.payload.type === "snapshot.replace") {
      this.forceCheckpoints.add(rootId);
      this.ensureDrain();
      return;
    }

    const line = `${JSON.stringify(envelope)}\n`;
    const bytes = Buffer.byteLength(line);
    if (this.pendingBytes + bytes > this.maximumPendingBytes) {
      const retained: PendingJournalWrite[] = [];
      for (const pending of this.pending) {
        if (pending.rootId === rootId) {
          this.pendingBytes -= pending.bytes;
          this.coalescedEvents += 1;
        } else {
          retained.push(pending);
        }
      }
      this.pending = retained;
      this.forceCheckpoints.add(rootId);
      while (this.pending.length > 0 && this.pendingBytes + bytes > this.maximumPendingBytes) {
        const dropped = this.pending.shift()!;
        this.pendingBytes -= dropped.bytes;
        this.coalescedEvents += 1;
        this.forceCheckpoints.add(dropped.rootId);
      }
    }
    if (bytes <= this.maximumPendingBytes) {
      this.pending.push({ rootId, line, bytes, observedAt: envelope.observedAt });
      this.pendingBytes += bytes;
    } else {
      // A pathological single event is represented by the forced atomic
      // checkpoint. Keeping its JSON string queued would defeat the heap guard.
      this.coalescedEvents += 1;
      this.forceCheckpoints.add(rootId);
    }
    this.ensureDrain();
  }

  private ensureDrain(): void {
    if (this.drainPromise) return;
    this.drainPromise = this.drain().catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error);
    }).finally(() => {
      this.drainPromise = null;
      if (this.pending.length > 0 || this.forceCheckpoints.size > 0) this.ensureDrain();
    });
  }

  private async drain(): Promise<void> {
    while (this.pending.length > 0 || this.forceCheckpoints.size > 0) {
      const batch = this.pending.splice(0, 256);
      for (const entry of batch) this.pendingBytes -= entry.bytes;
      const grouped = new Map<string, PendingJournalWrite[]>();
      for (const entry of batch) {
        const entries = grouped.get(entry.rootId) ?? [];
        entries.push(entry);
        grouped.set(entry.rootId, entries);
      }
      const touched = new Set<string>([...grouped.keys(), ...this.forceCheckpoints]);
      this.forceCheckpoints.clear();

      for (const rootId of touched) {
        const directory = this.rootDirectory(rootId);
        await mkdir(directory, { recursive: true });
        const entries = grouped.get(rootId) ?? [];
        if (entries.length > 0) {
          const journal = join(directory, "events.jsonl");
          const content = entries.map((entry) => entry.line).join("");
          const currentSize = await stat(journal).then((entry) => entry.size).catch(() => 0);
          if (currentSize + Buffer.byteLength(content) > this.retention.maxJournalBytes) {
            await this.rotateJournal(directory, journal);
          }
          await appendFile(journal, content, { encoding: "utf8", mode: 0o600 });
          this.eventsSinceSnapshot.set(
            rootId,
            (this.eventsSinceSnapshot.get(rootId) ?? 0) + entries.length,
          );
        }

        const events = this.eventsSinceSnapshot.get(rootId) ?? 0;
        const last = this.lastSnapshotAt.get(rootId) ?? 0;
        const latest = this.latestSnapshots.get(rootId);
        if (latest && (
          events >= this.retention.snapshotEveryEvents
          || Date.now() - last >= this.retention.snapshotEveryMs
          || entries.length === 0
        )) {
          await this.checkpoint(rootId, latest);
        }

        const meta = await this.metadata(rootId);
        meta.active = true;
        meta.events += entries.length;
        meta.updatedAt = entries.at(-1)?.observedAt ?? new Date().toISOString();
        meta.bytes = await directoryBytes(directory);
        await atomicWrite(join(directory, "metadata.json"), `${JSON.stringify(meta, null, 2)}\n`);
        if (meta.bytes > this.retention.maxRunBytes) {
          throw new Error(`Run history exceeded its ${this.retention.maxRunBytes}-byte retention budget.`);
        }
      }
    }
  }

  private async rotateJournal(directory: string, journal: string): Promise<void> {
    const bytes = await readFile(journal).catch(() => undefined);
    if (!bytes || bytes.length === 0) return;
    const archive = join(directory, `events-${Date.now()}.jsonl.gz`);
    await atomicWrite(archive, await gzipAsync(bytes));
    await atomicWrite(journal, "");
  }

  async checkpoint(rootId: string, snapshot: DashboardSnapshot): Promise<void> {
    const observedAt = new Date().toISOString();
    const stored: StoredBridgeSnapshot = {
      schema: BRIDGE_SNAPSHOT_SCHEMA,
      rootId,
      observedAt,
      snapshot,
    };
    await atomicWrite(
      join(this.rootDirectory(rootId), "snapshot.json"),
      `${JSON.stringify(stored)}\n`,
    );
    this.eventsSinceSnapshot.set(rootId, 0);
    this.lastSnapshotAt.set(rootId, Date.now());
  }

  async finalize(rootId: string, snapshot: DashboardSnapshot): Promise<string> {
    while (this.drainPromise) await this.drainPromise;
    await this.checkpoint(rootId, snapshot);
    const directory = this.rootDirectory(rootId);
    const now = new Date().toISOString();
    const name = `Recursopus ${rootId.slice(0, 12)}`;
    const project = serializeWorkspaceProjectFile(name, defaultProjectPayload(rootId, snapshot, now));
    const path = join(directory, `final-${now.replace(/[:.]/g, "-")}.recursopus.json`);
    await atomicWrite(path, project);
    const meta = await this.metadata(rootId);
    meta.active = false;
    meta.finalizedAt = now;
    meta.updatedAt = now;
    meta.bytes = await directoryBytes(directory);
    await atomicWrite(join(directory, "metadata.json"), `${JSON.stringify(meta, null, 2)}\n`);
    await this.enforceGlobalBudget();
    return path;
  }

  async health(): Promise<PersistenceHealth> {
    const totalBytes = await directoryBytes(this.root);
    let freeBytes: number | null = null;
    try {
      const details = await statfs(this.root);
      freeBytes = Number(details.bavail) * Number(details.bsize);
    } catch {
      freeBytes = null;
    }
    const roots = await readdir(this.root, { withFileTypes: true })
      .then((entries) => entries.filter((entry) => entry.isDirectory()).length)
      .catch(() => 0);
    const warning = totalBytes > this.retention.maxTotalBytes
      ? "Global history retention budget exceeded."
      : freeBytes !== null && freeBytes < this.retention.minimumFreeBytes
        ? "Free disk space is below the configured safety floor."
        : null;
    return {
      directory: this.root,
      journalHealthy: this.lastError === null,
      lastError: this.lastError,
      totalBytes,
      freeBytes,
      warning,
      roots,
      pendingEvents: this.pending.length,
      pendingBytes: this.pendingBytes,
      coalescedEvents: this.coalescedEvents,
    };
  }

  async enforceGlobalBudget(): Promise<void> {
    let total = await directoryBytes(this.root);
    if (total <= this.retention.maxTotalBytes) return;
    const entries = await readdir(this.root, { withFileTypes: true });
    const finalized: Array<{ path: string; time: number; bytes: number }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const directory = resolve(this.root, entry.name);
      if (!isInside(this.root, directory)) continue;
      try {
        const meta = JSON.parse(await readFile(join(directory, "metadata.json"), "utf8")) as RunStoreMetadata;
        if (meta.active || !meta.finalizedAt) continue;
        finalized.push({ path: directory, time: Date.parse(meta.finalizedAt), bytes: await directoryBytes(directory) });
      } catch {
        continue;
      }
    }
    finalized.sort((left, right) => left.time - right.time);
    for (const entry of finalized) {
      if (total <= this.retention.maxTotalBytes) break;
      await rm(entry.path, { recursive: true, force: true });
      total -= entry.bytes;
    }
  }

  async close(): Promise<void> {
    while (this.drainPromise) await this.drainPromise;
  }
}

export async function cleanRuntimeDirectory(
  runtimeRoot: string,
  maximumAgeMs: number,
  now = Date.now(),
): Promise<number> {
  const root = resolve(runtimeRoot);
  if (root === resolve(tmpdir()) || root === resolve(homedir()) || dirname(root) === root) {
    throw new Error("Refusing to clean a broad runtime directory.");
  }
  let removed = 0;
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = resolve(root, entry.name);
    if (!isInside(root, directory)) continue;
    try {
      const meta = JSON.parse(await readFile(join(directory, "metadata.json"), "utf8")) as RunStoreMetadata;
      if (meta.active || !meta.finalizedAt || now - Date.parse(meta.finalizedAt) < maximumAgeMs) continue;
      await rm(directory, { recursive: true, force: true });
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
}
