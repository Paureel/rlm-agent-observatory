import type { PrimeTelemetryState } from "./prime-telemetry";

export const WORKSPACE_STATE_SCHEMA = "prime-observe-state@1" as const;

export interface RunWorkspaceState {
  schema: typeof WORKSPACE_STATE_SCHEMA;
  kind: "run";
  capturedAt: string;
  source: {
    mode: "daemon" | "simulated" | "saved";
    telemetryUrl: string | null;
    rootSessionId: string | null;
    observedAt: string | null;
  };
  telemetryState: PrimeTelemetryState | null;
  ui: {
    selectedId: string;
    live: boolean;
    query: string;
    activeTab: "overview" | "trace" | "context";
    investigationTime: number | null;
    investigationLabel: string | null;
    investigationEventId: string | null;
  };
}

export interface KnowledgeWorkspaceState {
  schema: typeof WORKSPACE_STATE_SCHEMA;
  kind: "knowledge";
  capturedAt: string;
  source: { mode: "knowledge" };
  items: unknown[];
  ui: {
    selectedId: string;
    activeType: string;
    query: string;
    sortNewest: boolean;
    columnWidths: { type: number; title: number; source: number };
  };
}

export type WorkspaceStatePayload = RunWorkspaceState | KnowledgeWorkspaceState;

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

export function isWorkspaceStatePayload(value: unknown): value is WorkspaceStatePayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return candidate.schema === WORKSPACE_STATE_SCHEMA && (candidate.kind === "run" || candidate.kind === "knowledge");
}
