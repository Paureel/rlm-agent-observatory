export type AgentRunStatus = "working" | "testing" | "waiting" | "blocked" | "complete" | "idle";

export type AgentRecord = {
  id: string;
  parentId: string | null;
  depth: number;
  name: string;
  role: string;
  status: AgentRunStatus;
  activity: string;
  model: string;
  started: string;
  tokens: number;
  context: number;
  cost: number;
  latency: number;
  progress: number;
  branch: string;
};

export type ActivityKind = "code" | "read" | "test" | "message" | "wait" | "error" | "complete";

export type ActivityItem = {
  id: string;
  timelineEventId: string;
  agentId: string;
  kind: ActivityKind;
  title: string;
  detail: string;
  duration: string;
};

export const agents: AgentRecord[] = [
  { id: "prime", parentId: null, depth: 0, name: "Prime orchestrator", role: "Run coordinator", status: "working", activity: "Reconciling worker results", model: "gpt-5.6-luna · max", started: "13m 07s ago", tokens: 84218, context: 64, cost: 1.48, latency: 1180, progress: 71, branch: "main" },
  { id: "runtime", parentId: "prime", depth: 1, name: "Runtime protocol", role: "Daemon integration", status: "working", activity: "Tracing session event flow", model: "gpt-5.6-luna · max", started: "12m 41s ago", tokens: 41380, context: 53, cost: .82, latency: 940, progress: 76, branch: "feat/runtime-events" },
  { id: "models", parentId: "prime", depth: 1, name: "Model gateway", role: "Inference plumbing", status: "waiting", activity: "Waiting on provider contract", model: "gpt-5.6-luna · max", started: "12m 36s ago", tokens: 31202, context: 42, cost: .61, latency: 1320, progress: 58, branch: "feat/model-gateway" },
  { id: "tools", parentId: "prime", depth: 1, name: "Tool harness", role: "Tool execution", status: "testing", activity: "Running tool registry checks", model: "gpt-5.6-luna · max", started: "12m 28s ago", tokens: 38104, context: 49, cost: .73, latency: 1040, progress: 81, branch: "feat/tool-harness" },
  { id: "memory", parentId: "prime", depth: 1, name: "Session memory", role: "Context lifecycle", status: "working", activity: "Compressing session transcript", model: "gpt-5.6-luna · max", started: "12m 12s ago", tokens: 29754, context: 71, cost: .58, latency: 860, progress: 66, branch: "feat/session-memory" },
  { id: "tui", parentId: "prime", depth: 1, name: "TUI surface", role: "Operator experience", status: "complete", activity: "Interaction pass complete", model: "gpt-5.6-luna · max", started: "11m 58s ago", tokens: 22601, context: 37, cost: .39, latency: 730, progress: 100, branch: "feat/tui-surface" },
  { id: "eval", parentId: "prime", depth: 1, name: "Evaluation loop", role: "Quality control", status: "blocked", activity: "Regression delta above target", model: "gpt-5.6-luna · max", started: "11m 43s ago", tokens: 35802, context: 61, cost: .77, latency: 1520, progress: 48, branch: "feat/eval-loop" },
  { id: "daemon", parentId: "runtime", depth: 2, name: "Daemon transport", role: "Transport observer", status: "working", activity: "Mapping attach lifecycle", model: "gpt-5.6-luna · max", started: "10m 52s ago", tokens: 19884, context: 46, cost: .38, latency: 840, progress: 72, branch: "feat/daemon" },
  { id: "process", parentId: "runtime", depth: 2, name: "Process monitor", role: "Lifecycle telemetry", status: "waiting", activity: "Idle until daemon handshake", model: "gpt-5.6-luna · max", started: "10m 40s ago", tokens: 12482, context: 22, cost: .19, latency: 670, progress: 54, branch: "feat/process" },
  { id: "inference", parentId: "models", depth: 2, name: "Inference stream", role: "Streaming adapter", status: "working", activity: "Normalizing token deltas", model: "gpt-5.6-luna · max", started: "10m 24s ago", tokens: 24602, context: 58, cost: .49, latency: 1260, progress: 63, branch: "feat/inference" },
  { id: "editor", parentId: "tools", depth: 2, name: "Editor tools", role: "Patch observer", status: "complete", activity: "Patch correlation complete", model: "gpt-5.6-luna · max", started: "10m 11s ago", tokens: 17640, context: 31, cost: .27, latency: 720, progress: 100, branch: "feat/editor-tools" },
  { id: "tests", parentId: "tools", depth: 2, name: "Test runner", role: "Verification observer", status: "testing", activity: "Testing failure attribution", model: "gpt-5.6-luna · max", started: "09m 57s ago", tokens: 21400, context: 43, cost: .34, latency: 880, progress: 84, branch: "feat/test-runner" },
  { id: "protocol", parentId: "daemon", depth: 3, name: "Protocol schema", role: "Wire contract", status: "working", activity: "Reading protocol capabilities", model: "gpt-5.6-luna · max", started: "08m 48s ago", tokens: 14603, context: 38, cost: .22, latency: 790, progress: 69, branch: "feat/protocol" },
  { id: "registry", parentId: "daemon", depth: 3, name: "Agent registry", role: "Lineage index", status: "working", activity: "Resolving deep ancestry", model: "gpt-5.6-luna · max", started: "08m 37s ago", tokens: 18320, context: 44, cost: .31, latency: 910, progress: 73, branch: "feat/registry" },
  { id: "token-meter", parentId: "inference", depth: 3, name: "Token meter", role: "Usage telemetry", status: "complete", activity: "Usage rollups verified", model: "gpt-5.6-luna · max", started: "08m 21s ago", tokens: 12004, context: 28, cost: .18, latency: 650, progress: 100, branch: "feat/token-meter" },
  { id: "retry", parentId: "inference", depth: 3, name: "Retry observer", role: "Failure recovery", status: "waiting", activity: "No retry in flight", model: "gpt-5.6-luna · max", started: "08m 14s ago", tokens: 9081, context: 19, cost: .12, latency: 580, progress: 87, branch: "feat/retry" },
  { id: "parser", parentId: "protocol", depth: 4, name: "Event parser", role: "Stream decoder", status: "testing", activity: "Fuzzing partial event frames", model: "gpt-5.6-luna · max", started: "06m 52s ago", tokens: 11304, context: 35, cost: .18, latency: 810, progress: 78, branch: "feat/event-parser" },
  { id: "lineage", parentId: "registry", depth: 4, name: "Lineage resolver", role: "Relationship graph", status: "working", activity: "Linking orphaned descendants", model: "gpt-5.6-luna · max", started: "06m 41s ago", tokens: 13774, context: 39, cost: .23, latency: 880, progress: 74, branch: "feat/lineage" },
  { id: "compat", parentId: "parser", depth: 5, name: "Compatibility gate", role: "Protocol safety", status: "blocked", activity: "Schema revision mismatch", model: "gpt-5.6-luna · max", started: "04m 28s ago", tokens: 7904, context: 26, cost: .11, latency: 1120, progress: 42, branch: "feat/compat-gate" },
  { id: "orphan-scan", parentId: "lineage", depth: 5, name: "Orphan scanner", role: "Graph integrity", status: "working", activity: "Scanning detached workers", model: "gpt-5.6-luna · max", started: "04m 12s ago", tokens: 8250, context: 23, cost: .13, latency: 760, progress: 68, branch: "feat/orphan-scan" },
];

