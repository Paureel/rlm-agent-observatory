import { useEffect, useRef, useState } from "react";
import { MissionPanel } from "./components/MissionPanel";
import { NodeInspector } from "./components/NodeInspector";
import { TreeCanvas } from "./components/TreeCanvas";
import { coerceConstraints, copyBlueprint, createChildNode, DEFAULT_CONSTRAINTS, isBlueprint, reconcileGeneratedCapacity, SAMPLE_BLUEPRINT, slugifyNodeId, validateBlueprint } from "./lib/blueprint";
import type { AgentBlueprint, AgentBlueprintNode, BlueprintConstraints, PlannerHealth } from "./types";

const STORAGE_KEY = "rlm-agent-blueprint-designer@1";

function blankBlueprint(): AgentBlueprint {
  const root: AgentBlueprintNode = structuredClone(SAMPLE_BLUEPRINT.nodes[0]);
  root.id = "orchestrator";
  root.name = "Mission control";
  root.role = "Root orchestrator and final synthesizer";
  root.objective = "Coordinate the mission, delegate bounded work, and synthesize the final answer.";
  root.instructions = "Define a decision rubric before delegating. Reconcile evidence and verify the final output.";
  root.constraints.maxChildren = 6;
  root.dependsOn = [];
  return {
    schema: "rlm-agent-blueprint@1",
    name: "Untitled agent blueprint",
    problem: "",
    strategy: "",
    constraints: { ...DEFAULT_CONSTRAINTS },
    nodes: [root],
    handoff: { synthesisNodeId: root.id, completionPolicy: "all-required", artifactFormat: "Markdown report with evidence and explicit recommendations" },
  };
}

function loadInitialBlueprint() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed: unknown = JSON.parse(stored);
      if (isBlueprint(parsed)) return parsed;
    }
  } catch {
    // A malformed local draft should never prevent the app from opening.
  }
  return copyBlueprint(SAMPLE_BLUEPRINT);
}

function fileName(blueprint: AgentBlueprint) {
  const name = blueprint.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent-blueprint";
  return `${name}.rlm-blueprint.json`;
}

