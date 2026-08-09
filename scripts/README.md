# Prime Agent daemon bridge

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
- Working directories, session paths, prompts, reasoning, goal text, child prompt labels, tool arguments/results, output chunks, spawn code, diagnostics, and raw daemon identities are omitted or one-way hashed before serialization.
- Each root starts with one atomic `snapshot.replace`. Adapter cursors are contiguous for every emitted upsert. Prime's public observer stream can legitimately skip sequence numbers after capability filtering, so the adapter does not invent resets from numeric jumps. `DaemonAgentConnection` owns Prime replay/gap recovery; its public `session_resynced` signal becomes an atomic replacement snapshot. A Prime cursor generation change also forces an atomic resnapshot.
- A slow browser is reset instead of receiving an unbounded queue.

The `prime-dashboard.v1` envelope has no completeness field. `/health` therefore publishes explicit completeness metadata: the active-root roster is complete at the last poll, snapshots are atomic current projections, live deltas are sequenced, historical replay is not available from the Prime daemon, and sensitive content is intentionally omitted. This is an observability projection, not a transcript or durable event journal.
