# Prime Agent live runtime map

Audit target: Prime Agent commit `a18809e00ea30638584d87b3afea7285a9d7296c` (2026-08-09 workspace checkout).

This document describes what a read-only live dashboard can observe today, what it can safely derive, and what a five-level demo would have to simulate. Names in backticks are concrete source types, functions, or protocol values from the audited checkout.

## Executive conclusion

Prime Agent already exposes enough local runtime state for a useful dashboard: sessions, live agent/subagent ancestry, messages, tool lifecycle, resource usage, goals, queued actions, and sequenced session events. The supported attachment point is the **public daemon protocol at the supervisor socket**, not session files, worker sockets, or log files.

A browser cannot connect to that Unix-domain socket/Windows named pipe directly. The safe design is a small same-user, loopback-only server-side adapter that uses `DaemonClient`/`DaemonAgentConnection`, normalizes the daemon DTOs, and multiplexes a redacted WebSocket or SSE feed to browser tabs.

```mermaid
flowchart LR
    B["Browser dashboard"] -->|"authenticated WS/SSE; normalized, redacted"| A["Loopback dashboard adapter"]
    A -->|"public LF-delimited JSONL"| S["DaemonSupervisor"]
    S -->|"private length-prefixed worker frames"| W1["ResidentWorker: root session A"]
    S -->|"private length-prefixed worker frames"| W2["ResidentWorker: root session B"]
    W1 --> R["AgentDaemon / AgentSessionRuntime tree"]
    R --> C1["child agent"]
    C1 --> C2["nested child agent"]
```

The important trust boundary is at the adapter. The public daemon API carries prompts, reasoning, tool arguments/results, working-directory paths, and session paths. None of those should be forwarded wholesale to a browser.

## 1. Runtime topology and transports

### Public process boundary

`runDaemonSupervisorMode()` creates the global `DaemonSupervisor`. The supervisor owns the public socket and one `ResidentWorker` per root session. Each worker runs an `AgentDaemon`, which owns the live root `AgentSessionRuntime` and its descendants. Attaching or detaching a client does not dispose the agent loop.

Sources:

- [`daemon-supervisor.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-supervisor.ts): `DaemonSupervisor`, `ResidentWorker`, public connection routing, attach caching, worker event forwarding.
- [`daemon-mode.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-mode.ts): `runDaemonMode`, `AgentDaemon`, live runtime registry, snapshot creation, sequencing, backpressure, and persisted subagent catalog.
- [`agent-session-runtime.ts`](../upstream/prime-agent/packages/coding-agent/src/core/agent-session-runtime.ts): exported `AgentSessionRuntimeMetadata` and runtime lifecycle.

### Client-to-supervisor wire format

The public transport is strict, LF-delimited JSONL. `serializeJsonLine()` appends `\n`; `attachJsonlLineReader()` splits only on LF and parses each complete line. JSON strings may contain U+2028/U+2029. The endpoint comes from `defaultDaemonSocketPath()`: a Unix-domain socket on Unix and a `\\.\pipe\...` named pipe on Windows. The Unix socket directory and socket are constrained to the current user (`0700` directory and `0600` socket).

There is no HTTP, TCP, WebSocket, browser authentication, CORS, or origin policy in this layer.

Sources:

- [`jsonl.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/rpc/jsonl.ts): exported `serializeJsonLine`, `attachJsonlLineReader`.
- [`daemon-socket.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-socket.ts): exported `defaultDaemonSocketPath`, named-pipe/Unix-socket handling.
- [`daemon-client.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.ts): exported `DaemonClient`, hello negotiation, request correlation, acknowledgements, and reconnect behavior.

### Supervisor-to-worker wire format is private

The supervisor does not forward public JSONL directly to workers. Worker frames use an 8-byte length prefix plus a JSON header and optional binary payload. Assistant-message deltas are compacted on this private hop and reconstructed by the supervisor before public delivery.

Sources:

- [`private-framing.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/session-worker/private-framing.ts): private framing codec.
- [`daemon-worker-protocol.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-worker-protocol.ts): `DaemonWorkerFrameHeader` and worker-only DTOs.
- [`compact-session-stream.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/compact-session-stream.ts): assistant delta compaction/reconstruction.

