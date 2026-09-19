import type { TelemetryTimelineSpan } from './telemetry-projection';

/** Combine only consecutive, identical states. Tool calls, failures and gaps stay distinct. */
export function summarizeTimelineSpans(spans: readonly TelemetryTimelineSpan[]): TelemetryTimelineSpan[] {
  const result: TelemetryTimelineSpan[] = [];
  const previousByAgent = new Map<string, TelemetryTimelineSpan>();
  for (const span of spans) {
    if (span.kind !== 'status') { result.push(span); continue; }
    const previous = previousByAgent.get(span.agentId);
    if (previous && previous.state === span.state && previous.statusDetail === span.statusDetail
      && previous.end.epochMs !== null && previous.end.epochMs === span.start.epochMs
      && previous.temporalState === 'exact' && ['exact', 'open'].includes(span.temporalState)
      && !['failed', 'closed', 'completed'].includes(String(span.state))) {
      previous.end = span.end;
      previous.durationMs = span.end.epochMs !== null && previous.start.epochMs !== null ? span.end.epochMs - previous.start.epochMs : null;
      previous.temporalState = span.temporalState;
      previous.observationCount = (previous.observationCount ?? 1) + (span.observationCount ?? 1);
      previous.evidenceKeys.push(...span.evidenceKeys);
    } else {
      const copy = { ...span, observationCount: span.observationCount ?? 1, evidenceKeys: [...span.evidenceKeys] };
      result.push(copy);
      previousByAgent.set(span.agentId, copy);
    }
  }
  for (const span of result) if ((span.observationCount ?? 1) > 1) span.evidenceKeys = [...new Set(span.evidenceKeys)];
  return result;
}