export const activitySeed: ActivityItem[] = [
  { id: "a1", timelineEventId: "parser-verify", agentId: "parser", kind: "test", title: "Protocol parser suite", detail: "38 checks passed / 2.4s", duration: "now" },
  { id: "a2", timelineEventId: "runtime-read", agentId: "runtime", kind: "read", title: "Read daemon protocol", detail: "packages/coding-agent/src/daemon/protocol.ts", duration: "1.2s" },
  { id: "a3", timelineEventId: "lineage-work", agentId: "lineage", kind: "code", title: "Indexed ancestry edges", detail: "+41 -8 / lineage-resolver.ts", duration: "2.8s" },
  { id: "a4", timelineEventId: "compat-current", agentId: "compat", kind: "error", title: "Revision mismatch", detail: "client r17 / daemon r16", duration: "5.7s" },
  { id: "a5", timelineEventId: "tests-verify", agentId: "tests", kind: "test", title: "Started focused tests", detail: "subagent-registry.test.ts", duration: "6.3s" },
  { id: "a6", timelineEventId: "prime-work", agentId: "prime", kind: "message", title: "Delegated verification", detail: "Test runner <- protocol parser", duration: "2.4s" },
  { id: "a7", timelineEventId: "editor-current", agentId: "editor", kind: "complete", title: "Patch applied", detail: "3 files / 188 insertions", duration: "4.4s" },
];

export const goals = [
  { label: "Map daemon event surface", state: "complete", owner: "runtime" },
  { label: "Preserve five-level ancestry", state: "active", owner: "registry" },
  { label: "Attribute test failures", state: "active", owner: "tests" },
  { label: "Validate protocol compatibility", state: "blocked", owner: "compat" },
];

export function childrenOf(agentId: string) {
  return agents.filter((agent) => agent.parentId === agentId);
}

export function agentById(agentId: string) {
  return agents.find((agent) => agent.id === agentId) ?? agents[0];
}
