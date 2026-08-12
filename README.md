<p align="center">
  <a href="docs/images/readme-hero.png">
    <img src="docs/images/readme-hero.png" alt="RLM Agent Observatory recursive agent topology with root-centered execution rings and live telemetry traces">
  </a>
</p>

<h1 align="center">RLM Agent Observatory</h1>

<p align="center">
  Inspect deep and wide recursive agent swarms, replay every run, and visualize learned knowledge in real time. Built for Prime Agent today, with more frameworks next.
</p>

<p align="center">
  <a href="https://github.com/Paureel/rlm-agent-observatory/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Paureel/rlm-agent-observatory/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-d4ff37.svg"></a>
  <a href="prime-agent.lock.json"><img alt="Prime Agent 0.7.1" src="https://img.shields.io/badge/Prime%20Agent-pinned%200.7.1-9c7cff.svg"></a>
  <a href="package.json"><img alt="Node 22.13 or newer" src="https://img.shields.io/badge/Node-%E2%89%A522.13-2de2b4.svg?logo=nodedotjs&logoColor=white"></a>
  <a href="https://github.com/Paureel"><img alt="GitHub Paureel" src="https://img.shields.io/badge/GitHub-Paureel-181717.svg?logo=github"></a>
  <a href="https://www.linkedin.com/in/agpphd/"><img alt="LinkedIn Aurél Prósz" src="https://img.shields.io/badge/LinkedIn-Aur%C3%A9l%20Pr%C3%B3sz-0A66C2.svg?logo=linkedin&logoColor=white"></a>
  <a href="https://x.com/aurel_pr"><img alt="X @aurel_pr" src="https://img.shields.io/badge/X-%40aurel__pr-000000.svg?logo=x&logoColor=white"></a>
</p>

RLM Agent Observatory turns [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent)’s public daemon stream into one unified operational view: circular topology, synchronized execution history, structured activity, per-agent transcript output, causal inspection, durable knowledge, and complete project save/load. It currently works with Prime Agent only, with support for other recursive-agent frameworks planned.

## Design a run before launch

[`designer/`](designer/) contains Agent Blueprint Designer, a separate application that launches independently from the observatory. Describe a problem, let the local Codex CLI draft an agent/subagent topology, edit fixed and dynamic allocation constraints visually, and export a versioned `.rlm-blueprint.json` launch contract for future runtime integration.

```bash
cd designer
npm install
npm run dev
```

Its virtual canvas supports thousand-level depth and hundreds of sibling branches through viewport culling and semantic zoom. The designer and observatory share no UI runtime or stored state; their only planned handoff is the validated blueprint file.

## What you can inspect

- Recursive topology that remains legible across wide fan-out and deep nesting.
- A non-resetting execution timeline with live edge, historical cursor, filters, and linked selection.
- Agent output classified as prompts, assistant output, protected reasoning markers, tool arguments, tool results, and errors.
- Status, token usage, tasks, evidence, relationships, and source events in the inspector.
- Prime’s structured durable memories, skills, prompt notes, and refinements, never guessed from transcript prose.
- Atomic project snapshots that save and restore the run, timeline, transcript, topology, selection, and knowledge together.
- Authenticated loopback telemetry with bounded buffers, explicit completeness, and credential filtering.

## Quick start

