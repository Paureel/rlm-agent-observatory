import type { AgentBlueprint, AgentBlueprintNode, BlueprintConstraints, BlueprintValidation } from "../types";

export const DEFAULT_CONSTRAINTS: BlueprintConstraints = {
  maxDepth: 4,
  maxAgents: 64,
  maxConcurrency: 6,
  tokenBudget: 240_000,
  timeBudgetMinutes: 45,
  defaultModel: "inherit",
  defaultReasoningEffort: "high",
};

export const SAMPLE_BLUEPRINT: AgentBlueprint = {
  schema: "rlm-agent-blueprint@1",
  name: "Observability launch evidence map",
  problem: "Determine the strongest launch strategy for a recursive-agent observability product, using independent market, technical, and adoption evidence before making one recommendation.",
  strategy: "Run three independent evidence lanes, expand market segments only when they differ materially, then have the root reconcile contradictions and make the final decision.",
  constraints: DEFAULT_CONSTRAINTS,
  nodes: [
    {
      id: "orchestrator",
      parentId: null,
      name: "Mission control",
      role: "Root orchestrator and final synthesizer",
      objective: "Define the decision rubric, coordinate evidence lanes, resolve contradictions, and deliver the launch recommendation.",
      instructions: "Keep lanes independent until their evidence is recorded. Challenge unsupported claims and make the final trade-off explicit.",
      allocation: { mode: "fixed", minInstances: 1, maxInstances: 1, spawnWhen: "Always", stopWhen: "A recommendation, evidence ledger, and risk register are complete." },
      model: { name: "inherit", reasoningEffort: "high" },
      constraints: { maxChildren: 4, maxTokens: 42_000, timeoutMinutes: 45, allowedTools: ["web", "files"], requiredOutputs: ["Decision memo", "Evidence ledger", "Risk register"] },
      dependsOn: [],
    },
    {
      id: "market-cartographer",
      parentId: "orchestrator",
      name: "Market cartographer",
      role: "Demand and competitive evidence lead",
      objective: "Map urgent user groups, alternatives, willingness to switch, and the sharpest initial positioning.",
      instructions: "Separate observed demand from inferred demand. Cite every market-size or competitor claim.",
      allocation: { mode: "dynamic", minInstances: 1, maxInstances: 3, spawnWhen: "Spawn one scout per materially different buyer segment after the first market scan.", stopWhen: "Each viable segment has demand, alternative, and access evidence." },
      model: { name: "inherit", reasoningEffort: "medium" },
      constraints: { maxChildren: 0, maxTokens: 24_000, timeoutMinutes: 25, allowedTools: ["web"], requiredOutputs: ["Segment scorecard", "Competitor map"] },
      dependsOn: [],
    },
    {
      id: "runtime-architect",
      parentId: "orchestrator",
      name: "Runtime architect",
      role: "Technical feasibility and integration lead",
      objective: "Assess the shortest credible path from exported blueprint to a safe Prime Agent launch contract.",
      instructions: "Identify contract boundaries, validation rules, launcher risks, and the minimum integration slice.",
      allocation: { mode: "fixed", minInstances: 1, maxInstances: 1, spawnWhen: "Always", stopWhen: "The launcher contract and failure modes are documented." },
      model: { name: "inherit", reasoningEffort: "high" },
      constraints: { maxChildren: 2, maxTokens: 28_000, timeoutMinutes: 30, allowedTools: ["files", "shell"], requiredOutputs: ["Integration contract", "Failure-mode review"] },
      dependsOn: [],
    },
    {
      id: "workflow-observer",
      parentId: "orchestrator",
      name: "Workflow observer",
      role: "User workflow and adoption investigator",
      objective: "Find where pre-run topology design removes real friction and where it creates planning overhead.",
      instructions: "Model the workflow from problem statement through launch, inspection, replay, and iteration.",
      allocation: { mode: "fixed", minInstances: 1, maxInstances: 1, spawnWhen: "Always", stopWhen: "The workflow has clear entry, handoff, and recovery points." },
      model: { name: "inherit", reasoningEffort: "medium" },
      constraints: { maxChildren: 0, maxTokens: 18_000, timeoutMinutes: 20, allowedTools: ["web", "files"], requiredOutputs: ["Workflow map", "Adoption risks"] },
      dependsOn: [],
    },
    {
      id: "red-team",
      parentId: "orchestrator",
      name: "Red team",
      role: "Independent assumption challenger",
      objective: "Try to invalidate the emerging recommendation and identify conditions that should stop the launch.",
      instructions: "Review evidence only after the three primary lanes submit. Prefer concrete falsifiers over broad concerns.",
      allocation: { mode: "fixed", minInstances: 1, maxInstances: 1, spawnWhen: "After primary evidence lanes complete", stopWhen: "Every high-impact assumption is supported, bounded, or rejected." },
      model: { name: "inherit", reasoningEffort: "high" },
      constraints: { maxChildren: 0, maxTokens: 20_000, timeoutMinutes: 18, allowedTools: ["web", "files"], requiredOutputs: ["Falsification report", "Stop conditions"] },
      dependsOn: ["market-cartographer", "runtime-architect", "workflow-observer"],
    },
  ],
  handoff: { synthesisNodeId: "orchestrator", completionPolicy: "all-required", artifactFormat: "Markdown decision memo with linked evidence ledger" },
};

