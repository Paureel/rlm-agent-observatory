import type {
  DashboardKnowledgeRecord,
  DashboardKnowledgeType,
  PrimeTelemetryState,
} from "./prime-telemetry";

export type KnowledgeType = DashboardKnowledgeType;
export type KnowledgeItem = DashboardKnowledgeRecord;

/**
 * Project only first-class durable records supplied by Prime telemetry.
 * Transcript prose, tool activity, statuses, and agent topology are run evidence,
 * not knowledge, and must never be promoted heuristically.
 */
export function deriveKnowledgeFromRun(state: PrimeTelemetryState): KnowledgeItem[] {
  return (state.snapshot?.knowledge ?? [])
    .slice()
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.title.localeCompare(right.title));
}