Prerequisites: [Git](https://git-scm.com/) and Node.js 22.13 or newer.

```bash
git clone https://github.com/Paureel/rlm-agent-observatory.git
cd rlm-agent-observatory
npm install
npm run doctor
npm run dev
```

`npm install` automatically clones the exact Prime Agent source revision in [`prime-agent.lock.json`](prime-agent.lock.json) and installs its local runtime dependencies with lifecycle scripts disabled. Open `http://localhost:3000` after the dev server starts.

An empty dashboard is intentional: it represents no attached run. Start the local bridge to observe a real Prime session, or load a previously saved project from the header.

## Observe a real run

1. Install and start [Prime Agent](https://github.com/PrimeIntellect-ai/prime-agent#quick-start) if it is not already installed. On first launch, run `/login` inside Prime Agent and choose your provider.
2. Start the observatory: `npm run dev`.
3. In another terminal, start the read-only bridge: `npm run telemetry:bridge`.
4. Open the **complete Dashboard URL printed by the bridge**. It includes the random loopback token required by the event stream.
5. Start or resume a Prime Agent run. The bridge discovers active depth-zero roots automatically.

To launch a prompt file through the pinned Luna/max validation harness:

```bash
npm run telemetry:run -- path/to/prompt.md my-run-name
```

The bridge binds to `127.0.0.1`, accepts the local dashboard origin only, and does not modify Prime sessions. See [Live-run tutorial](docs/tutorial-live-run.md) and [security model](docs/security-and-privacy.md) before sharing captures or saved projects.

## Visual tutorial

This walkthrough uses a completed **TriSL-Cancer synthetic-lethality research run** restored as one immutable project. The captured state contains 15 recursively organized agents, three execution layers, 16 replayable spans, and 13 first-class Prime harness knowledge records. The same controls work while a run is active.

### 1. Attach the observatory to Prime Agent

Keep the dashboard, bridge, and Prime Agent in separate terminals:

```bash
# Terminal 1: dashboard
npm run dev

# Terminal 2: read-only Prime daemon bridge
npm run telemetry:bridge

# Terminal 3: Prime Agent
prime-agent
```

Open the **complete Dashboard URL printed by the bridge**, not bare `localhost:3000`. A healthy attachment shows `DAEMON LIVE`, the selected root, agent count, recursive topology, live execution timeline, and activity stream. Drag the topology to pan, use the mouse wheel to zoom around the pointer, and use `FIT` to recenter the root-anchored execution rings.

[![TriSL-Cancer project loaded in RLM Agent Observatory with recursive topology and synchronized execution timeline](docs/images/tutorial-overview.png)](docs/images/tutorial-overview.png)

### 2. Inspect one agent and its emitted output

Select a node in the topology or an agent row in the timeline, then open the inspector’s `OUTPUT` tab. The transcript stays attached to that agent and visibly separates full prompts, assistant commentary, final answers, protected-reasoning markers, tool arguments, tool results, and errors. `FOLLOWING` keeps the newest emitted record in view; scrolling alone does not pause it.

[![TriSL-Cancer root transcript with classified tool results, final output, and protected-reasoning marker](docs/images/tutorial-agent-output.png)](docs/images/tutorial-agent-output.png)

### 3. Investigate durable knowledge from the same run

Choose `KN` in the left rail. Knowledge is not a separate project: it is the structured Prime harness state linked to the active or restored run. In this TriSL-Cancer capture, the registry contains one memory, five skills, five prompt notes, and two refinements. Filter those durable classes, search by title, source, trigger, or tag, select an item to inspect its provenance, or choose `EXPORT TO EXCEL` for the complete metadata-rich workbook.

[![TriSL-Cancer knowledge view showing connected durable categories, searchable registry, timeline, and inspector](docs/images/tutorial-knowledge.png)](docs/images/tutorial-knowledge.png)

### 4. Save, export, load, and resume the whole project

Choose `SAVE / LOAD` from either `OV` or `KN`, name the checkpoint, and select `SAVE CURRENT`. One atomic project contains the run projection, topology, execution history, activity, transcript, selection, filters, replay cursor, and durable knowledge. The pictured `TriSL-Cancer · completed` record restores 15 agents, 13 knowledge records, and 16 replayable spans across both tabs. `EXPORT` creates a portable `.rlmobservatory.json` backup; `IMPORT PROJECT` restores that backup in another compatible browser profile.

[![Project Vault containing the complete TriSL-Cancer run, knowledge state, and replay history](docs/images/tutorial-project-vault.png)](docs/images/tutorial-project-vault.png)

Saved projects remain in browser IndexedDB unless explicitly exported. Both saved projects and exported files can contain prompts and credential-filtered tool payloads, so treat them as sensitive data.

## Repository boundary

```text
rlm-agent-observatory/       this repository
├─ app/                      dashboard, telemetry projection, and project vault
├─ scripts/                  observer bridge, launcher, installer, checks
├─ docs/                     tutorials, architecture, operations
├─ tests/                    production/render integrity checks
├─ upstream/prime-agent/     ignored dependency checkout; never tracked
└─ prime-agent.lock.json     reviewed upstream URL, version, and commit
```

The boundary is enforced by `.gitignore`, `npm run check:boundary`, and CI. The installer refuses a different origin, refuses a non-pinned version, and will not switch revisions over local changes.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run setup:prime` | Clone/verify the pinned Prime Agent dependency and install its workspace packages. |
| `npm run doctor` | Check Node, Git, repository boundary, pinned revision, and runtime. |
| `npm run dev` | Start the local dashboard at `http://localhost:3000`. |
| `npm run start` | Start the built production dashboard on loopback. |
| `npm run telemetry:bridge` | Attach a token-protected read-only SSE bridge to the Prime daemon. |
| `npm run telemetry:run -- <prompt> <name>` | Launch a Luna/max Prime root from a prompt file. |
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

Saved projects live in browser IndexedDB and are never uploaded to the application server. Use `EXPORT` to create a portable `.rlmobservatory.json` backup and `IMPORT PROJECT` to restore it in another compatible browser profile. Treat both the browser profile and exported project files as sensitive.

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

RLM Agent Observatory is released under the [MIT License](LICENSE). Prime Agent is a separate upstream project distributed under its own MIT license; its required notice is preserved in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This project is independent and is not affiliated with, sponsored by, or endorsed by Prime Intellect, Inc. “Prime Agent” and “Prime Intellect” are used only to identify compatibility and observed telemetry sources.
