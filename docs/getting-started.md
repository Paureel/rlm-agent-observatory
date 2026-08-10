# Getting started

## Requirements

- Windows, macOS, or Linux.
- Git available on `PATH`.
- Node.js 22.13 or newer.
- A locally installed Prime Agent for real runs.

## Install the observatory

```bash
git clone https://github.com/Paureel/rlm-agent-observatory.git
cd rlm-agent-observatory
npm install
```

The root install performs two separate operations:

1. Installs the observatory’s UI and local bridge packages.
2. Reads `prime-agent.lock.json`, clones Prime Agent into the ignored `upstream/prime-agent` directory, checks out the exact locked commit, verifies its version and origin, then installs the upstream workspace dependencies with lifecycle scripts disabled.

The upstream checkout is a dependency, not a submodule and not part of this repository. Confirm the boundary and environment:

```bash
npm run doctor
npm run check:boundary
```

To repair a missing or incomplete dependency checkout:

```bash
npm run setup:prime
```

Use `npm run setup:prime -- --force` only when you intentionally want to reinstall upstream dependencies. The installer refuses to switch the pinned revision over a dirty upstream worktree.

## Start the application

```bash
npm run dev
```

Open `http://localhost:3000`. The overview and Knowledge tab form one application and share one active source. With no telemetry connection or restored project, both are honestly empty.

## Install and authenticate Prime Agent

Follow the upstream [Prime Agent quick start](https://github.com/PrimeIntellect-ai/prime-agent#quick-start). Start `prime-agent`, run `/login`, choose the subscription or API-key provider, and verify `prime-agent status` reports a healthy background service.

The observatory never handles or stores the provider credential. Prime owns authentication; the observatory attaches only to the local daemon’s public observer interface.

Continue with [Observe a live run](tutorial-live-run.md).
