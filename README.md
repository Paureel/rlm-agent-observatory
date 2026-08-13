<p align="center">
  <a href="docs/images/readme-hero.png">
    <img src="docs/images/readme-hero.png" alt="Recursopus recursive agent swarm with root-centered execution rings and live telemetry traces">
  </a>
</p>

<h1 align="center">Recursopus</h1>

<p align="center">
  Inspect deep and wide recursive agent swarms, replay every run, and visualize learned knowledge in real time.
</p>

<p align="center">
  <a href="https://github.com/Paureel/recursopus/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Paureel/recursopus/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-d4ff37.svg"></a>
  <a href="prime-agent.lock.json"><img alt="Prime Agent 0.7.1" src="https://img.shields.io/badge/Prime%20Agent-pinned%200.7.1-9c7cff.svg"></a>
  <a href="package.json"><img alt="Node 22.13 or newer" src="https://img.shields.io/badge/Node-%E2%89%A522.13-2de2b4.svg?logo=nodedotjs&logoColor=white"></a>
  <a href="https://github.com/Paureel"><img alt="GitHub Paureel" src="https://img.shields.io/badge/GitHub-Paureel-181717.svg?logo=github"></a>
  <a href="https://www.linkedin.com/in/agpphd/"><img alt="LinkedIn Aurél Prósz" src="https://img.shields.io/badge/LinkedIn-Aur%C3%A9l%20Pr%C3%B3sz-0A66C2.svg?logo=linkedin&logoColor=white"></a>
  <a href="https://x.com/aurel_pr"><img alt="X @aurel_pr" src="https://img.shields.io/badge/X-%40aurel__pr-000000.svg?logo=x&logoColor=white"></a>
</p>

Recursopus turns [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent)'s public daemon stream into one unified operational view: circular topology, synchronized execution history, structured activity, per-agent transcript output, causal inspection, durable knowledge, and complete project save/load. It currently works with Prime Agent only. Support for other recursive-agent frameworks is planned.

## Design a run before launch

[`designer/`](designer/) contains Agent Blueprint Designer, a separate application that launches independently from the observatory. Describe a problem, let the local Codex CLI draft an agent/subagent topology, edit fixed and dynamic allocation constraints visually, and export a versioned `.rlm-blueprint.json` launch contract for future runtime integration.

```bash
cd designer
npm install
npm run dev
```

Its virtual canvas supports thousand-level depth and hundreds of sibling branches through viewport culling and semantic zoom. The designer and observatory share no UI runtime or stored state; their only planned handoff is the validated blueprint file.

### Planning flow

The planner keeps semantic design and deterministic expansion separate. Codex proposes compact role families from the mission, while the local expander turns explicit items, ranges, per-parent roles, and chains into a concrete graph. Every generated node remains inspectable and editable before export.

```mermaid
flowchart LR
    A["Mission and operating envelope"] --> B["Local Codex planner"]
    B --> C["Compact topology intent"]
    C --> D["Deterministic local expander"]
    D --> E["Visual contract editor"]
    E --> F["Validated blueprint"]
    E --> G["Fixed roles and dependencies"]
    E --> H["Bounded dynamic spawn policies"]
    E --> I["Models, tools, budgets, and outputs"]
    F -. future launcher handoff .-> J["Prime Agent runtime"]
```

The full workspace keeps the mission envelope, topology, navigation controls, and selected node contract visible together. Large plans use viewport culling and semantic zoom instead of mounting one interface element per agent.

[![Agent Blueprint Designer showing the mission envelope, recursive topology, and root node contract](docs/images/tutorial-blueprint-overview.png)](docs/images/tutorial-blueprint-overview.png)

Dynamic roles are explicit runtime policies, not vague annotations. The contract inspector exposes the minimum and maximum population, spawn condition, stop condition, tool allowance, output requirements, dependencies, and inherited model settings.