**Dashboard rule:** connect only to the supervisor's public socket. Treat worker framing, worker socket paths, and compact delta shapes as implementation details.

## 2. Public daemon protocol

The audited wire identity is:

| Field | Value |
|---|---|
| `DAEMON_PROTOCOL_NAME` | `prime-agent.daemon` |
| `DAEMON_PROTOCOL_VERSION` | `7` |
| schema revision | `14` |
| schema ID | `protocol-7-schema-14-816309b1cd50` |

These constants, the command union, outbound union, compatibility tables, and DTOs are in [`daemon-protocol.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-protocol.ts). A client must negotiate from `daemon_hello`; it must not hard-code acceptance based only on protocol version.

`daemon_hello` reports the protocol/schema, app/runtime/supervisor identity, assigned client ID, socket path, and server capabilities. Client commands should use `DaemonCommandEnvelope`:

```ts
{
  type: "command";
  id: string;
  protocol: { name: "prime-agent.daemon"; version: number };
  clientId?: string;
  command: DaemonCommand;
}
```

Raw legacy commands are still accepted, but envelopes are the safer route. The supervisor journals mutating envelope commands and `DaemonClient` acknowledges their results; this prevents unsafe replay after reconnect and allows `command_result_uncertain` when a definitive result is impossible. A dashboard should avoid the entire issue by maintaining a read-only command allowlist.

Useful advertised client capabilities are:

- `attach_snapshot`
- `event_sequence`
- `slim_attach`
- `chunked_snapshot`

Do **not** advertise `extension_ui` for a passive dashboard: an extension-capable client participates in ownership of interactive UI requests. Do not advertise `client_owned_sessions` or send client environment/launch environment data unless the dashboard actually owns a session.

The server additionally advertises features including heartbeat and model catalogs, side-question transcript support, transient bash, input admission, and prompt-cancellation support. Capability names are compatibility gates, not evidence that every field is populated for every session.

### Attach, snapshot, sequence, and resync

An attach result is `DaemonAttachResult`, containing `DaemonSessionSnapshot`, replay information, cursor, and negotiated capabilities. The snapshot contains:

- `summary: SessionSummary`
- `state: AgentConnectionState`
- the full current-branch `messages`
- parent metadata and recursively assembled child snapshots
- the current event cursor
- optional context/tree fields (the current `createSessionSnapshot()` intentionally omits heavyweight duplicate context/tree data; fetch them explicitly when needed)

Large snapshots can arrive as `session_snapshot_begin`, one or more `session_snapshot_chunk` messages, then `session_snapshot_end` or `session_snapshot_failed`.

Sequenced outbound types include `session_event`, `session_status`, `session_replaced`, `session_resynced`, `session_closed`, `extension_ui_request`, and `extension_error`. `DaemonEventMeta`, created by `createDaemonEventMeta()`, supplies:

```ts
{
  id: string;
  protocol: { name: string; version: number };
  activeSessionId: string;
  sequence: number;
  cursor: { generation: string; sequence: number };
  emittedAt: string;
  replayed?: boolean;
}
```

The cursor is a projection consistency mechanism, not a durable event log. Current replay is complete only when no prior cursor is supplied or the supplied cursor exactly matches the live sequence. A changed generation, a cursor ahead, or a cursor behind yields unavailable replay and a fresh snapshot/catch-up. Slow clients are also brought current with a resync snapshot instead of an unbounded backlog.

`DaemonAgentConnection` in [`daemon-agent-connection.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.ts) already implements attach, snapshot chunks, reconnect, active-session replacement, and stale/duplicate cursor filtering. Its protocol is explicitly local and is not a promised hosted/public API. The adapter should still detect a numeric gap or generation change and atomically reattach, because `DaemonAgentConnection` itself filters stale cursors but does not proactively raise every numeric gap as an error.

### Live daemon events are not persisted session entries

Keep two schemas and two responsibilities separate in the data-source layer:

| Concern | Live daemon surface | Persisted JSONL surface | Adapter rule |
|---|---|---|---|
| current projection | attach `DaemonSessionSnapshot` | reconstructable only by Prime's session reader | Bootstrap from attach, not by opening files. |
| message streaming | `message_start/update/end` inside `session_event` | final `SessionMessageEntry` (`type: "message"`) | Upsert partials by message ID; a final message/snapshot supersedes them. |
| tools | `tool_execution_start/update/end` | tool call embedded in assistant content and later `toolResult` message | Use events for live phase; use messages/snapshot for recovery. |
| bash | `bash_start/output/end` | completed output may be represented by a persisted coding custom message | Treat output chunks as ephemeral; rebuild from snapshot after reconnect. |
| settings/model | state plus thinking/service-tier/info events | `thinking_level_change`, `service_tier_change`, `model_change`, `session_info` | Refresh normalized state; do not append every setting event to the chat timeline. |
| compaction | `compaction_start/end` | `CompactionEntry` with summary and kept-entry boundary | Show live progress from events; use persisted/snapshot branch semantics after completion. |
| child activity | `rlm_child_update` and child snapshot | separate `rlm-subagents.jsonl` registry; child session has its own session JSONL | Never infer a live child solely from a file tail. |
| usage attribution | assistant events/messages and stats/context-tree commands | `child_usage_attributed` plus assistant usage | Fetch Prime's aggregate views; do not independently fold file entries into live totals. |
| recap/task verdict | `recap_update` and `session_status` | `agent_status` entry | The latest snapshot/status wins; verdict can be absent. |
| goals/actions/retry | live goal/action/retry events and state | not a uniform durable event journal | Consider them projection state, not guaranteed history. |

The daemon cursor orders **daemon outbound projection changes** only. A `SessionEntry.timestamp` orders a durable append inside one session file, and `SessionEntry.parentId` describes transcript branching. Neither can substitute for the daemon cursor, and the file entry ID is not a daemon event ID.

Recommended reducer flow:

1. `DaemonClient.connect()` and validate `daemon_hello` protocol, schema, and capabilities.
2. List roots, then create one observer `DaemonAgentConnection` attachment per selected root.
3. Assemble/validate the attach result (including chunks) and normalize it into a complete in-memory projection.
4. Publish that projection atomically with its cursor.
5. Apply only `session_*` messages for the attached active session whose cursor is strictly next; use message/tool/task upserts, not timeline append semantics.
6. Replace the whole projection on `session_replaced`/`session_resynced`, generation change, detected gap, or unavailable replay.
7. Query `get_session_stats`/`get_context_tree` on a bounded cadence or meaningful terminal events; these are snapshots, not event-log records.

Although daemon response DTOs are typed at compile time, the generic `DaemonResponse.data` field is `unknown` on the wire. The adapter remains responsible for runtime validation before normalization.

## 3. Observable entities and their exact shapes

### Sessions

