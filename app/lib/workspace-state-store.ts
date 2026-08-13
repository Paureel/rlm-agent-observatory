"use client";

import {
  MAX_SAVED_WORKSPACE_STATES,
  MAX_WORKSPACE_STATE_BYTES,
  type LoadedWorkspaceState,
  type WorkspaceStatePayload,
  type WorkspaceStateRecord,
  isWorkspaceStatePayload,
} from "./workspace-state";

const DATABASE_NAME = "recursopus";
const LEGACY_DATABASE_NAME = "rlm-agent-observatory";
const DATABASE_VERSION = 2;
const STORE_NAME = "workspace-projects";
const META_STORE_NAME = "recursopus-meta";
const LEGACY_MIGRATION_KEY = "legacy-rlm-agent-observatory-v1";

interface StoredWorkspaceState extends WorkspaceStateRecord {
  payload: WorkspaceStatePayload;
}

interface MigrationRecord {
  key: string;
  completedAt: string;
  importedCount: number;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The local project store request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("The local project store transaction was aborted."));
    transaction.onerror = () => reject(transaction.error ?? new Error("The local project store transaction failed."));
  });
}

function openCurrentDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser does not provide durable IndexedDB storage."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
      if (!database.objectStoreNames.contains(META_STORE_NAME)) {
        database.createObjectStore(META_STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The local project store could not be opened."));
    request.onblocked = () => reject(new Error("Close other Recursopus tabs while the local project store is upgraded."));
  });
}

function openLegacyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LEGACY_DATABASE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The legacy project store could not be opened."));
    request.onblocked = () => reject(new Error("Close older application tabs while saved projects are migrated."));
  });
}

async function legacyDatabaseExists(): Promise<boolean> {
  const factory = indexedDB as IDBFactory & { databases?: () => Promise<IDBDatabaseInfo[]> };
  if (typeof factory.databases !== "function") return true;
  try {
    return (await factory.databases()).some((database) => database.name === LEGACY_DATABASE_NAME);
  } catch {
    return true;
  }
}

async function legacyMigrationComplete(database: IDBDatabase): Promise<boolean> {
  const transaction = database.transaction(META_STORE_NAME, "readonly");
  const marker = await requestResult<MigrationRecord | undefined>(transaction.objectStore(META_STORE_NAME).get(LEGACY_MIGRATION_KEY));
  await transactionDone(transaction);
  return Boolean(marker);
}

async function readLegacyStates(): Promise<StoredWorkspaceState[]> {
  if (!(await legacyDatabaseExists())) return [];
  const database = await openLegacyDatabase();
  try {
    if (!database.objectStoreNames.contains(STORE_NAME)) return [];
    const transaction = database.transaction(STORE_NAME, "readonly");
    const values = await requestResult(transaction.objectStore(STORE_NAME).getAll());
    await transactionDone(transaction);
    return values.filter(isStoredState);
  } finally {
    database.close();
  }
}

async function migrateLegacyStates(database: IDBDatabase): Promise<void> {
  if (await legacyMigrationComplete(database)) return;
  const legacyStates = await readLegacyStates();
  const transaction = database.transaction([STORE_NAME, META_STORE_NAME], "readwrite");
  const projectStore = transaction.objectStore(STORE_NAME);
  const existingKeys = new Set(await requestResult(projectStore.getAllKeys()));
  let importedCount = 0;
  for (const state of legacyStates) {
    if (existingKeys.has(state.id)) continue;
    projectStore.put(state);
    importedCount += 1;
  }
  transaction.objectStore(META_STORE_NAME).put({
    key: LEGACY_MIGRATION_KEY,
    completedAt: new Date().toISOString(),
    importedCount,
  } satisfies MigrationRecord);
  await transactionDone(transaction);
}

async function openDatabase(): Promise<IDBDatabase> {
  const database = await openCurrentDatabase();
  try {
    await migrateLegacyStates(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function metadata(record: StoredWorkspaceState): WorkspaceStateRecord {
  const { payload: _payload, ...result } = record;
  void _payload;
  return result;
}

function stateSource(payload: WorkspaceStatePayload): string {
  return payload.run.source.mode === "daemon" ? "Prime daemon project" : "saved project replay";
}

function stateSummary(payload: WorkspaceStatePayload): string {
  const agents = payload.run.telemetryState?.snapshot?.agents.length ?? 0;
  const spans = (payload.run.telemetryState?.snapshot?.tools.length ?? 0) + (payload.run.telemetryState?.snapshot?.statuses.length ?? 0);
  return `${agents} agents · ${payload.knowledge.items.length} knowledge records · ${spans} replayable spans`;
}

function isStoredState(value: unknown): value is StoredWorkspaceState {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string"
    && typeof record.name === "string"
    && typeof record.createdAt === "string"
    && typeof record.updatedAt === "string"
    && typeof record.byteSize === "number"
    && isWorkspaceStatePayload(record.payload);
}

export async function listWorkspaceStates(): Promise<WorkspaceStateRecord[]> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const values = await requestResult(transaction.objectStore(STORE_NAME).getAll());
    await transactionDone(transaction);
    return values
      .filter(isStoredState)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .slice(0, MAX_SAVED_WORKSPACE_STATES)
      .map(metadata);
  } finally {
    database.close();
  }
}

export async function saveWorkspaceState(name: string, payload: WorkspaceStatePayload): Promise<WorkspaceStateRecord> {
  const trimmedName = name.trim().slice(0, 80);
  if (!trimmedName) throw new Error("Name this project before saving it.");
  if (!isWorkspaceStatePayload(payload)) throw new Error("The project state is invalid or unsupported.");
  const byteSize = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  if (byteSize > MAX_WORKSPACE_STATE_BYTES) throw new Error("Project is larger than the 32 MB snapshot limit.");
  const now = new Date().toISOString();
  const record: StoredWorkspaceState = {
    id: crypto.randomUUID(),
    name: trimmedName,
    kind: "run",
    source: stateSource(payload),
    summary: stateSummary(payload),
    byteSize,
    schemaVersion: 2,
    createdAt: now,
    updatedAt: now,
    payload,
  };
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    store.put(record);
    const values = (await requestResult(store.getAll())).filter(isStoredState)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
    for (const stale of values.slice(MAX_SAVED_WORKSPACE_STATES)) store.delete(stale.id);
    await transactionDone(transaction);
  } finally {
    database.close();
  }
  return metadata(record);
}

export async function loadWorkspaceState(id: string): Promise<LoadedWorkspaceState> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const value = await requestResult(transaction.objectStore(STORE_NAME).get(id));
    await transactionDone(transaction);
    if (!isStoredState(value)) throw new Error("Saved project was not found or uses an unsupported format.");
    return value;
  } finally {
    database.close();
  }
}

export async function deleteWorkspaceState(id: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(id);
    await transactionDone(transaction);
  } finally {
    database.close();
  }
}
