import type { PrimeTelemetryState } from "./prime-telemetry";
import type { KnowledgeItem } from "./run-knowledge";

export const WORKSPACE_STATE_SCHEMA = "recursopus-project@3" as const;
export const LEGACY_RLM_WORKSPACE_STATE_SCHEMA = "rlm-agent-observatory-project@2" as const;
export const LEGACY_WORKSPACE_STATE_SCHEMA = "prime-observe-project@2" as const;
export type WorkspaceStateSchema =
  | typeof WORKSPACE_STATE_SCHEMA
  | typeof LEGACY_RLM_WORKSPACE_STATE_SCHEMA
  | typeof LEGACY_WORKSPACE_STATE_SCHEMA;

export interface RunViewState {
  source: {
    mode: "daemon" | "saved";
    telemetryUrl: string | null;
    rootSessionId: string | null;
    observedAt: string | null;
  };
  telemetryState: PrimeTelemetryState | null;
  ui: {
    selectedId: string;
    live: boolean;
    query: string;
    activeTab: "overview" | "output" | "trace" | "context";
    investigationTime: number | null;
    investigationLabel: string | null;
    investigationEventId: string | null;
  };
}

export interface KnowledgeViewState {
  items: KnowledgeItem[];
  ui: {
    selectedId: string;
    activeType: string;
    query: string;
    sortNewest: boolean;
    columnWidths: { type: number; title: number; source: number };
  };
}

export interface WorkspaceProjectState {
  schema: WorkspaceStateSchema;
  kind: "run";
  capturedAt: string;
  run: RunViewState;
  knowledge: KnowledgeViewState;
  ui: { activeSurface: "overview" | "knowledge" };
}

export type WorkspaceStatePayload = WorkspaceProjectState;

export const WORKSPACE_PROJECT_FILE_SCHEMA = "recursopus-project-file@1" as const;
export const LEGACY_WORKSPACE_PROJECT_FILE_SCHEMA = "rlm-agent-observatory-project-file@1" as const;
export const MAX_WORKSPACE_STATE_BYTES = 32 * 1024 * 1024;
export const MAX_SAVED_WORKSPACE_STATES = 100;

