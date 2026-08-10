# Tutorial: investigate and replay

The overview is a linked investigation surface. Selection and time are shared across panes so a historical question has one answer everywhere.

## Select an agent

Click a node in the circular map or an agent row in the execution timeline. The right inspector switches to that agent. The relationship path remains visible, and ancestor labels are retained even at dense fan-out.

## Move through time

Click or drag the timeline ruler or an empty track. You can also focus the ruler and use:

- Arrow keys for fine movement.
- Page Up and Page Down for coarser movement.
- Home for the window start.
- End or Escape to return to the live edge.

When investigation mode is active, topology statuses, activity records, inspector state, evidence, and transcript records are bounded to the same cursor. Latest-only counters are explicitly labelled and never presented as historical replay.

## Start from an event

Click an Activity row or a timeline span. The event’s actual timestamp becomes the investigation cursor and its agent becomes selected. Filtering the Activity list does not change that anchor.

## Inspect output and trace

The Agent Output tab classifies each available record:

- `PROMPT` — user or harness input emitted by Prime.
- `ASSISTANT · LIVE` or `ASSISTANT · FINAL` — model-visible output.
- `REASONING · PROTECTED` — a marker that hidden reasoning exists but is not available.
- `TOOL ARGUMENTS`, `TOOL RESULT`, or `ERROR` — bounded, credential-filtered local payloads when Prime emits them.

The Trace tab shows the selected span, parent/related spans, exact identifiers, timing, declared evidence, and available redacted input/output/error. Use related-span controls to walk the causal graph without moving to an unrelated timestamp.

## Return live

Use `RETURN LIVE`, the timeline’s `LIVE` control, End, or Escape. The historical cursor clears and every linked pane returns to the live projection.
