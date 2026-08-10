# Telemetry contract

The browser consumes versioned `prime-dashboard.v1` envelopes from the local bridge. Every envelope contains a root identifier, adapter cursor, payload, event identifier, and timestamp.

## Lifecycle

1. Connect to Prime and validate daemon protocol/schema.
2. List active depth-zero roots.
3. Attach through public observer APIs.
4. Normalize and emit one atomic `snapshot.replace`.
5. Emit contiguous adapter-sequenced entity upserts.
6. Replace atomically on Prime resync/session replacement or cursor generation change.
7. Emit `session.closed` when the root leaves the active roster.

Snapshot history is merged deliberately: current projections update current entities but do not erase already observed timeline, message, activity, or structured knowledge history merely because a later snapshot is thinner.

## Entity families

- Sessions and agents.
- Status spans and activity events.
- Goals/tasks and declared evidence.
- Classified transcript messages.
- Usage samples.
- Structured durable knowledge.

## Completeness

`/health` reports the evidence boundary:

- Active-root roster: complete at the last poll.
- Projection: atomic at attach and resync.
- Deltas: sequenced live upserts.
- Historical replay: retained only from what the observer has received; Prime does not expose a complete historical daemon journal.
- Sensitive content: local prompts and credential-filtered, bounded tool payloads may be present. Raw hidden reasoning is not emitted.

Unknown, protected, inferred, latest-only, and unavailable values must remain explicit in the UI. See [prime-runtime-map.md](prime-runtime-map.md) for the underlying Prime protocol research.