function integer(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, Math.round(Number.isFinite(value) ? value : minimum)));
}

export function slugifyNodeId(value: string, existing: readonly string[] = []) {
  const base = value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 52) || "agent";
  let candidate = /^[a-z]/.test(base) ? base : `agent-${base}`;
  let suffix = 2;
  while (existing.includes(candidate)) candidate = `${base.slice(0, 46)}-${suffix++}`;
  return candidate;
}

export function createChildNode(parent: AgentBlueprintNode, existingIds: readonly string[]): AgentBlueprintNode {
  const id = slugifyNodeId(`${parent.id}-branch`, existingIds);
  return {
    id,
    parentId: parent.id,
    name: "New branch",
    role: "Specialist agent",
    objective: "Define the bounded objective this agent owns.",
    instructions: "Work independently, record evidence, and return the required output to the parent.",
    allocation: { mode: "fixed", minInstances: 1, maxInstances: 1, spawnWhen: "When the parent delegates this objective.", stopWhen: "The required output is complete and verified." },
    model: { name: "inherit", reasoningEffort: "inherit" },
    constraints: { maxChildren: 0, maxTokens: parent.constraints.maxTokens === null ? null : 12_000, timeoutMinutes: 15, allowedTools: [], requiredOutputs: ["Verified findings"] },
    dependsOn: [],
  };
}

export function validateBlueprint(blueprint: AgentBlueprint): BlueprintValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = blueprint.nodes.map((node) => node.id);
  const idSet = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const id of ids) {
    if (idSet.has(id)) duplicateIds.add(id);
    idSet.add(id);
  }
  if (duplicateIds.size) errors.push(`Duplicate node IDs: ${Array.from(duplicateIds).join(", ")}.`);

  const roots = blueprint.nodes.filter((node) => node.parentId === null);
  if (roots.length !== 1) errors.push(`Exactly one root is required; found ${roots.length}.`);
  const root = roots[0];
  if (root && (root.allocation.mode !== "fixed" || root.allocation.minInstances !== 1 || root.allocation.maxInstances !== 1)) {
    errors.push("The root allocation must be fixed at one instance.");
  }

  for (const node of blueprint.nodes) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(node.id)) errors.push(`${node.name || node.id}: node ID is not launch-safe.`);
    if (node.parentId && !idSet.has(node.parentId)) errors.push(`${node.name}: parent '${node.parentId}' does not exist.`);
    if (node.parentId === node.id) errors.push(`${node.name}: a node cannot parent itself.`);
    if (node.allocation.minInstances > node.allocation.maxInstances) errors.push(`${node.name}: minimum instances exceed maximum instances.`);
    if (node.allocation.mode === "fixed" && node.allocation.minInstances !== node.allocation.maxInstances) errors.push(`${node.name}: fixed allocation must use one exact instance count.`);
    if (node.allocation.mode === "dynamic" && !node.allocation.spawnWhen.trim()) errors.push(`${node.name}: dynamic allocation needs a spawn condition.`);
    if (!node.constraints.requiredOutputs.length) errors.push(`${node.name}: add at least one required output.`);
    for (const dependency of node.dependsOn) {
      if (!idSet.has(dependency)) errors.push(`${node.name}: dependency '${dependency}' does not exist.`);
      if (dependency === node.id) errors.push(`${node.name}: a node cannot depend on itself.`);
    }
  }

  const nodeById = new Map(blueprint.nodes.map((node) => [node.id, node]));
  const depthById = new Map<string, number>();
  let cycleFound = false;
  for (const start of blueprint.nodes) {
    if (depthById.has(start.id)) continue;
    const path: AgentBlueprintNode[] = [];
    const pathIndex = new Map<string, number>();
    let cursor: AgentBlueprintNode | undefined = start;
    let baseDepth = -1;
    while (cursor && !depthById.has(cursor.id)) {
      const repeatedAt = pathIndex.get(cursor.id);
      if (repeatedAt !== undefined) {
        cycleFound = true;
        for (let index = repeatedAt; index < path.length; index += 1) depthById.set(path[index].id, 0);
        path.length = repeatedAt;
        baseDepth = 0;
        cursor = undefined;
        break;
      }
      pathIndex.set(cursor.id, path.length);
      path.push(cursor);
      if (!cursor.parentId) {
        baseDepth = -1;
        cursor = undefined;
      } else {
        cursor = nodeById.get(cursor.parentId);
        if (!cursor) baseDepth = -1;
      }
    }
    if (cursor) baseDepth = depthById.get(cursor.id) ?? -1;
    for (let index = path.length - 1; index >= 0; index -= 1) depthById.set(path[index].id, ++baseDepth);
  }
  if (cycleFound) errors.push("The parent graph contains a cycle.");

  let maximumDepth = 0;
  for (const depth of depthById.values()) maximumDepth = Math.max(maximumDepth, depth);
  const minimumAgents = blueprint.nodes.reduce((sum, node) => sum + node.allocation.minInstances, 0);
  const maximumAgents = blueprint.nodes.reduce((sum, node) => sum + node.allocation.maxInstances, 0);
  if (maximumDepth > blueprint.constraints.maxDepth) errors.push(`Tree depth ${maximumDepth} exceeds the global maximum of ${blueprint.constraints.maxDepth}.`);
  if (maximumAgents > blueprint.constraints.maxAgents) errors.push(`Possible allocation of ${maximumAgents} agents exceeds the global maximum of ${blueprint.constraints.maxAgents}.`);
  if (blueprint.constraints.maxConcurrency > blueprint.constraints.maxAgents) warnings.push("Concurrency is higher than the maximum agent count.");

  if (blueprint.constraints.tokenBudget !== null) {
    const unbounded = blueprint.nodes.some((node) => node.constraints.maxTokens === null);
    const possibleTokens = blueprint.nodes.reduce((sum, node) => sum + (node.constraints.maxTokens ?? 0) * node.allocation.maxInstances, 0);
    if (unbounded) warnings.push("Some roles have no token ceiling. Runtime allocation must enforce the finite global token budget.");
    else if (possibleTokens > blueprint.constraints.tokenBudget) warnings.push(`Per-node token ceilings total ${possibleTokens.toLocaleString()}, above the global ${blueprint.constraints.tokenBudget.toLocaleString()} budget. Runtime allocation must arbitrate.`);
  }

  const childCountById = new Map<string, number>();
  for (const node of blueprint.nodes) {
    if (node.parentId) childCountById.set(node.parentId, (childCountById.get(node.parentId) ?? 0) + 1);
  }
  for (const node of blueprint.nodes) {
    const childTemplates = childCountById.get(node.id) ?? 0;
    if (childTemplates > node.constraints.maxChildren) errors.push(`${node.name}: ${childTemplates} child templates exceed its maxChildren value of ${node.constraints.maxChildren}.`);
  }

  if (!idSet.has(blueprint.handoff.synthesisNodeId)) errors.push("The synthesis node does not exist.");
  if (!blueprint.problem.trim()) errors.push("A problem statement is required.");
  if (!blueprint.strategy.trim()) warnings.push("Add a strategy summary so reviewers can understand the decomposition.");

  return { errors, warnings, minimumAgents, maximumAgents, maximumDepth };
}