export interface WorkspaceStateRecord {
  id: string;
  name: string;
  kind: WorkspaceStatePayload["kind"];
  source: string;
  summary: string;
  byteSize: number;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface LoadedWorkspaceState extends WorkspaceStateRecord {
  payload: WorkspaceStatePayload;
}

export interface WorkspaceProjectFile {
  schema: typeof WORKSPACE_PROJECT_FILE_SCHEMA | typeof LEGACY_WORKSPACE_PROJECT_FILE_SCHEMA;
  exportedAt: string;
  name: string;
  payload: WorkspaceStatePayload;
}

function isBoundedString(value: unknown, maximum = 16_384): value is string {
  return typeof value === "string" && value.length <= maximum;
}

function isNullableBoundedString(value: unknown, maximum = 16_384): value is string | null {
  return value === null || isBoundedString(value, maximum);
}

function isFiniteNumberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

export function isWorkspaceStatePayload(value: unknown): value is WorkspaceStatePayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.schema !== WORKSPACE_STATE_SCHEMA &&
    candidate.schema !== LEGACY_RLM_WORKSPACE_STATE_SCHEMA &&
    candidate.schema !== LEGACY_WORKSPACE_STATE_SCHEMA
  ) return false;
  if (candidate.kind !== "run") return false;
  if (!candidate.run || typeof candidate.run !== "object" || !candidate.knowledge || typeof candidate.knowledge !== "object" || !candidate.ui || typeof candidate.ui !== "object") return false;
  const run = candidate.run as Record<string, unknown>;
  const knowledge = candidate.knowledge as Record<string, unknown>;
  const projectUi = candidate.ui as Record<string, unknown>;
  if (!isBoundedString(candidate.capturedAt, 64) || Number.isNaN(Date.parse(candidate.capturedAt))) return false;
  if (!run.source || typeof run.source !== "object" || !run.ui || typeof run.ui !== "object") return false;
  if (run.telemetryState !== null && (typeof run.telemetryState !== "object" || Array.isArray(run.telemetryState))) return false;
  const source = run.source as Record<string, unknown>;
  const runUi = run.ui as Record<string, unknown>;
  if (source.mode !== "daemon" && source.mode !== "saved") return false;
  if (!isNullableBoundedString(source.telemetryUrl, 4_096)) return false;
  if (!isNullableBoundedString(source.rootSessionId, 512)) return false;
  if (!isNullableBoundedString(source.observedAt, 64)) return false;
  if (!isBoundedString(runUi.selectedId, 1_024) || !isBoundedString(runUi.query, 4_096)) return false;
  if (typeof runUi.live !== "boolean") return false;
  if (!["overview", "output", "trace", "context"].includes(String(runUi.activeTab))) return false;
  if (!isFiniteNumberOrNull(runUi.investigationTime)) return false;
  if (!isNullableBoundedString(runUi.investigationLabel, 4_096)) return false;
  if (!isNullableBoundedString(runUi.investigationEventId, 1_024)) return false;
  if (!Array.isArray(knowledge.items) || !knowledge.ui || typeof knowledge.ui !== "object") return false;
  if (knowledge.items.length > 20_000) return false;
  const knowledgeUi = knowledge.ui as Record<string, unknown>;
  if (!isBoundedString(knowledgeUi.selectedId, 1_024) || !isBoundedString(knowledgeUi.query, 4_096)) return false;
  if (!["All", "Memory", "Skill", "Prompt Note", "Refinement"].includes(String(knowledgeUi.activeType))) return false;
  if (typeof knowledgeUi.sortNewest !== "boolean") return false;
  if (!knowledgeUi.columnWidths || typeof knowledgeUi.columnWidths !== "object") return false;
  const columnWidths = knowledgeUi.columnWidths as Record<string, unknown>;
  if (![columnWidths.type, columnWidths.title, columnWidths.source].every((width) => typeof width === "number" && Number.isFinite(width) && width >= 40 && width <= 1_000)) return false;
  if (projectUi.activeSurface !== "overview" && projectUi.activeSurface !== "knowledge") return false;
  const acceptedKnowledgeTypes = candidate.schema === LEGACY_WORKSPACE_STATE_SCHEMA
    ? ["Memory", "Skill", "Prompt Note", "Refinement", "Subagent"]
    : ["Memory", "Skill", "Prompt Note", "Refinement"];
  return knowledge.items.every((item) => {
    if (!item || typeof item !== "object") return false;
    const record = item as Record<string, unknown>;
    return isBoundedString(record.id, 1_024)
      && acceptedKnowledgeTypes.includes(String(record.type))
      && isBoundedString(record.title)
      && isBoundedString(record.sourceAgent)
      && isBoundedString(record.sourceRun)
      && isBoundedString(record.trigger)
      && isBoundedString(record.outcome)
      && isBoundedString(record.content, 1_048_576)
      && Array.isArray(record.tags)
      && record.tags.length <= 128
      && record.tags.every((tag) => isBoundedString(tag, 256))
      && isBoundedString(record.version, 256)
      && isBoundedString(record.updatedAt, 64)
      && !Number.isNaN(Date.parse(record.updatedAt));
  });
}

export function serializeWorkspaceProjectFile(name: string, payload: WorkspaceStatePayload): string {
  const trimmedName = name.trim().slice(0, 80);
  if (!trimmedName) throw new Error("Project name is required.");
  if (!isWorkspaceStatePayload(payload)) throw new Error(`Project must use ${WORKSPACE_STATE_SCHEMA}.`);
  const file: WorkspaceProjectFile = {
    schema: WORKSPACE_PROJECT_FILE_SCHEMA,
    exportedAt: new Date().toISOString(),
    name: trimmedName,
    payload,
  };
  const serialized = JSON.stringify(file, null, 2);
  if (new TextEncoder().encode(serialized).byteLength > MAX_WORKSPACE_STATE_BYTES) {
    throw new Error("Project is larger than the 32 MB file limit.");
  }
  return serialized;
}

export function parseWorkspaceProjectFile(serialized: string): { name: string; payload: WorkspaceStatePayload } {
  if (new TextEncoder().encode(serialized).byteLength > MAX_WORKSPACE_STATE_BYTES) {
    throw new Error("Project is larger than the 32 MB file limit.");
  }
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch {
    throw new Error("Project file is not valid JSON.");
  }
  if (!value || typeof value !== "object") throw new Error("Project file is malformed.");
  const candidate = value as Record<string, unknown>;
  if (
    candidate.schema !== WORKSPACE_PROJECT_FILE_SCHEMA &&
    candidate.schema !== LEGACY_WORKSPACE_PROJECT_FILE_SCHEMA
  ) throw new Error("Project file format is unsupported.");
  const name = typeof candidate.name === "string" ? candidate.name.trim().slice(0, 80) : "";
  if (!name) throw new Error("Project file does not contain a valid name.");
  if (!isWorkspaceStatePayload(candidate.payload)) throw new Error("Project payload is invalid or unsupported.");
  return { name, payload: candidate.payload };
}