export default function App() {
  const [blueprint, setBlueprint] = useState<AgentBlueprint>(loadInitialBlueprint);
  const [selectedId, setSelectedId] = useState(() => blueprint.nodes.find((node) => node.parentId === null)?.id ?? blueprint.nodes[0]?.id ?? "");
  const [planner, setPlanner] = useState<PlannerHealth | null>(null);
  const [generating, setGenerating] = useState(false);
  const [plannerError, setPlannerError] = useState("");
  const [notice, setNotice] = useState("");
  const [hasGeneratedPlan, setHasGeneratedPlan] = useState(false);
  const [topologyRevision, setTopologyRevision] = useState(0);
  const [locallySaved, setLocallySaved] = useState(true);
  const importRef = useRef<HTMLInputElement>(null);
  const [validation, setValidation] = useState(() => validateBlueprint(blueprint));
  const selectedNode = blueprint.nodes.find((node) => node.id === selectedId) ?? null;

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(blueprint));
        setLocallySaved(true);
      } catch {
        setLocallySaved(false);
      }
    }, 500);
    return () => window.clearTimeout(timeout);
  }, [blueprint]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setValidation(validateBlueprint(blueprint)), 220);
    return () => window.clearTimeout(timeout);
  }, [blueprint]);

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((response) => response.json())
      .then((payload) => { if (active) setPlanner(payload.planner); })
      .catch((error) => { if (active) setPlanner({ available: false, version: null, error: error instanceof Error ? error.message : String(error) }); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 2600);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const updateConstraint = <K extends keyof BlueprintConstraints>(key: K, value: BlueprintConstraints[K]) => {
    setBlueprint((current) => ({ ...current, constraints: coerceConstraints({ ...current.constraints, [key]: value }) }));
  };

  const updateSelected = (update: (node: AgentBlueprintNode) => void, topologyChanged = false) => {
    setBlueprint((current) => {
      const index = current.nodes.findIndex((candidate) => candidate.id === selectedId);
      if (index < 0) return current;
      const node = structuredClone(current.nodes[index]);
      update(node);
      const nodes = current.nodes.slice();
      nodes[index] = node;
      return { ...current, nodes };
    });
    if (topologyChanged) setTopologyRevision((value) => value + 1);
  };

  const addChild = () => {
    if (!selectedNode) return;
    const child = createChildNode(selectedNode, blueprint.nodes.map((node) => node.id));
    setBlueprint((current) => {
      const next = copyBlueprint(current);
      const parent = next.nodes.find((node) => node.id === selectedNode.id);
      if (parent) parent.constraints.maxChildren = Math.max(parent.constraints.maxChildren, next.nodes.filter((node) => node.parentId === parent.id).length + 1);
      next.nodes.push(child);
      return next;
    });
    setSelectedId(child.id);
    setTopologyRevision((value) => value + 1);
  };

  const duplicateSelected = () => {
    if (!selectedNode || selectedNode.parentId === null) return;
    const duplicate: AgentBlueprintNode = structuredClone(selectedNode);
    duplicate.id = slugifyNodeId(`${selectedNode.id}-copy`, blueprint.nodes.map((node) => node.id));
    duplicate.name = `${selectedNode.name} copy`;
    duplicate.dependsOn = [];
    setBlueprint((current) => ({ ...current, nodes: [...current.nodes, duplicate] }));
    setSelectedId(duplicate.id);
    setTopologyRevision((value) => value + 1);
  };

  const deleteSelected = () => {
    if (!selectedNode || selectedNode.parentId === null) return;
    const descendants = new Set<string>();
    const childrenById = new Map<string, string[]>();
    for (const node of blueprint.nodes) {
      if (!node.parentId) continue;
      const children = childrenById.get(node.parentId) ?? [];
      children.push(node.id);
      childrenById.set(node.parentId, children);
    }
    const queue = [selectedNode.id];
    for (let index = 0; index < queue.length; index += 1) {
      const id = queue[index];
      if (descendants.has(id)) continue;
      descendants.add(id);
      queue.push(...(childrenById.get(id) ?? []));
    }
    const parentId = selectedNode.parentId;
    setBlueprint((current) => ({
      ...current,
      nodes: current.nodes.filter((node) => !descendants.has(node.id)).map((node) => ({ ...node, dependsOn: node.dependsOn.filter((id) => !descendants.has(id)) })),
    }));
    setSelectedId(parentId);
    setTopologyRevision((value) => value + 1);
  };

  const generate = async () => {
    setGenerating(true);
    setPlannerError("");
    try {
      const response = await fetch("/api/blueprints/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ problem: blueprint.problem, constraints: blueprint.constraints, currentBlueprint: hasGeneratedPlan && blueprint.nodes.length <= 500 ? blueprint : undefined }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Codex could not create a topology.");
      if (!isBlueprint(payload.blueprint)) throw new Error("Codex returned an unsupported blueprint contract.");
      const generated = reconcileGeneratedCapacity(payload.blueprint as AgentBlueprint);
      const next = generated.blueprint;
      setBlueprint(next);
      setSelectedId(next.nodes.find((node) => node.parentId === null)?.id ?? next.nodes[0].id);
      setHasGeneratedPlan(true);
      setTopologyRevision((value) => value + 1);
      const adjustments = [
        generated.raisedFrom === null ? "" : `max agents ${generated.raisedFrom} → ${generated.raisedTo}`,
        generated.depthRaisedFrom === null ? "" : `max depth ${generated.depthRaisedFrom} → ${generated.depthRaisedTo}`,
      ].filter(Boolean);
      setNotice(adjustments.length ? `Explicit topology preserved · ${adjustments.join(" · ")}` : "Codex draft loaded");
    } catch (error) {
      setPlannerError(error instanceof Error ? error.message : String(error));
    } finally {
      setGenerating(false);
    }
  };

  const exportBlueprint = () => {
    const blob = new Blob([`${JSON.stringify(blueprint, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName(blueprint);
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(validation.errors.length ? "Draft exported with blockers" : "Launch contract exported");
  };

  const copyJson = async () => {
    await navigator.clipboard.writeText(JSON.stringify(blueprint, null, 2));
    setNotice("Blueprint JSON copied");
  };

  const importBlueprint = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!isBlueprint(parsed)) throw new Error("This file is not an rlm-agent-blueprint@1 contract.");
      const next = parsed as AgentBlueprint;
      setBlueprint(next);
      setSelectedId(next.nodes.find((node) => node.parentId === null)?.id ?? next.nodes[0]?.id ?? "");
      setHasGeneratedPlan(true);
      setTopologyRevision((value) => value + 1);
      setPlannerError("");
      setNotice("Blueprint imported");
    } catch (error) {
      setPlannerError(error instanceof Error ? error.message : String(error));
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  };

  const reset = () => {
    const next = blankBlueprint();
    setBlueprint(next);
    setSelectedId(next.nodes[0].id);
    setHasGeneratedPlan(false);
    setPlannerError("");
    setNotice("New blueprint ready");
    setTopologyRevision((value) => value + 1);
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand-lockup">
          <span className="brand-mark"><i /><i /><i /></span>
          <div><b>AGENT BLUEPRINT</b><span>RLM / PRE-RUN DESIGNER</span></div>
        </div>
        <div className="document-status">
          <i className={validation.errors.length ? "status-blocked" : "status-ready"} />
          <div><strong>{blueprint.name}</strong><span>{locallySaved ? "AUTOSAVED LOCALLY" : "LARGE DRAFT · EXPORT TO SAVE"} · {blueprint.schema}</span></div>
        </div>
        <div className="header-actions">
          <button onClick={reset}>NEW</button>
          <button onClick={() => importRef.current?.click()}>IMPORT</button>
          <button onClick={copyJson}>COPY JSON</button>
          <button className="export-button" onClick={exportBlueprint}>EXPORT BLUEPRINT <span>↗</span></button>
          <input ref={importRef} hidden type="file" accept=".json,.rlm-blueprint.json,application/json" onChange={(event) => importBlueprint(event.target.files?.[0])} />
        </div>
      </header>

      <main className="workspace">
        <MissionPanel blueprint={blueprint} validation={validation} planner={planner} generating={generating} error={plannerError} onProblemChange={(problem) => setBlueprint((current) => ({ ...current, problem }))} onConstraintChange={updateConstraint} onGenerate={generate} />
        <TreeCanvas blueprint={blueprint} selectedId={selectedId} selectedNode={selectedNode} topologyRevision={topologyRevision} onSelect={setSelectedId} />
        <NodeInspector blueprint={blueprint} node={selectedNode} onUpdate={updateSelected} onAddChild={addChild} onDuplicate={duplicateSelected} onDelete={deleteSelected} />
      </main>
      {notice && <div className="toast" role="status">{notice}</div>}
    </div>
  );
}