[![Agent Blueprint Designer showing a bounded dynamic market cartographer role and its spawn policy](docs/images/tutorial-blueprint-dynamic-role.png)](docs/images/tutorial-blueprint-dynamic-role.png)

See the [designer guide](designer/README.md) for topology semantics, large-canvas navigation, blueprint validation, and independent production commands.

## What you can inspect

- Recursive topology that remains legible across wide fan-out and deep nesting.
- A non-resetting execution timeline with a live edge, historical cursor, filters, and linked selection.
- Agent output classified as prompts, assistant output, protected reasoning markers, tool arguments, tool results, and errors.
- Status, token usage, tasks, evidence, relationships, and source events in the inspector.
- Agent-pool reconciliation for orphaned workers, missing attachment leases, stalled execution or compaction, cleanup conflicts, and planned-versus-actual topology drift.
- A durable role and task registry that keeps meaningful agent names and safe runtime recaps across daemon reconnects and saved-project replay.
- Prime's structured durable memories, skills, prompt notes, and refinements, never guessed from transcript prose.
- Atomic project snapshots that save and restore the run, timeline, transcript, topology, selection, and knowledge together.
- Authenticated loopback telemetry with bounded buffers, explicit completeness, and credential filtering.

## Quick start

Prerequisites: [Git](https://git-scm.com/) and Node.js 22.13 or newer.

```bash
git clone https://github.com/Paureel/recursopus.git
cd recursopus
npm install
npm run doctor
npm run dev
```

`npm install` automatically clones the reviewed Prime Agent revision declared in [`prime-agent.lock.json`](prime-agent.lock.json) and installs its local runtime dependencies with lifecycle scripts disabled. Open `http://localhost:3000` after the development server starts.

An empty dashboard is intentional: it represents no attached run. Start the local bridge to observe a real Prime session, or load a previously saved project from the header.

## Observe a real run

1. Install and start [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent#quick-start) if it is not already installed. On first launch, run `/login` inside Prime Agent and choose `openai-codex` to use your ChatGPT subscription through OAuth.
2. Start Recursopus with `npm run dev`.
3. In another terminal, start the read-only bridge with `npm run telemetry:bridge`.
4. Open the complete Dashboard URL printed by the bridge. It includes the random loopback token required by the event stream.
5. Start or resume a Prime Agent run. The bridge discovers active depth-zero roots automatically.

To launch a prompt file through the pinned Luna/max validation harness:

```bash
npm run telemetry:run -- path/to/prompt.md my-run-name
```

The bridge binds to `127.0.0.1`, accepts the local dashboard origin only, and does not modify Prime sessions. Read the [live-run tutorial](docs/tutorial-live-run.md) and [security model](docs/security-and-privacy.md) before sharing captures or saved projects.

## Operational workflow

Keep the dashboard, bridge, and Prime Agent in separate terminals:

```bash
# Terminal 1: Recursopus
npm run dev

# Terminal 2: read-only Prime daemon bridge
npm run telemetry:bridge

# Terminal 3: Prime Agent
prime-agent
```

Open the complete Dashboard URL printed by the bridge, not bare `localhost:3000`. A healthy attachment shows `DAEMON LIVE`, the selected root, agent count, recursive topology, execution timeline, and activity stream. Select a node to inspect its classified output and causal trace. Choose `KN` to inspect structured harness knowledge from the same run, and use `SAVE / LOAD` to checkpoint or restore the complete run and knowledge state atomically.

Choose `POOL HEALTH` to reconcile Prime's published roster with child-task ownership. It separates orphan, lease, cleanup, and topology failures from workers that are merely waiting. A compaction that stops advancing is escalated through the bounded recovery policy instead of leaving the workflow silently stalled.

Saved projects remain in browser IndexedDB unless explicitly exported. Both saved projects and exported files can contain prompts and credential-filtered tool payloads, so treat them as sensitive data.

## Repository boundary

```text
recursopus/                 this repository
|-- app/                    dashboard, telemetry projection, and project vault
|-- scripts/                observer bridge, launcher, installer, and checks
|-- docs/                   tutorials, architecture, and operations
|-- tests/                  production and rendered-output integrity checks
|-- upstream/prime-agent/   ignored dependency checkout; never tracked
`-- prime-agent.lock.json   reviewed upstream URL, version, and commit
```

The boundary is enforced by `.gitignore`, `npm run check:boundary`, and CI. The installer refuses a different origin, refuses a non-pinned version, and will not switch revisions over local changes.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run setup:prime` | Clone or verify the pinned Prime Agent dependency and install its workspace packages. |
| `npm run configure:prime-oauth` | Preserve Prime's user model configuration and apply the supported Codex protocol header required by the pinned Prime release. |
| `npm run doctor` | Check Node, Git, repository boundary, pinned revision, and runtime. |
| `npm run dev` | Start Recursopus at `http://localhost:3000`. |
| `cd designer && npm run dev` | Start Agent Blueprint Designer and its loopback Codex sidecar. |
| `cd designer && npm run verify` | Verify planner expansion, thousand-level layout, contracts, types, and production build. |
| `npm run start` | Start the built production application on loopback. |
| `npm run telemetry:bridge` | Attach a token-protected read-only SSE bridge to the Prime daemon. |
| `npm run telemetry:run -- <prompt> <name>` | Launch a Luna/max Prime root from a prompt file. |
| `npm run run -- <run.json>` | Transactionally preflight and launch a versioned, restart-safe recursive workflow. |
| `npm run runtime:clean` | Remove finalized runtime histories older than 30 days without touching active runs. |
| `npm run build` | Build the production application. |
| `npm run verify` | Run the complete production release gate. |
| `npm test` | Build and run rendered-output checks. |
| `npm run telemetry:test` | Run the bridge contract, sequence, and redaction tests. |
| `npm run lint` | Lint first-party source only. |
| `npm run check:boundary` | Prove no Prime Agent source is tracked here. |

## Production operation

Run the full gate, build, and start the loopback-only application:

```bash
npm run verify
npm run build
npm run start
```

`GET /api/health` reports application readiness. `npm start` runs the built standalone server and defaults to `HOST=127.0.0.1` and `PORT=3000`; operators can override those environment variables deliberately. Expose it to another machine only behind an operator-controlled authenticated proxy, and configure an equally strict telemetry origin policy first.

Saved projects live in browser IndexedDB and are never uploaded to the application server. Use `EXPORT` to create a portable `.recursopus.json` backup and `IMPORT PROJECT` to restore it in another compatible browser profile. Legacy `.rlmobservatory.json` files remain importable. Treat both the browser profile and exported project files as sensitive.

## Documentation

- [Documentation index](docs/README.md)
- [Getting started](docs/getting-started.md)
- [Tutorial: observe a live run](docs/tutorial-live-run.md)
- [Tutorial: investigate and replay](docs/tutorial-investigation.md)
- [Tutorial: durable knowledge](docs/tutorial-knowledge.md)
- [Tutorial: save and restore a project](docs/tutorial-save-and-replay.md)
- [Architecture and data flow](docs/architecture.md)
- [Telemetry contract](docs/telemetry-contract.md)
- [Security and privacy](docs/security-and-privacy.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Development and testing](docs/development.md)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md), run the full verification suite, and keep all changes outside `upstream/prime-agent`. Security reports belong in the private process described in [SECURITY.md](SECURITY.md), not in public issues.

## License and independence

Recursopus is released under the [MIT License](LICENSE). Prime Agent is a separate upstream project distributed under its own MIT license; its required notice is preserved in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This project is independent and is not affiliated with, sponsored by, or endorsed by Prime Intellect, Inc. "Prime Agent" and "Prime Intellect" are used only to identify compatibility and observed telemetry sources.
