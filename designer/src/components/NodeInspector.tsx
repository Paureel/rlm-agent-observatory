import type { AgentBlueprint, AgentBlueprintNode, AllocationMode, ReasoningEffort } from "../types";

interface NodeInspectorProps {
  blueprint: AgentBlueprint;
  node: AgentBlueprintNode | null;
  onUpdate: (update: (node: AgentBlueprintNode) => void, topologyChanged?: boolean) => void;
  onAddChild: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function commaList(value: string) {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

export function NodeInspector({ blueprint, node, onUpdate, onAddChild, onDuplicate, onDelete }: NodeInspectorProps) {
  if (!node) return <aside className="inspector-panel inspector-empty"><span>NODE CONTRACT</span><p>Select a role in the topology to inspect it.</p></aside>;
  const isRoot = node.parentId === null;
  const patch = <K extends keyof AgentBlueprintNode>(key: K, value: AgentBlueprintNode[K]) => onUpdate((draft) => { draft[key] = value; });

  return (
    <aside className="inspector-panel">
      <div className="inspector-heading">
        <div><span className="eyebrow">NODE CONTRACT</span><h2>{node.name}</h2><code>{node.id}</code></div>
        <span className={`allocation-stamp allocation-${node.allocation.mode}`}>{node.allocation.mode}</span>
      </div>

      <div className="inspector-scroll">
        <div className="section-heading"><span>IDENTITY</span><em>{isRoot ? "root" : "branch contract"}</em></div>
        <label className="field"><span>NAME</span><input value={node.name} onChange={(event) => patch("name", event.target.value)} /></label>
        <label className="field"><span>ROLE</span><input value={node.role} onChange={(event) => patch("role", event.target.value)} /></label>
        {!isRoot && <label className="field"><span>PARENT NODE ID</span><input value={node.parentId ?? ""} onChange={(event) => onUpdate((draft) => { draft.parentId = event.target.value; })} onBlur={() => onUpdate(() => undefined, true)} placeholder="orchestrator" /></label>}
        <label className="field"><span>OBJECTIVE</span><textarea rows={4} value={node.objective} onChange={(event) => patch("objective", event.target.value)} /></label>
        <label className="field"><span>OPERATING INSTRUCTIONS</span><textarea rows={6} value={node.instructions} onChange={(event) => patch("instructions", event.target.value)} /></label>

        <div className="section-heading"><span>ALLOCATION</span><em>runtime policy</em></div>
        <div className="segmented" aria-label="Allocation mode">
          {(["fixed", "dynamic"] as AllocationMode[]).map((mode) => <button key={mode} className={node.allocation.mode === mode ? "segment-active" : ""} disabled={isRoot && mode === "dynamic"} onClick={() => onUpdate((draft) => { draft.allocation.mode = mode; if (mode === "fixed") draft.allocation.minInstances = draft.allocation.maxInstances = Math.max(1, draft.allocation.minInstances); })}>{mode.toUpperCase()}</button>)}
        </div>
        <div className="constraint-grid">
          <label className="field"><span>MIN INSTANCES</span><input type="number" min={isRoot ? 1 : 0} max={10000} value={node.allocation.minInstances} onChange={(event) => onUpdate((draft) => { draft.allocation.minInstances = Number(event.target.value); if (draft.allocation.mode === "fixed") draft.allocation.maxInstances = Number(event.target.value); })} /></label>
          <label className="field"><span>MAX INSTANCES</span><input type="number" min={1} max={10000} value={node.allocation.maxInstances} disabled={node.allocation.mode === "fixed"} onChange={(event) => onUpdate((draft) => { draft.allocation.maxInstances = Number(event.target.value); })} /></label>
        </div>
        <label className="field"><span>SPAWN WHEN</span><textarea rows={3} value={node.allocation.spawnWhen} onChange={(event) => onUpdate((draft) => { draft.allocation.spawnWhen = event.target.value; })} /></label>
        <label className="field"><span>STOP WHEN</span><textarea rows={3} value={node.allocation.stopWhen} onChange={(event) => onUpdate((draft) => { draft.allocation.stopWhen = event.target.value; })} /></label>

        <div className="section-heading"><span>EXECUTION LIMITS</span><em>per instance</em></div>
        <div className="constraint-grid">
          <label className="field"><span>MAX CHILDREN</span><input type="number" min={0} max={10000} value={node.constraints.maxChildren} onChange={(event) => onUpdate((draft) => { draft.constraints.maxChildren = Number(event.target.value); })} /></label>
          <label className="field"><span>TIME / MIN</span><input type="number" min={1} max={1440} value={node.constraints.timeoutMinutes} onChange={(event) => onUpdate((draft) => { draft.constraints.timeoutMinutes = Number(event.target.value); })} /></label>
        </div>
        <label className="field"><span>MAX TOKENS</span><input type="number" min={100} step={1000} value={node.constraints.maxTokens ?? ""} placeholder="Unlimited" onChange={(event) => onUpdate((draft) => { draft.constraints.maxTokens = event.target.value === "" ? null : Number(event.target.value); })} /><small>{node.constraints.maxTokens === null ? "Unlimited · no per-agent token cap" : "Clear this field for unlimited tokens"}</small></label>
        <div className="constraint-grid model-grid">
          <label className="field"><span>MODEL</span><input value={node.model.name} onChange={(event) => onUpdate((draft) => { draft.model.name = event.target.value; })} /></label>
          <label className="field"><span>REASONING</span><select value={node.model.reasoningEffort} onChange={(event) => onUpdate((draft) => { draft.model.reasoningEffort = event.target.value as ReasoningEffort; })}><option>inherit</option><option>low</option><option>medium</option><option>high</option><option>xhigh</option><option>max</option></select></label>
        </div>
        <label className="field"><span>ALLOWED TOOLS · COMMA SEPARATED</span><input value={node.constraints.allowedTools.join(", ")} onChange={(event) => onUpdate((draft) => { draft.constraints.allowedTools = commaList(event.target.value); })} placeholder="web, files, shell" /></label>
        <label className="field"><span>REQUIRED OUTPUTS · COMMA SEPARATED</span><textarea rows={3} value={node.constraints.requiredOutputs.join(", ")} onChange={(event) => onUpdate((draft) => { draft.constraints.requiredOutputs = commaList(event.target.value); })} /></label>

        {!isRoot && <div className="section-heading"><span>DEPENDENCIES</span><em>node IDs · comma separated</em></div>}
        {!isRoot && <label className="field"><span>COMPLETE BEFORE THIS NODE</span><textarea rows={3} value={node.dependsOn.join(", ")} onChange={(event) => onUpdate((draft) => { draft.dependsOn = commaList(event.target.value); })} placeholder="evidence-scout, verifier" /></label>}
      </div>

      <div className="inspector-actions">
        <button className="primary-action" onClick={onAddChild}>+ ADD CHILD</button>
        <button onClick={onDuplicate} disabled={isRoot}>DUPLICATE</button>
        <button className="danger-action" onClick={onDelete} disabled={isRoot}>DELETE</button>
      </div>
    </aside>
  );
}