`SessionSummary` in [`daemon-session-list.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.ts) is the best roster DTO. It includes:

- durable and live identities: `sessionId`, `activeSessionId`, `sessionFile`, `sessionName`
- lifecycle/activity: `draft | live | archived`, `working | idle`, `isSessionActive`
- runtime placement: `top-level | subagent`, `rlmDepth`, parent IDs/path, child ID/node ID
- work flags: streaming, compacting, bash, running tools, running children
- action counts/snapshot, message count, attached-client count
- model, thinking level, fallback/diagnostic data
- heartbeat/cron, timestamps, recap, and optional task verdict
- supervisor worker state and PID

`classifySessionRosterStatus()` reduces a summary to running/idle/inactive. `activeActivityForSession()` marks a session working when it or a child is active; a root may remain working until its current recap verdict exists.

`AgentConnectionState` in [`types.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.ts), normally built by `createAgentConnectionState()` in [`snapshot.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/snapshot.ts), adds queue modes, retries, context usage, current goal, active tool names, scoped model choices, and current session-action state.

The on-disk session file is append-only JSONL managed by `SessionManager`. A version-3 `SessionHeader` is followed by a `SessionEntry` union for messages, thinking/model/service-tier changes, compaction/branch summaries, child-usage attribution, labels, state/status, and git metadata. Its `parentId` is transcript-branch ancestry, not agent/subagent ancestry. This distinction matters: `AgentConnectionSessionTreeNode` represents conversation branching, while RLM parent fields represent agent lineage.

Source: [`session-manager.ts`](../upstream/prime-agent/packages/coding-agent/src/core/session-manager.ts), especially exported `SessionEntry`.

### Messages and tool calls

The base `AgentMessage` union in [`packages/agent/src/types.ts`](../upstream/prime-agent/packages/agent/src/types.ts) combines AI messages with coding-agent custom messages. The underlying AI shapes are in [`packages/ai/src/types.ts`](../upstream/prime-agent/packages/ai/src/types.ts):

- user: text or text/image content plus millisecond timestamp
- assistant: text/thinking/tool-call content, API/provider/model/response IDs, diagnostics, `Usage`, stop reason/error, timestamp
- tool result: call ID/name, content, optional details, error flag, timestamp
- coding custom messages: bash execution, branch/compaction summaries, and typed custom records

`ToolCall` contains `id`, `name`, `arguments`, and optional thought signature. The base exported `AgentEvent` includes `agent_start/end`, `turn_start/end`, `message_start/update/end`, and `tool_execution_start/update/end`. Tool lifecycle events expose call ID, name, arguments, partial result, final result, and error status.

`AgentSessionEvent` in [`agent-session.ts`](../upstream/prime-agent/packages/coding-agent/src/core/agent-session.ts) extends that stream with session actions, compaction, model-preference/info changes, retry/auth events, recap/goal updates, bash lifecycle, refine lifecycle, IPython messages, and `rlm_child_update`.

`bindActiveSessionState()` broadcasts these as `session_event`. On the public wire, `slimSessionEventForWire()` removes a duplicate nested assistant partial from `message_update`; the supervisor reconstructs any private-worker compaction first. Consumers must implement message upsert semantics rather than append every update as a new message.

### Agent and subagent registry

The live child DTO is `AgentConnectionRlmChildAgentSnapshot` in the agent-connection [`types.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.ts):

- `id` and optional `parentId`
- active/durable session identity
- model selector and label
- status: `queued | running | done | error | cancelled`
- duration, answer preview, reply/tool/token counts, recap, error
- session directory
- activity: `waiting | writing | executing`, with optional tool name

`buildRlmChildSnapshots()` recursively walks live runtimes by `AgentSessionRuntimeMetadata.parentActiveSessionId`, then adds saved-only descendants. A live child is initially queued, becomes running, and receives activity transitions from its own event stream:

| Child event | Exact child activity |
|---|---|
| `agent_start` | `waiting` |
| assistant message start/update | `writing` |
| `tool_execution_start` | `executing` plus tool name |
| final tool end with no other running tool | `waiting` |
| agent/terminal end | no active activity |

The persisted per-parent catalog is `rlm-subagents.jsonl`. Its internal `PersistedRlmSubagentRegistryEntry` records child/session/parent IDs and files, depth limits, prompt, spawn code, model, status, and timestamps. It is append-only and recursively enumerated for passive descendants, but it is not an exported public wire contract.

The interactive roster uses the same parent aliases. `buildAgentsViewRows()` recursively flattens any depth and `propagateHeartbeatStateToAncestors()` marks ancestors running when a descendant has an active heartbeat. Source: [`agents-view-state.ts`](../upstream/prime-agent/packages/coding-agent/src/modes/agents-view/agents-view-state.ts).

#### Stable identity and ancestry rules

Use these links in order:

1. `parentActiveSessionId` for a currently live parent.
2. `parentSessionId` for durable identity.
3. canonical `parentSessionPath` as the saved-session fallback.
4. Child-snapshot `parentId` for the local RLM node tree.

Treat `activeSessionId` as process-lifetime identity, `sessionId` as durable session identity, and `rlmChildId` as a node ID scoped to its parent. Never collapse them into one unqualified `id`.

