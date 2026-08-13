# Troubleshooting

## `npm install` cannot clone Prime Agent

Confirm Git and network access, then run `npm run setup:prime`. If `upstream/prime-agent` exists but is not the expected Git checkout, move that directory outside the repository and retry. Do not force-add it to Git.

## The installer reports local upstream changes

Recursopus will not overwrite them. Preserve the changes in a separate Prime Agent clone or remove the ignored checkout, then run `npm run setup:prime` again.

## Bare `http://localhost:3000` is empty

That URL has no telemetry source. Start `npm run telemetry:bridge` and open the complete Dashboard URL it prints, or choose `SAVE / LOAD` and restore a project.

## The bridge cannot connect

Run `prime-agent status`, then `prime-agent doctor --fix` if the upstream CLI recommends it. Confirm the installed Prime version matches the protocol/schema recorded in `prime-agent.lock.json`. Authentication and the daemon belong to Prime, not the dashboard.

## Luna reports that Prime needs a newer Codex version

Run `npm run configure:prime-oauth`, then retry the Prime run. Recursopus writes only the non-secret Codex protocol `version` header to Prime's supported `~/.prime/agent/models.json` configuration; it does not copy or modify OAuth credentials. The command preserves other provider configuration and creates a timestamped backup before changing an existing file.

## `CONNECTING` never becomes `DAEMON LIVE`

- Keep the bridge terminal open.
- Open the exact generated URL, including the encoded token.
- Ensure the dashboard runs on `http://localhost:3000`; another origin is rejected.
- Check `http://127.0.0.1:4319/health` for `ok`, `roots`, and `lastError`.
- If multiple roots exist, explicitly select a root as described in the live-run tutorial.

The bridge automatically launches a replacement Prime supervisor and reattaches its observers after an unexpected daemon-socket loss. Previously observed topology and timeline history remain in the running bridge projection while the new authoritative snapshot updates current state. If `/health` remains unhealthy after the bounded recovery window, keep the completed project artifacts intact and restart only `npm run telemetry:bridge` with the same port and token.

## The root is idle but an old tool appears active

The current dashboard closes stale open tool/status spans when the authoritative run reaches idle or final output. If it recurs, record the health response and a synthetic reproduction; do not post private transcript data.

## Timeline history disappeared

Confirm you did not unload the project or attach a different root. Periodic resyncs should merge observed history. Run the telemetry tests and file a bug with the Recursopus revision, Prime version, and redacted reproduction.

## Knowledge appears and disappears

Only Prime’s structured harness state is knowledge. Transcript-derived items are intentionally excluded. Structured records should survive thinner resnapshots within the same root; changing/unloading the project clears them together with the run.

## Save/load fails locally

Confirm the browser permits IndexedDB for `http://localhost:3000` and is not in an ephemeral profile. Check the vault status message for schema or 32 MiB size errors, then inspect browser storage and console diagnostics. Export important projects before clearing site data. `IMPORT PROJECT` accepts only validated Recursopus project files.

## Production server does not become ready

Run `npm run verify`, then inspect `GET http://127.0.0.1:3000/api/health`. The production application intentionally binds only to loopback. A port conflict fails startup instead of silently selecting another port.

## Run every diagnostic

```bash
npm run doctor
npm run verify
```
