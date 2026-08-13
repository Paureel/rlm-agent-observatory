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
- Durable agent roles, safe task recaps, active-session attachment identities, and parent/task ownership.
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
- Historical replay: retained from the bounded local observer journal plus periodic atomic snapshots; Prime does not expose a complete historical daemon journal.
- Sensitive content: local prompts and credential-filtered, bounded tool payloads may be present. Raw hidden reasoning is not emitted.

Unknown, protected, inferred, latest-only, and unavailable values must remain explicit in the UI. See [prime-runtime-map.md](prime-runtime-map.md) for the underlying Prime protocol research.

## Agent-pool reconciliation

Pool health is derived from the latest atomic snapshot and does not invent an external scheduler state. Recursopus compares the actual agent roster and parent edges with Prime's published `rlm_task` ownership records, active-session identities, lifecycle states, worker state, status-transition timestamps, and runtime diagnostics.

- A live root or child without an active-session identity is reported as a missing attachment lease. This is observable attachment ownership, not a claim that Prime exposed its internal filesystem lock.
- A child whose parent is absent, cyclic, or at an inconsistent depth is reported as an orphan or relationship mismatch.
- An active task whose child is absent, or whose published owner differs from the actual parent, is reported as planned-versus-actual topology drift.
- A terminal task paired with a still-running child, an archived agent with active work, or a Prime cleanup diagnostic is reported as a cleanup failure.
- Status age is evaluated with separate work, wait, and compaction windows. Normal compaction remains healthy; a compaction that exceeds its window becomes a critical stalled-compaction signal.

Meaningful names, roles, task recaps, registration times, and stable opaque identities live on the agent entity. Same-run replacement snapshots merge those durable fields instead of replacing them with reconnect-time generic labels. Project save/load therefore restores the exact registry alongside the topology and execution history.

## Run control and recovery

The optional `recursopus-run@1` controller contract keeps workflow orchestration outside prompts. It records stable logical roles, exact runtime names, parent relationships, expected cardinality, phase state, harness digests, artifact hashes, cleanup gates and held-out access policy. Child completion, result submission, parent acknowledgement and cleanup permission are distinct states.

Roster polling is single-flight with exponential backoff. Closing children are tombstoned before observer attachment, stalled compaction receives one checkpoint/abort/resume attempt, and the root receives a durable continuation only after terminal state, report acknowledgement and lease cleanup agree. The dashboard exposes both the authoritative current pool and the complete observed-run registry.
