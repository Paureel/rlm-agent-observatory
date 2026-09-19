# Agent Blueprint Designer

Agent Blueprint Designer is a standalone, loopback-only application for designing an agent and subagent tree before a Recursopus run starts. It does not import or render the observatory dashboard.

The app asks the locally installed Codex CLI to turn a problem statement into a compact `rlm-topology-intent@1` family contract. A deterministic local expander converts that intent and the global budgets into an editable `rlm-agent-blueprint@1` contract. The visual editor then lets an operator inspect and change every role, parent, allocation range, spawn/stop rule, model, effort, tool allowance, output requirement, and dependency before exporting the result.

Explicit cardinality is preserved visually: “one per,” “every,” numbered quantities, and named lists produce one fixed `1×` node for each requested item. Fixed multiplicity is reserved for explicitly interchangeable pools. If those requested nodes exceed the current maximum-agent envelope, the designer raises that capacity and reports the adjustment instead of silently pooling or dropping roles.

Token caps are optional. Clear **TOTAL TOKEN BUDGET** or a role's **MAX TOKENS** field to select **Unlimited**. The planner and JSON export preserve this as `null`, independently for the global and per-role caps. Consumers must treat `null` as an absent design cap, not zero; runtime support must be checked before launch. Existing numeric budgets retain their meaning.

The planner core contains no mission-specific catalogs or decomposition code. Codex supplies the semantic items and family templates as data; the expander only understands generic structural operations: singleton, explicit items, numeric range, one per parent, item/range per parent, and linear chain. The same path therefore handles a helper per chromosome, validator per file, reviewer per country, hundreds of sibling partitions, or a thousand-stage chain.

This split also keeps output small. Codex describes one repeated family plus its item list or range instead of writing a full agent object for every repeated node. Local expansion is immediate and enforces the requested cardinality consistently.

## Launch independently

Prerequisites are Node.js 22.13 or newer and an authenticated Codex account. The designer installs the official Codex CLI package locally so it can be launched reliably from the planner sidecar, including on Windows systems where the Microsoft Store app executable cannot be spawned by Node.

```bash
cd designer
npm install
npm run dev
```

Open `http://127.0.0.1:4317`. The browser UI and its Codex planner sidecar start together. Both bind to loopback only.

The bundled CLI uses the normal Codex authentication store. If you need a different executable, set `CODEX_BIN` to its path before launch.

For a production build:

```bash
npm run build
npm start
```

## Large topology navigation

The topology is a virtual canvas rather than one DOM element per agent. Iterative layout is stack-safe beyond 1,000 levels, drawing is restricted to the current viewport, and semantic zoom switches from detailed cards to compact structure and then density bands. `FIND` jumps directly to a node by name or ID, while `FOCUS` returns to the selected contract. A stress test covers a 1,001-level tree terminating in 300 sibling branches.

Drag a node to move it independently; parent and dependency edges remain attached. Drag empty canvas space to pan. Manual positions persist locally, `FIT` frames both automatic and moved nodes, and `RESET` restores the automatic tree layout.

## Blueprint handoff

`EXPORT BLUEPRINT` downloads a `.rlm-blueprint.json` file that conforms to [`blueprint.schema.json`](blueprint.schema.json). This file is the deliberate integration boundary: a later observatory or Prime Agent launcher can validate the contract, resolve inherited model aliases, allocate fixed roles, and evaluate bounded dynamic spawn policies without coupling to this UI.

The designer autosaves ordinary drafts in browser local storage. Drafts larger than browser storage explicitly switch to export-to-save mode. Problem statements are sent only to the local Codex CLI process invoked by the loopback sidecar; the designer has no hosted application service or API-key field.

## Verification

```bash
npm run verify
```

The check covers domain-agnostic topology expansion, per-parent cardinality, hundreds-wide ranges, thousand-level chains and canvas layout, blueprint validation, TypeScript compilation, and the production bundle.
