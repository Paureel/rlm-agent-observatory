# Prime / Observe

A dense, real-time observability command center for deeply recursive [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent) runs. It combines a circular five-layer topology, synchronized execution timeline, activity stream, agent inspector, and causal replay in one screen.

The default page is an explicitly labeled 20-agent simulated run so the full layout is reviewable without a daemon. A validated local SSE path switches every data-bearing pane to redacted, source-accurate Prime daemon telemetry.

## Run locally

Requires Node.js 22.13 or newer.

```powershell
npm install
npm run dev
```

Open `http://localhost:3000/`. Build progress is available at `http://localhost:3000/progress`.

## Attach a real Prime run

The Prime checkout used for validation lives at `upstream/prime-agent` and is intentionally excluded from this site's Git history. With a compatible Prime v0.7.1 daemon running:

```powershell
npm run telemetry:bridge
```

Open the complete dashboard URL printed by the bridge. The bridge binds only to `127.0.0.1`, requires a random per-launch token, allows only the local dashboard origin, attaches as a read-only observer, and redacts prompts, reasoning, paths, tool arguments/results, and raw daemon identities. See [scripts/README.md](scripts/README.md) for the exact evidence and completeness contract.

For a local Luna/max validation run:

```powershell
npm run telemetry:run
```

## Verification

```powershell
npm test
npm run telemetry:test
npx eslint app --ignore-pattern upstream --max-warnings=0
```

The production build uses Vinext for Cloudflare-compatible deployment. The hosted dashboard remains in the honest simulated mode because a browser-hosted site cannot attach directly to a user's local named pipe; real telemetry is deliberately loopback-only.
