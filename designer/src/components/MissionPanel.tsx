import type { AgentBlueprint, BlueprintConstraints, BlueprintValidation, PlannerHealth, ReasoningEffort } from "../types";

interface MissionPanelProps {
  blueprint: AgentBlueprint;
  validation: BlueprintValidation;
  planner: PlannerHealth | null;
  generating: boolean;
  error: string;
  onProblemChange: (problem: string) => void;
  onConstraintChange: <K extends keyof BlueprintConstraints>(key: K, value: BlueprintConstraints[K]) => void;
  onGenerate: () => void;
}

const STARTERS = [
  "Create one fixed agent for each dataset (Alpha, Beta, and Gamma), with one bounded dynamic resolver per fixed agent.",
  "Create 400 fixed partition agents numbered 1 through 400 and a single root that synthesizes all results.",
  "Investigate why our evaluation pipeline produces unstable scores and propose a verified fix.",
  "Compare three launch strategies using independent technical, market, and user evidence, followed by a red-team stage.",
];

export function MissionPanel({ blueprint, validation, planner, generating, error, onProblemChange, onConstraintChange, onGenerate }: MissionPanelProps) {
  const constraints = blueprint.constraints;
  return (
    <aside className="mission-panel">
      <div className="panel-title">
        <span className="eyebrow">MISSION INPUT</span>
        <h1>Describe the outcome.</h1>
        <p>Codex extracts roles, repeated sets, and handoffs. A generic local expander turns every requested item into a visible node.</p>
      </div>

      <label className="field mission-field">
        <span>PROBLEM STATEMENT</span>
        <textarea value={blueprint.problem} onChange={(event) => onProblemChange(event.target.value)} rows={8} placeholder="What should the agent system solve, and what makes the answer credible?" />
        <small>{blueprint.problem.length.toLocaleString()} / 8,000</small>
      </label>

      <details className="starter-prompts">
        <summary>USE A STARTING POINT</summary>
        {STARTERS.map((starter) => <button key={starter} onClick={() => onProblemChange(starter)}>{starter}</button>)}
      </details>

      <div className="section-heading"><span>GLOBAL ENVELOPE</span><em>explicit roles take priority</em></div>
      <div className="constraint-grid">
        <label className="field"><span>MAX DEPTH</span><input type="number" min={1} max={2000} value={constraints.maxDepth} onChange={(event) => onConstraintChange("maxDepth", Number(event.target.value))} /></label>
        <label className="field"><span>MAX LIVE AGENTS</span><input type="number" min={1} max={250000} value={constraints.maxAgents} onChange={(event) => onConstraintChange("maxAgents", Number(event.target.value))} /></label>
        <label className="field"><span>CONCURRENCY</span><input type="number" min={1} max={1024} value={constraints.maxConcurrency} onChange={(event) => onConstraintChange("maxConcurrency", Number(event.target.value))} /></label>
        <label className="field"><span>TIME / MIN</span><input type="number" min={1} max={1440} value={constraints.timeBudgetMinutes} onChange={(event) => onConstraintChange("timeBudgetMinutes", Number(event.target.value))} /></label>
      </div>
      <label className="field"><span>TOTAL TOKEN BUDGET</span><input type="number" min={1000} step={1000} value={constraints.tokenBudget ?? ""} placeholder="Unlimited" onChange={(event) => onConstraintChange("tokenBudget", event.target.value === "" ? null : Number(event.target.value))} /><small>{constraints.tokenBudget === null ? "Unlimited · no overall token cap" : "Clear this field for unlimited tokens"}</small></label>
      <div className="constraint-grid model-grid">
        <label className="field"><span>DEFAULT MODEL</span><input value={constraints.defaultModel} onChange={(event) => onConstraintChange("defaultModel", event.target.value)} /></label>
        <label className="field"><span>REASONING</span><select value={constraints.defaultReasoningEffort} onChange={(event) => onConstraintChange("defaultReasoningEffort", event.target.value as ReasoningEffort)}><option>inherit</option><option>low</option><option>medium</option><option>high</option><option>xhigh</option><option>max</option></select></label>
      </div>

      <div className="topology-policy" aria-label="Topology representation policy">
        <span><i className="policy-fixed" />Items and ranges expand into separate nodes</span>
        <span><i className="policy-dynamic" />Per-parent rules attach a child to every parent</span>
        <small>The same family contract handles any domain. Max live agents includes the root, every fixed node, and each dynamic upper bound; capacity rises when an explicit topology requires it.</small>
      </div>

      <button className="generate-button" onClick={onGenerate} disabled={generating || blueprint.problem.trim().length < 20}>
        <span>{generating ? "PLANNING TOPOLOGY" : "DRAFT WITH CODEX"}</span>
        <i>{generating ? "···" : "→"}</i>
      </button>
      <div className={`planner-status ${planner?.available ? "planner-ready" : ""}`}>
        <i />
        <span>{planner === null ? "Checking local planner…" : planner.available ? `LOCAL CODEX READY · ${planner.version}${planner.source ? ` · ${planner.source}` : ""}` : "CODEX CLI NOT AVAILABLE"}</span>
      </div>
      {error && <div className="inline-error" role="alert">{error}</div>}

      <div className={`validation-summary ${validation.errors.length ? "validation-error" : "validation-valid"}`}>
        <span>{validation.errors.length ? `${validation.errors.length} BLOCKER${validation.errors.length === 1 ? "" : "S"}` : "LAUNCH CONTRACT VALID"}</span>
        <p>{blueprint.nodes.length} role templates · {validation.minimumAgents}–{validation.maximumAgents} possible live agents · depth {validation.maximumDepth}/{constraints.maxDepth}</p>
        {validation.errors.slice(0, 2).map((item) => <small key={item}>{item}</small>)}
        {!validation.errors.length && validation.warnings.slice(0, 1).map((item) => <small key={item}>{item}</small>)}
      </div>
    </aside>
  );
}