Prime supports recursive non-negative depth, but the default maximum RLM depth is `1`. Spawning is rejected when current depth is at least the configured maximum. Therefore:

- five displayed agents including the root are depths `0..4` and require max depth at least `4`;
- five descendant generations beneath a root are depths `1..5` and require max depth at least `5`.

There is no special “five-layer” protocol feature. It is ordinary recursive ancestry with a higher configured depth. A visual demo should use normalized fixtures to show five layers unless the operator has deliberately enabled and run that many real descendants.

Agent-to-agent messages are structured custom messages (`customType: "agent_message"`) with direction and receipt metadata. `buildAgentFamilyRoster()`, `agentFamilyRelationship()`, and `assertAgentFamilyReach()` in [`agent-messages.ts`](../upstream/prime-agent/packages/coding-agent/src/core/agent-messages.ts) enforce a nuclear-family policy: parent, child, or sibling. Arbitrary ancestor/descendant messaging is not available merely because the roster can render the full tree.

## 4. “Task” and work state: do not invent a single Prime task entity

Prime has several task-like concepts, with different lifetimes:

| Prime concept | Source | Meaning |
|---|---|---|
| `SessionActionSnapshot` | [`session-action-store.ts`](../upstream/prime-agent/packages/coding-agent/src/core/session-action-store.ts) | queued steering/follow-ups and an active turn/session-command phase |
| RLM child prompt/status | child snapshot + registry | delegated subagent task and its execution state |
| `GoalState` | [`goals.ts`](../upstream/prime-agent/packages/coding-agent/src/core/goals.ts) | explicit objective, budget, elapsed/tokens, continuation count, terminal reason/error |
| `taskState` | daemon session summary | post-turn summarizer verdict: `needs_input` or `completed` |

The dashboard should normalize these as a discriminated `DashboardTask.kind`, retaining their provenance. It should not merge them into one authoritative task record.

`taskState` is especially conditional. `DaemonSessionSummarizer` uses a separate inference model when credentials are available; without a usable summary, idle fallback is `needs_input` with an empty recap. A missing verdict is not equivalent to “in progress,” and `needs_input` is a model-produced classification rather than a scheduler lock.

## 5. Usage and model accounting

`Usage` in [`packages/ai/src/types.ts`](../upstream/prime-agent/packages/ai/src/types.ts) is authoritative per assistant response: input/output/cache-read/cache-write/total tokens plus cost breakdown. `SessionStats` in [`session-stats.ts`](../upstream/prime-agent/packages/coding-agent/src/core/session-stats.ts) aggregates messages, token buckets, cost, and context information for a current session/branch.

Child usage is attributed into the relevant parent assistant response by `attributeChildUsage()` in `agent-session.ts` and persisted as `child_usage_attributed`. The parent response keeps the parent's context-window `totalTokens`, while aggregate cost/token buckets include child work. Consequently, summing a parent's inclusive total and each child's totals double-counts descendants.

`ContextTreeNode` in [`context-tree.ts`](../upstream/prime-agent/packages/coding-agent/src/core/context-tree.ts) explicitly separates:

- `ownUsage`: descendants subtracted; safe to sum across agents
- `totalUsage`: inclusive subtree/session usage
- `contextUsage`: current context-window estimate

Use `get_context_tree` for tree-level attribution, `get_session_stats` for a session total, and assistant message usage for a time series. Label every dashboard metric as **own** or **inclusive**. Also note that `SessionStats.tokens.total` sums its token buckets and is not necessarily identical to an individual response's `Usage.totalTokens`.

The current model is a full `Model` object in session state/summary; child snapshots contain a selector string such as `provider/id`. Preserve both normalized provider/model ID and raw selector. Context usage can be unknown immediately after compaction until a valid assistant response supplies a new estimate.

## 6. Coding, testing, and waiting state derivation

Prime exposes execution facts, not semantic “coding” and “testing” states.

### Exact signals

- session flags: streaming, compacting, bash running, tools running, retry attempt, queued/active actions
- current active tool names in `AgentConnectionState`
- child status and `waiting | writing | executing` activity
- tool start/update/end and bash lifecycle events
- final IPython details, including status, stdout/stderr, result, attachments, and file diffs

