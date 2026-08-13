# Getting started

## Requirements

- Windows, macOS, or Linux.
- Git available on `PATH`.
- Node.js 22.13 or newer.
- A locally installed Prime Agent for real runs.

## Install Recursopus

```bash
git clone https://github.com/Paureel/recursopus.git
cd recursopus
npm install
```

The root install performs two separate operations:

1. Installs Recursopus UI and local bridge packages.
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

Follow the upstream [Prime Agent quick start](https://github.com/PrimeIntellect-ai/prime-agent#quick-start). Start `prime-agent`, run `/login`, and choose `openai-codex` to authenticate your ChatGPT subscription through OAuth. API-key billing is not required for this path. Verify `prime-agent status` reports a healthy background service.

The setup script also merges a non-secret `version` compatibility header into Prime's supported `~/.prime/agent/models.json` provider configuration. It preserves other providers and headers and backs up an existing file before changing it. This keeps the pinned Prime 0.7.1 client compatible with the current Codex backend without modifying the ignored Prime source checkout. Reapply it at any time with:

```bash
npm run configure:prime-oauth
```

Recursopus never handles or stores the provider credential. Prime owns authentication; Recursopus attaches only to the local daemon’s public observer interface.

Continue with [Observe a live run](tutorial-live-run.md).
