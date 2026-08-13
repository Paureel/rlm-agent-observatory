# Architecture

Recursopus is one application with two views over one source: Overview (`OV`) and Knowledge (`KN`). The active source is either a validated live Prime projection, one restored project, or empty.

```text
Prime supervisor socket
        │ public observer APIs
        ▼
loopback bridge (127.0.0.1, token, origin check)
        │ normalized prime-dashboard.v1 SSE envelopes
        ▼
ordered client reducer ──► coalesced visual commits
        │
        ├─ unified run/project context ──► Overview
        ├─ structured durable records ──► Knowledge
        └─ state serializer ──► browser IndexedDB + portable project file
```

## Dependency boundary

The tracked repository contains only Recursopus code. `scripts/setup-prime-agent.mjs` clones the URL and full revision declared in `prime-agent.lock.json` into ignored `upstream/prime-agent`. Bridge scripts import Prime’s public source contracts from that checkout. This avoids vendoring, modifying, committing, or pushing the upstream repository.

## Bridge

The bridge uses one read-only `DaemonClient` and public `DaemonAgentConnection` observers. It discovers active depth-zero roots, emits an atomic `snapshot.replace`, then sequenced upserts. Prime-owned resync signals trigger an atomic replacement. Adapter sequence is contiguous even when Prime’s internal stream filters unsupported events.

## Client state

Root roster polling refreshes material runtime changes, including worker failure, compaction, task state, diagnostics, names, and recaps. Every child update emits bounded agent, status, and task upserts. A successful `compaction_end` immediately returns the projected workflow to progress; a long-running compaction receives a bounded read-only snapshot probe so dropped telemetry cannot strand the observatory in a stale compacting state.

`usePrimeTelemetry` validates envelopes and applies them immediately to an ordered reducer. React publication is coalesced during bursts to prevent flicker. The projection retains bounded history so the execution timeline does not reset on periodic current-state snapshots.

The shared investigation cursor projects topology, activity, trace, output, and inspector into the same historical slice. Fields unavailable historically are labelled latest-only rather than backfilled.

`deriveAgentPoolHealth` is a pure reconciliation layer over the same snapshot. It builds the persistent role/task registry and identifies orphaned agents, missing attachment identities, stalled workers, failed cleanup, and planned-versus-actual topology drift without mutating Prime. The Overview's `POOL HEALTH` mode renders only the bounded issue set and a progressively disclosed registry, which remains usable for thousand-agent pools.

## Knowledge

`deriveKnowledgeFromRun` reads only structured Prime continual-harness state. Knowledge records and their source run live in the unified project context, so switching tabs, saving, loading, or unloading cannot create cross-run mixtures.

## Persistence

The browser project vault stores validated, whole-project snapshots in IndexedDB. It has no server-side write path. Operators can export the current schema as a portable `.recursopus.json` file and import it into another browser profile. Loading validates size and structure before restoring the complete application source atomically. Legacy `.rlmobservatory.json` files and both pre-Recursopus state schemas remain readable. On first use, Recursopus copies valid records from the legacy IndexedDB store into its new store without deleting the original database.

The vault retains at most 100 projects and rejects snapshots larger than 32 MiB. The telemetry locator is sanitized before serialization so query parameters shaped like tokens, secrets, credentials, or authorization values are not persisted.