At present the built-in active execution tool is `ipython` with `{ code: string }`; `%%bash` selects shell execution. See [`ipython.ts`](../upstream/prime-agent/packages/coding-agent/src/core/tools/ipython.ts) and [`ipython-cell-code.ts`](../upstream/prime-agent/packages/coding-agent/src/core/tools/ipython-cell-code.ts).

### Derived semantic state

Use a deterministic precedence and retain evidence/confidence:

1. `failed` or `closed`
2. `compacting`
3. `retrying`
4. active tool: classify as `testing` only when command/code matches a maintained test-runner rule; classify as `coding` when a mutation/diff signal exists; otherwise `executing`
5. bash: the same test/coding classifier, otherwise `bash`
6. assistant streaming: `writing` (or the less semantic `thinking` if content is not yet distinguishable)
7. child exact activity: `waiting_between_tools`, `writing`, or `executing`
8. queued action/child: `queued`
9. idle plus `taskState === "needs_input"`: `waiting_for_input`
10. idle/completed

Testing patterns may include `npm test`, `vitest`, `jest`, `pytest`, `cargo test`, `go test`, and equivalent project-specific commands. Coding is high-confidence after a non-empty `details.diffs`; while a tool is still running it is only heuristic unless its name/arguments prove a mutating operation.

The child's exact `waiting` activity means “started or between tools,” not “blocked on the human.” Top-level human wait is better derived from idle plus `needs_input`. Represent these as distinct modes (`waiting_between_tools`, `waiting_for_input`, and, if useful, `waiting_on_model`) and never label all of them simply “waiting.”

The internal [`agent-observe.ts`](../upstream/prime-agent/packages/coding-agent/src/core/agent-observe.ts) uses a similar low-level distinction among tool/model/compaction/busy/user/idle, but there is no public daemon `get_agent_observe` command. A dashboard must derive its own projection from public state/events.

## 7. Messages versus logs

User-visible history comes from session messages and `session_event`, not diagnostic logs.

Prime writes structured diagnostic records (`LogEntry`: timestamp, level, component, message, and fields) to `<agentDir>/logs/agent.jsonl` through [`packages/ai/src/log.ts`](../upstream/prime-agent/packages/ai/src/log.ts) and [`core/logging.ts`](../upstream/prime-agent/packages/coding-agent/src/core/logging.ts). The daemon also writes a socket-keyed rotating `.log` file (approximately 5 MB plus `.old`). Paths are constructed in [`config.ts`](../upstream/prime-agent/packages/coding-agent/src/config.ts).

There is no public `get_logs` daemon command. Do not tail log files as the main live feed: rotation, partial writes, implementation-specific text, and secrets make that both brittle and unsafe. If diagnostics are later required, expose them through a separate privileged, opt-in adapter endpoint with level/component filtering and redaction.

## 8. What is available now, derived, or demo-only

| Dashboard feature | Classification | Notes |
|---|---|---|
| session roster/lifecycle and active worker | **native now** | `list_sessions`, `SessionSummary` |
| initial messages/state/children | **native now** | attach snapshot, possibly chunked |
| ordered live event cursor | **native now** | sequence/generation metadata; not durable replay |
| live parent/child tree at arbitrary configured depth | **native now** | recursive metadata and child snapshots |
| saved/offline descendants | **native now** | passive registry projection; fewer live details |
| parent/child/sibling message relationships | **native now** | custom agent-message records and family roster |
| tool calls, args, updates, results, errors | **native now** | session event stream and messages |
| goals, queued actions, RLM delegated work | **native now** | three distinct task-like domains |
| per-response/session/context-tree usage | **native now** | take care with inclusive child attribution |
| current model and model catalog | **native now** | state/summary plus catalog commands |
| “coding” / “testing” labels | **derived** | command/diff classifier with evidence and confidence |
| “waiting for user” | **derived** | idle plus recap verdict; child `waiting` means something else |
| exact current tool after a mid-tool attach | **partly derived** | state has active tool names, summary only has a boolean; reconcile snapshot/messages |
| historical replay from an old cursor | **not available** | resnapshot/resync is the supported recovery |
| browser-direct daemon connection | **not available/safe** | requires a local adapter |
| daemon log stream | **not available** | separate opt-in log reader would be new functionality |
| five live layers in default configuration | **not present by default** | requires explicit max-depth increase and actual agents |
| five-layer visual with busy coding/testing agents on demand | **simulate for demo** | recorded/fixture normalized events marked `source: "simulated"` |

