export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max" | "inherit";
export type AllocationMode = "fixed" | "dynamic";

export interface BlueprintConstraints {
  maxDepth: number;
  maxAgents: number;
  maxConcurrency: number;
  tokenBudget: number | null;
  timeBudgetMinutes: number;
  defaultModel: string;
  defaultReasoningEffort: ReasoningEffort;
}

export interface AgentBlueprintNode {
  id: string;
  parentId: string | null;
  name: string;
  role: string;
  objective: string;
  instructions: string;
  allocation: {
    mode: AllocationMode;
    minInstances: number;
    maxInstances: number;
    spawnWhen: string;
    stopWhen: string;
  };
  model: {
    name: string;
    reasoningEffort: ReasoningEffort;
  };
  constraints: {
    maxChildren: number;
    maxTokens: number | null;
    timeoutMinutes: number;
    allowedTools: string[];
    requiredOutputs: string[];
  };
  dependsOn: string[];
}

export interface AgentBlueprint {
  schema: "rlm-agent-blueprint@1";
  name: string;
  problem: string;
  strategy: string;
  constraints: BlueprintConstraints;
  nodes: AgentBlueprintNode[];
  handoff: {
    synthesisNodeId: string;
    completionPolicy: "all-required" | "quorum" | "root-decides";
    artifactFormat: string;
  };
}

export interface BlueprintValidation {
  errors: string[];
  warnings: string[];
  minimumAgents: number;
  maximumAgents: number;
  maximumDepth: number;
}

export interface PlannerHealth {
  available: boolean;
  version: string | null;
  source?: string;
  error?: string;
}
