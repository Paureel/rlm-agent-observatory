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
  await rename(temp, path);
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
      else if (entry.isFile()) total += (await stat(candidate)).size;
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
  private queue: Promise<void> = Promise.resolve();
  private lastError: string | null = null;
  private eventsSinceSnapshot = new Map<string, number>();
  private lastSnapshotAt = new Map<string, number>();

  constructor(
    root: string,
    private readonly retention: RunRetentionPolicy,
  ) {
    this.root = resolve(root);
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
    const task = async () => {
      const directory = this.rootDirectory(rootId);
      await mkdir(directory, { recursive: true });
      const line = `${JSON.stringify(envelope)}\n`;
      const journal = join(directory, "events.jsonl");
      const currentSize = await stat(journal).then((entry) => entry.size).catch(() => 0);
      if (currentSize + Buffer.byteLength(line) > this.retention.maxJournalBytes) {
        await this.rotateJournal(directory, journal);
      }
      await appendFile(journal, line, { encoding: "utf8", mode: 0o600 });
      const events = (this.eventsSinceSnapshot.get(rootId) ?? 0) + 1;
      this.eventsSinceSnapshot.set(rootId, events);
      const last = this.lastSnapshotAt.get(rootId) ?? 0;
      if (events >= this.retention.snapshotEveryEvents || Date.now() - last >= this.retention.snapshotEveryMs) {
        await this.checkpoint(rootId, snapshot);
      }
      const meta = await this.metadata(rootId);
      meta.active = true;
      meta.events += 1;
      meta.updatedAt = envelope.observedAt;
      meta.bytes = await directoryBytes(directory);
      await atomicWrite(join(directory, "metadata.json"), `${JSON.stringify(meta, null, 2)}\n`);
      if (meta.bytes > this.retention.maxRunBytes) {
        throw new Error(`Run history exceeded its ${this.retention.maxRunBytes}-byte retention budget.`);
      }
    };
    this.queue = this.queue.then(task, task).catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error);
    });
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
    await this.queue;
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
    await this.queue;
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
