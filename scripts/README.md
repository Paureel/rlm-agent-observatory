# RLM Agent Observatory bridge for Prime Agent

`prime-daemon-bridge.ts` is the local, read-only production evidence path for the dashboard. It uses Prime Agent's public `DaemonClient` and `DaemonAgentConnection` APIs against the supervisor socket. It never reads session JSONL, diagnostic logs, worker sockets, or private worker frames.

## Run

From the dashboard repository root, with the Prime Agent daemon running:

```powershell
npm run telemetry:bridge
```

The bridge prints a complete dashboard URL such as:

```text
http://localhost:3000/?telemetry=http%3A%2F%2F127.0.0.1%3A4319%2Fevents%3Ftoken%3D...
```

Open that exact URL. To select a specific root from `/health`, add `root=<opaque-root-id>` to the inner `/events` URL before URL-encoding it as the dashboard's `telemetry` parameter.

Optional flags are `--port 4319`, `--socket <Prime socket or named pipe>`, and `--token <at-least-24-character-token>`. The default token is random for every launch.

## Safety and evidence integrity

- The HTTP server is hard-bound to `127.0.0.1`.
- Browser CORS is granted only to `http://localhost:3000`; every other supplied Origin receives `403`.
- `/events` requires the per-launch bearer token in its query string.
- Attachments advertise `supportsExtensionUi: false`, omit `extension_ui` and `client_owned_sessions`, and send neither client environment nor launch environment.
- The only direct supervisor roster request is the read-only `list` command. All per-session reads go through the public observer connection.
- Goal text, child prompt labels, spawn code, diagnostics, and raw hidden reasoning are omitted from first-class telemetry fields. On the authenticated loopback feed, prompts are shown in full; credential-filtered tool arguments/results are bounded and marked as local sensitive data. These visibly classified transcript records are streamed for selected-agent inspection and preserved in saved project states. Private reasoning is represented only by a protected marker; raw chain-of-thought is never emitted. Tool payloads can contain local paths or runtime identifiers, so the authenticated loopback feed and saved project files must be treated as sensitive.
- Knowledge is read directly from Prime's structured global/local continual-harness state. Transcript prose, topology, tool activity, and status labels are never inferred into knowledge. The dashboard excludes the retired Subagent knowledge category while retaining Prime's Memory, Skill, Prompt Note, and Refinement records.
- Each root starts with one atomic `snapshot.replace`. Adapter cursors are contiguous for every emitted upsert. Prime's public observer stream can legitimately skip sequence numbers after capability filtering, so the adapter does not invent resets from numeric jumps. `DaemonAgentConnection` owns Prime replay/gap recovery; its public `session_resynced` signal becomes an atomic replacement snapshot. A Prime cursor generation change also forces an atomic resnapshot.
- A slow browser is reset instead of receiving an unbounded queue.
- The client reduces every SSE envelope immediately but coalesces visual commits during bursts. Transcript scrolling never changes follow mode. The operator can explicitly press `FOLLOWING` to pause, count unseen updates, and resume; same-endpoint reconnects retain the exact visible snapshot and scroll position.

The `prime-dashboard.v1` envelope has no completeness field. `/health` therefore publishes explicit completeness metadata: the active-root roster is complete at the last poll, snapshots are atomic current projections, live deltas are sequenced, and historical replay is not available from the Prime daemon. This is an observability projection, not a complete transcript or durable event journal.
