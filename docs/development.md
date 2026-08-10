# Development and testing

## First-party areas

- `app/components` — topology, timeline, overview, knowledge, vault, and branding.
- `app/lib` — telemetry schema/reducer/projection, knowledge derivation/export, project serialization.
- `app/lib/workspace-state*` — validated browser-local project persistence and portable files.
- `scripts` — Prime adapter, launcher, installer, and boundary checks.
- `tests` — production-render and integration assertions.

`upstream/prime-agent` is an ignored dependency. Never patch it as part of an observatory contribution.

## Local loop

```bash
npm run doctor
npm run dev
```

Use a synthetic Prime run for browser testing. For UI changes, verify:

- 1680×944, 1440×900, and a narrow responsive viewport.
- Empty, connecting, live, historical, saved replay, and disconnected states.
- Topology selection, timeline filters/scrubbing, Activity anchoring, every inspector tab, output following, tab transitions, Knowledge search/resize/scroll, Excel export, and save/load/unload.
- No page overflow, label collisions, flicker, cursor disagreement, or later-than-cursor evidence.

## Automated checks

```bash
npm run check:boundary
npm run typecheck
npm run lint
npm run test:unit
npm run telemetry:test
npm test
npm run release:check
```

`npm run verify` runs that complete sequence. `npm test` performs a production build before rendered-output assertions, and `release:check` boots the compiled server and probes the UI, health endpoint, notices, and security headers. The telemetry suite exercises normalization, sequence handling, snapshots, redaction, classified transcript records, knowledge, and stale-status reconciliation. The state unit suite validates portable-file round trips and rejects malformed or oversized project data.

## Updating the Prime pin

Treat a pin update as a compatibility change:

1. Review the upstream commit and license.
2. Update `repository`, `revision`, and `version` in `prime-agent.lock.json`.
3. Remove or move the ignored checkout, then run `npm run setup:prime`.
4. Update protocol/schema constants and normalization only when supported by upstream evidence.
5. Run all automated and browser checks against a real Prime run.
6. Document the compatibility change in `CHANGELOG.md`.

Do not replace the full revision with a branch or mutable tag.
