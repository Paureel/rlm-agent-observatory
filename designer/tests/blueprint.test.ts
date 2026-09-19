import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { coerceConstraints, copyBlueprint, createChildNode, reconcileGeneratedCapacity, SAMPLE_BLUEPRINT, validateBlueprint } from "../src/lib/blueprint";
import { layoutTree } from "../src/lib/tree-layout";
import type { AgentBlueprintNode } from "../src/types";

test("the bundled example is a valid portable launch contract", () => {
  const validation = validateBlueprint(SAMPLE_BLUEPRINT);
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.minimumAgents, 5);
  assert.equal(validation.maximumAgents, 7);
  assert.equal(validation.maximumDepth, 1);
});

test("unlimited token caps survive constraint editing and JSON round trips", () => {
  const blueprint = copyBlueprint(SAMPLE_BLUEPRINT);
  blueprint.constraints = coerceConstraints({ ...blueprint.constraints, tokenBudget: null });
  for (const node of blueprint.nodes) node.constraints.maxTokens = null;
  const imported = JSON.parse(JSON.stringify(blueprint));
  assert.equal(imported.constraints.tokenBudget, null);
  assert.ok(imported.nodes.every((node: AgentBlueprintNode) => node.constraints.maxTokens === null));
  assert.deepEqual(validateBlueprint(imported).warnings, []);
  assert.deepEqual(validateBlueprint(imported).errors, []);
  assert.equal(createChildNode(imported.nodes[0], []).constraints.maxTokens, null);
});

test("unlimited roles under a finite global budget still require runtime arbitration", () => {
  const blueprint = copyBlueprint(SAMPLE_BLUEPRINT);
  blueprint.nodes[0].constraints.maxTokens = null;
  assert.match(validateBlueprint(blueprint).warnings.join("\n"), /finite global token budget/);
});

test("validation rejects allocations that escape the global envelope", () => {
  const blueprint = copyBlueprint(SAMPLE_BLUEPRINT);
  blueprint.constraints.maxAgents = 4;
  blueprint.nodes[1].allocation.maxInstances = 8;
  const validation = validateBlueprint(blueprint);
  assert.match(validation.errors.join("\n"), /exceeds the global maximum/);
});

test("generated explicit topology raises capacity instead of collapsing nodes", () => {
  const blueprint = copyBlueprint(SAMPLE_BLUEPRINT);
  blueprint.constraints.maxAgents = 4;
  const reconciled = reconcileGeneratedCapacity(blueprint);
  assert.equal(reconciled.raisedFrom, 4);
  assert.equal(reconciled.raisedTo, 7);
  assert.equal(reconciled.blueprint.constraints.maxAgents, 7);
  assert.equal(blueprint.constraints.maxAgents, 4);
  assert.equal(reconciled.blueprint.nodes.length, blueprint.nodes.length);
});

test("Codex planning prompt uses a domain-agnostic family contract", async () => {
  const server = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  const contract = await readFile(new URL("../planner-contract.mjs", import.meta.url), "utf8");
  assert.match(server, /generic repeatable families/i);
  assert.match(server, /per-parent family/i);
  assert.match(server, /never merge, omit, or pool/i);
  assert.match(contract, /expandTopologyIntent/);
  assert.match(contract, /numeric-range-per-parent/);
  assert.doesNotMatch(`${server}\n${contract}`, /chromosome|cosmic|sbs96/i);
});

test("canvas supports independent node dragging with persistent overrides", async () => {
  const canvas = await readFile(new URL("../src/components/TreeCanvas.tsx", import.meta.url), "utf8");
  assert.match(canvas, /mode: "node"/);
  assert.match(canvas, /setPositionOverrides/);
  assert.match(canvas, /POSITION_STORAGE_KEY/);
  assert.match(canvas, /DRAG NODE/);
  assert.match(canvas, /positionOf\(placed\.parentId\)/);
});

test("validation detects parent cycles", () => {
  const blueprint = copyBlueprint(SAMPLE_BLUEPRINT);
  blueprint.nodes[1].parentId = blueprint.nodes[2].id;
  blueprint.nodes[2].parentId = blueprint.nodes[1].id;
  const validation = validateBlueprint(blueprint);
  assert.match(validation.errors.join("\n"), /cycle/);
});

test("tree layout places descendants in later depth columns", () => {
  const layout = layoutTree(SAMPLE_BLUEPRINT.nodes);
  const root = layout.byId.get("orchestrator");
  const child = layout.byId.get("market-cartographer");
  assert.ok(root);
  assert.ok(child);
  assert.equal(root.depth, 0);
  assert.equal(child.depth, 1);
  assert.ok(child.x > root.x);
});

test("layout and validation stay stack-safe at 1,000 deep and hundreds wide", () => {
  const blueprint = copyBlueprint(SAMPLE_BLUEPRINT);
  blueprint.name = "Scale fixture";
  blueprint.nodes = [structuredClone(SAMPLE_BLUEPRINT.nodes[0])];
  blueprint.nodes[0].constraints.maxChildren = 1;
  let parentId = blueprint.nodes[0].id;
  for (let depth = 1; depth <= 1_000; depth += 1) {
    const node: AgentBlueprintNode = structuredClone(SAMPLE_BLUEPRINT.nodes[2]);
    node.id = `depth-${depth}`;
    node.parentId = parentId;
    node.name = `Depth ${depth}`;
    node.constraints.maxChildren = depth === 1_000 ? 300 : 1;
    blueprint.nodes.push(node);
    parentId = node.id;
  }
  for (let branch = 1; branch <= 300; branch += 1) {
    const node: AgentBlueprintNode = structuredClone(SAMPLE_BLUEPRINT.nodes[3]);
    node.id = `wide-${branch}`;
    node.parentId = parentId;
    node.name = `Wide branch ${branch}`;
    node.constraints.maxChildren = 0;
    blueprint.nodes.push(node);
  }
  blueprint.constraints.maxDepth = 2_000;
  blueprint.constraints.maxAgents = 2_000;
  blueprint.constraints.tokenBudget = 10_000_000;

  const validation = validateBlueprint(blueprint);
  const layout = layoutTree(blueprint.nodes);
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.maximumDepth, 1_001);
  assert.equal(layout.depthCount, 1_002);
  assert.equal(layout.columns.get(1_001)?.length, 300);
  assert.equal(layout.nodes.length, 1_301);
  assert.ok(layout.width > 280_000);
});