## 9. Recommended normalized TypeScript contract

The dashboard contract should be smaller and more stable than the daemon contract, explicitly represent provenance, and keep snapshots first-class. One workable v1 is:

```ts
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type TruthSource = "daemon" | "derived" | "simulated";
type Confidence = "exact" | "high" | "heuristic";

interface DashboardCursor {
  generation: string;
  sequence: number;
}

interface Evidence {
  source: TruthSource;
  confidence: Confidence;
  signals: string[];
}

interface DashboardAgent {
  id: string;                    // adapter ID, preferably session:<sessionId>
  sessionId?: string;            // durable Prime identity
  activeSessionId?: string;      // ephemeral live identity
  rlmChildId?: string;           // parent-scoped child node ID
  parentAgentId?: string;
  depth: number;
  kind: "root" | "subagent";
  label: string;
  lifecycle: "draft" | "live" | "archived" | "unknown";
  childStatus?: "queued" | "running" | "done" | "error" | "cancelled";
  model?: { provider?: string; id: string; selector?: string };
}

type WorkMode =
  | "starting" | "idle" | "queued" | "thinking" | "writing"
  | "executing" | "coding" | "testing" | "bash"
  | "waiting_between_tools" | "waiting_for_input" | "waiting_on_model"
  | "compacting" | "retrying" | "completed" | "failed" | "closed";

interface DashboardStatus {
  agentId: string;
  mode: WorkMode;
  since: string;
  toolCallId?: string;
  toolName?: string;
  evidence: Evidence;
}

interface DashboardMessage {
  id: string;
  agentId: string;
  role: "user" | "assistant" | "tool" | "system" | "agent";
  at: string;
  phase: "partial" | "final";
  text?: string;                 // redacted/sanitized projection
  toolCallIds?: string[];
  fromAgentId?: string;
  toAgentId?: string;
  rawKind: string;
}

interface DashboardToolRun {
  id: string;                    // Prime toolCallId, namespaced by agent
  agentId: string;
  name: string;
  phase: "queued" | "running" | "succeeded" | "failed";
  startedAt?: string;
  endedAt?: string;
  argumentSummary?: string;      // never raw args by default
  outputSummary?: string;
  hasDiff?: boolean;
  semanticKind: "read" | "code" | "test" | "shell" | "other";
  evidence: Evidence;
}

type DashboardTask =
  | { id: string; agentId: string; kind: "session_action";
      state: "queued" | "preparing" | "committing" | "running" | "done";
      label: string }
  | { id: string; agentId: string; kind: "rlm_task";
      state: "queued" | "running" | "done" | "error" | "cancelled";
      label: string; childAgentId?: string }
  | { id: string; agentId: string; kind: "goal";
      state: "idle" | "active" | "paused" | "budget_limited" | "complete" | "error";
      label: string; tokenBudget?: number; tokensUsed?: number }
  | { id: string; agentId: string; kind: "turn_verdict";
      state: "needs_input" | "completed"; label: string };

interface DashboardUsage {
  agentId: string;
  scope: "response" | "session" | "subtree" | "context";
  accounting: "own" | "inclusive";
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens?: number;
  costUsd?: number;
  contextWindow?: number;
  contextPercent?: number;
}

interface DashboardSnapshot {
  rootAgentId: string;
  agents: DashboardAgent[];
  statuses: DashboardStatus[];
  messages: DashboardMessage[];
  tools: DashboardToolRun[];
  tasks: DashboardTask[];
  usage: DashboardUsage[];
}

type DashboardPayload =
  | { type: "snapshot.replace"; snapshot: DashboardSnapshot; reason: "attach" | "resync" }
  | { type: "agent.upsert"; agent: DashboardAgent }
  | { type: "status.upsert"; status: DashboardStatus }
  | { type: "message.upsert"; message: DashboardMessage }
  | { type: "tool.upsert"; tool: DashboardToolRun }
  | { type: "task.upsert"; task: DashboardTask }
  | { type: "usage.upsert"; usage: DashboardUsage }
  | { type: "session.closed"; agentId: string; reason?: string }
  | { type: "stream.reset"; reason: "cursor_gap" | "generation_changed" | "slow_consumer" };

interface DashboardEnvelope {
  schema: "prime-dashboard.v1";
  eventId: string;
  observedAt: string;
  rootSessionId: string;
  cursor?: DashboardCursor;       // absent for derived/simulated-only changes
  source: TruthSource;
  payload: DashboardPayload;
}
```