export function coerceConstraints(input: Partial<BlueprintConstraints>): BlueprintConstraints {
  return {
    maxDepth: integer(Number(input.maxDepth), 1, 2_000),
    maxAgents: integer(Number(input.maxAgents), 1, 250_000),
    maxConcurrency: integer(Number(input.maxConcurrency), 1, 1_024),
    tokenBudget: input.tokenBudget === null ? null : integer(Number(input.tokenBudget), 1_000, 10_000_000),
    timeBudgetMinutes: integer(Number(input.timeBudgetMinutes), 1, 1440),
    defaultModel: String(input.defaultModel || "inherit"),
    defaultReasoningEffort: input.defaultReasoningEffort ?? "inherit",
  };
}

export function isBlueprint(value: unknown): value is AgentBlueprint {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AgentBlueprint>;
  return candidate.schema === "rlm-agent-blueprint@1" && typeof candidate.name === "string" && typeof candidate.problem === "string" && Array.isArray(candidate.nodes) && Boolean(candidate.constraints) && Boolean(candidate.handoff);
}

export function copyBlueprint(blueprint: AgentBlueprint): AgentBlueprint {
  return structuredClone(blueprint);
}

export function reconcileGeneratedCapacity(blueprint: AgentBlueprint): {
  blueprint: AgentBlueprint;
  raisedFrom: number | null;
  raisedTo: number;
  depthRaisedFrom: number | null;
  depthRaisedTo: number;
} {
  const requiredCapacity = blueprint.nodes.reduce((sum, node) => sum + node.allocation.maxInstances, 0);
  const requiredDepth = validateBlueprint(blueprint).maximumDepth;
  const raiseAgents = requiredCapacity > blueprint.constraints.maxAgents && requiredCapacity <= 250_000;
  const raiseDepth = requiredDepth > blueprint.constraints.maxDepth && requiredDepth <= 2_000;
  if (!raiseAgents && !raiseDepth) {
    return {
      blueprint,
      raisedFrom: null,
      raisedTo: blueprint.constraints.maxAgents,
      depthRaisedFrom: null,
      depthRaisedTo: blueprint.constraints.maxDepth,
    };
  }
  const next = copyBlueprint(blueprint);
  const raisedFrom = raiseAgents ? next.constraints.maxAgents : null;
  const depthRaisedFrom = raiseDepth ? next.constraints.maxDepth : null;
  if (raiseAgents) next.constraints.maxAgents = requiredCapacity;
  if (raiseDepth) next.constraints.maxDepth = requiredDepth;
  return {
    blueprint: next,
    raisedFrom,
    raisedTo: next.constraints.maxAgents,
    depthRaisedFrom,
    depthRaisedTo: next.constraints.maxDepth,
  };
}
