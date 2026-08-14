# Recursopus bridge for Prime Agent

`prime-daemon-bridge.ts` is the local, read-only production evidence path for the dashboard. It uses Prime Agent's public `DaemonClient` and `DaemonAgentConnection` APIs against the supervisor socket. It never reads session JSONL, diagnostic logs, worker sockets, or private worker frames.

## Run

From the dashboard repository root, with the Prime Agent daemon running:

```powershell
npm run telemetry:bridge
```

This command runs the bridge under the Recursopus supervisor. The child bridge
uses an 8 GB Node heap by default, bounded telemetry retention and coalesced
persistence, and it restarts automatically before heap exhaustion. Override the
heap only when necessary with `RECURSOPUS_BRIDGE_HEAP_MB` (minimum 1024).

For a transactional launch, use a versioned `recursopus-run@1` JSON specification:

```powershell
npm run run -- path/to/run.json
```

The run controller performs installation, OAuth, model-access, daemon, journal, dashboard, bridge, root, topology, phase and artifact readiness gates before it submits work. Root handling is explicit through `resume`, `replace`, or `new`; partial launches are rolled back. Controller state is written atomically outside the repository so an interrupted workflow can be audited or resumed without committing run data.

For a declared topology, agent creation is only admission. A durable execution ledger separately records `created -> assigned -> working -> result_submitted -> result_verified -> complete`. Work is released deepest-first in bounded waves, with total concurrency, per-parent fan-out, and Prime message-queue high-water marks. Every accepted result is bound to the observed agent session, assignment, idempotent attempt, nonce, receipt, and controller-recomputed artifact digests. Restarting an unfinished matching `resume` specification recovers that ledger automatically and never accepts the same attempt twice.

Prime's native local and global continual-harness entries are captured with their owning session, version, scope, content digest, assignment, and attempt. A role receives its own earlier knowledge and verified knowledge propagated from completed children. Later result receipts must identify every consumed version, making reuse visible in telemetry and durable project saves.

Declared topologies use a controller-owned admission barrier. Agent messaging is paused while stable logical role names are registered, the controller distinguishes live sessions and healthy retained passive sessions from historical errors, and missing or dead branches are reconciled from the manifest without duplicating healthy work. Queue saturation triggers bounded clear, abort and branch-repair passes. A sustained observer timeout restarts Prime's resident worker from its durable journal while preserving the root. On Windows, setup installs compatibility fixes for process-tree termination, stale lease reclamation and suppression of terminal-message chatter while the admission barrier is active.

If an older controller process stopped after execution began, recover that same root from its persisted state without creating a replacement run:

```powershell
npm run run:recover-topology -- --state "C:\path\to\run-state.json" --retry-worker
```

The recovery command clears only queued agent chatter, restores the resident worker when requested, rebuilds the highest dead logical branches, verifies every declared role is either live or a healthy Prime-retained passive session, then resumes scientific work.

The complete specification and recovery contract is documented in [Transactional run controller](../docs/run-controller.md). Remove finalized runtime histories older than 30 days with `npm run runtime:clean`, or set an age with `npm run runtime:clean -- --days 7`. Active runs are never removed.

The bridge prints a complete dashboard URL such as:

```text
http://localhost:3000/?telemetry=http%3A%2F%2F127.0.0.1%3A4319%2Fevents%3Ftoken%3D...
```

Open that exact URL. To select a specific root from `/health`, add `root=<opaque-root-id>` to the inner `/events` URL before URL-encoding it as the dashboard's `telemetry` parameter.

Optional bridge flags include `--port`, `--socket`, `--token`, `--state-dir`, and journal/run/global disk budgets. The default token is random for every launch.

## Safety and evidence integrity

- The HTTP server is hard-bound to `127.0.0.1`.
- Browser CORS is granted only to `http://localhost:3000`; every other supplied Origin receives `403`.
- `/events` requires the per-launch bearer token in its query string.
- Attachments advertise `supportsExtensionUi: false`, omit `extension_ui` and `client_owned_sessions`, and send neither client environment nor launch environment.
- The only direct supervisor roster request is the read-only `list` command. All per-session reads go through the public observer connection.
- Goal text, child prompt labels, spawn code, diagnostics, and raw hidden reasoning are omitted from first-class telemetry fields. On the authenticated loopback feed, prompts are shown in full; credential-filtered tool arguments/results are bounded and marked as local sensitive data. These visibly classified transcript records are streamed for selected-agent inspection and preserved in saved project states. Private reasoning is represented only by a protected marker; raw chain-of-thought is never emitted. Tool payloads can contain local paths or runtime identifiers, so the authenticated loopback feed and saved project files must be treated as sensitive.
- Knowledge is read directly from Prime's structured global/local continual-harness state. Transcript prose, topology, tool activity, and status labels are never inferred into knowledge. The dashboard excludes the retired Subagent knowledge category while retaining Prime's Memory, Skill, Prompt Note, and Refinement records.
- Each root starts with one atomic `snapshot.replace`. Adapter cursors are contiguous for every emitted upsert. Prime's public observer stream can legitimately skip sequence numbers after capability filtering, so the adapter does not invent resets from numeric jumps. `DaemonAgentConnection` owns Prime replay/gap recovery; its public `session_resynced` signal becomes an atomic replacement snapshot. A Prime cursor generation change also forces an atomic resnapshot.
- The bridge appends accepted envelopes to a bounded local journal, checkpoints atomic projections, hydrates them before reconnect, and finalizes closed roots into portable Recursopus project files. Persisted evidence is labeled separately from current daemon membership.
- Roster discovery is single-flight and adaptively backed off after timeouts. The last exact projection stays visible while the roster is temporarily stale. Terminal child observers receive tombstones, so closing-session races do not create attachment storms.
- A stale root selector receives `root_not_found` with available roots. If exactly one current root exists, the bridge attaches it and the browser replaces its URL with the authoritative root.
- A slow browser is reset instead of receiving an unbounded queue.
- The client reduces every SSE envelope immediately but coalesces visual commits during bursts. Transcript scrolling never changes follow mode. The operator can explicitly press `FOLLOWING` to pause, count unseen updates, and resume; same-endpoint reconnects retain the exact visible snapshot and scroll position.

The `prime-dashboard.v1` envelope has no completeness field. `/health` therefore publishes explicit roster freshness, persistence, recovery and disk-budget metadata. Prime remains the source of current state; the bounded Recursopus journal is the source of explicitly labeled observed history.