Contract rules:

- A Prime attach/resync becomes one atomic `snapshot.replace`; deltas are accepted only after it.
- Upserts use stable composite keys (`agentId + message/tool/task ID`) and are idempotent.
- Every semantic status has evidence; simulated rows/events can never masquerade as daemon data.
- Raw Prime DTOs remain server-side. Unknown fields are retained only in adapter diagnostics, not leaked through a generic browser `raw` property.
- Relationships are represented by `parentAgentId` and directed agent messages. Sibling edges are derived from the shared parent instead of duplicated.

## 10. Safe adapter strategy

1. **Run as the same OS user and bind loopback only.** Use a random per-launch bearer/cookie, CSRF protection for any HTTP endpoint, and an explicit origin allowlist. Never bind the bridge to the LAN by default.
2. **Reuse the public client behavior.** Prefer `DaemonClient` plus `DaemonAgentConnection`; otherwise mirror their hello/schema/capability, chunk, reconnect, and acknowledgement logic exactly. Never consume private worker frames.
3. **Use a hard read-only command allowlist.** Start with list/attach/get-state/get-messages/get-session-stats/get-context-tree/get-model-catalog/get-queue and equivalent inspection commands. Exclude prompt, steer, kill, delete, model changes, agent messages, bash, extension responses, and session ownership.
4. **Attach as an observer.** Advertise `attach_snapshot`, `event_sequence`, `slim_attach`, and `chunked_snapshot`. Omit `extension_ui` and `client_owned_sessions`. Do not send environment, launch-environment, or telemetry fields.
5. **Snapshot before events.** Buffer bounded deltas while assembling chunks, validate chunk count/size/time limits, publish a single replacement, then apply newer cursors. On a generation change, numeric gap, `session_resynced`, or unavailable replay, discard the partial projection and reattach.
6. **Multiplex centrally.** Keep one daemon connection/attachment per observed root where practical, then fan out to browser tabs. Per-tab daemon attachments inflate client counts and duplicate sensitive state.
7. **Bound browser queues.** When a browser falls behind, drop its queued deltas and send a fresh normalized snapshot. Never let UI backpressure grow daemon-side memory without limit.
8. **Redact before serialization.** Default-deny cwd/session paths, prompts, reasoning blocks, tool arguments/results, spawn code, images/attachments, environment data, credentials, and diagnostics. Emit summaries and opaque adapter IDs. Make any expanded-content view an explicit privileged mode.
9. **Keep accounting semantics.** Store own and inclusive usage separately. Never compute fleet total by summing inclusive parents and their children.
10. **Version and test the adapter contract independently.** Fixture-test attach, chunking, duplicate/stale cursor, gap, generation change, replacement, tool/message upsert, nested ancestry, and slow-consumer resync. Pin observed daemon schema IDs and fail closed on an unsupported schema.

For a deterministic showcase, feed the same normalization/reducer with recorded or hand-authored `prime-dashboard.v1` envelopes. Create a root plus depths 1–4, exercise writing/executing/coding/testing/waiting modes, and visibly label the feed as demo/simulated. Switching to live mode should replace the entire snapshot with daemon-derived data; it should never merge fixture agents into a real session tree.
