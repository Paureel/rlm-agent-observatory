import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { expandTopologyIntent } from "../planner-contract.mjs";
import { reconcileGeneratedCapacity, validateBlueprint } from "../src/lib/blueprint.ts";

const constraints = {
  maxDepth: 4,
  maxAgents: 4,
  maxConcurrency: 8,
  tokenBudget: 400_000,
  timeBudgetMinutes: 45,
  defaultModel: "inherit",
  defaultReasoningEffort: "high",
};

function family({
  familyId,
  parentFamilyId = "orchestrator",
  mode = "singleton",
  items = [],
  rangeStart = 1,
  rangeEnd = 1,
  allocationMode = "fixed",
  minInstances = allocationMode === "dynamic" ? 0 : 1,
  maxInstances = 1,
  dependsOnFamilies = [],
}) {
  return {
    familyId,
    parentFamilyId,
    expansion: { mode, items, rangeStart, rangeEnd, labelTemplate: "Unit {{item.key}}" },
    nameTemplate: `${familyId} {{item.label}}`,
    roleTemplate: `${allocationMode} specialist for {{item.label}}`,
    objectiveTemplate: "Complete the bounded work for {{item.label}}.",
    instructionsTemplate: "Stay within {{item.label}} and return evidence to {{parent.label}}.",
    allocation: {
      mode: allocationMode,
      minInstances,
      maxInstances,
      spawnWhen: allocationMode === "dynamic" ? "The parent finds an unresolved bounded question." : "At mission start.",
      stopWhen: "The required output is complete.",
    },
    model: { name: "inherit", reasoningEffort: "inherit" },
    resources: { maxTokens: 8_000, timeoutMinutes: 15, allowedTools: ["files"], requiredOutputs: ["Result for {{item.label}}"] },
    dependsOnFamilies,
  };
}

function intent(families, problem = "Analyze a set of independently named work units and synthesize the result.") {
  return {
    schema: "rlm-topology-intent@1",
    name: "Generic repeated topology",
    problem,
    strategy: "Expand declared families and synthesize their bounded outputs.",
    rootFamilyId: "orchestrator",
    families: [
      family({ familyId: "orchestrator", parentFamilyId: null }),
      ...families,
    ],
    completionPolicy: "all-required",
    artifactFormat: "Structured report",
  };
}

test("planner preserves explicit unlimited caps without replacing numeric defaults", () => {
  const topology = intent([family({ familyId: "worker" })]);
  topology.families[0].resources.maxTokens = null;
  const generated = expandTopologyIntent(topology, { ...constraints, tokenBudget: null });
  assert.equal(generated.constraints.tokenBudget, null);
  assert.equal(generated.nodes[0].constraints.maxTokens, null);
  assert.equal(generated.nodes[1].constraints.maxTokens, 8_000);
  assert.deepEqual(validateBlueprint(generated).warnings.filter((warning) => /token/i.test(warning)), []);
});

test("one dynamic template per explicit fixed item expands without domain rules", () => {
  const generated = expandTopologyIntent(intent([
    family({
      familyId: "work-unit",
      mode: "items",
      items: [
        { key: "alpha", label: "Dataset Alpha" },
        { key: "beta", label: "Dataset Beta" },
        { key: "gamma", label: "Dataset Gamma" },
      ],
    }),
    family({ familyId: "resolver", parentFamilyId: "work-unit", mode: "per-parent", allocationMode: "dynamic" }),
  ]), constraints);

  assert.equal(generated.nodes.length, 7);
  const fixed = generated.nodes.filter((node) => node.parentId === "orchestrator" && node.id.startsWith("work-unit-"));
  const dynamic = generated.nodes.filter((node) => node.allocation.mode === "dynamic");
  assert.equal(fixed.length, 3);
  assert.equal(dynamic.length, 3);
  for (const parent of fixed) {
    const child = dynamic.find((candidate) => candidate.parentId === parent.id);
    assert.ok(child, `missing dynamic child for ${parent.id}`);
    assert.equal(parent.constraints.maxChildren, 1);
    assert.equal(child.allocation.minInstances, 0);
    assert.equal(child.allocation.maxInstances, 1);
  }

  const reconciled = reconcileGeneratedCapacity(generated);
  assert.equal(reconciled.raisedFrom, 4);
  assert.equal(reconciled.raisedTo, 7);
  assert.deepEqual(validateBlueprint(reconciled.blueprint).errors, []);
});

test("the same expander handles numeric ranges hundreds wide", () => {
  const generated = expandTopologyIntent(intent([
    family({ familyId: "partition", mode: "numeric-range", rangeStart: 1, rangeEnd: 400 }),
  ]), { ...constraints, maxAgents: 500 });

  assert.equal(generated.nodes.length, 401);
  assert.equal(generated.nodes[0].constraints.maxChildren, 400);
  assert.equal(generated.nodes.at(-1).name, "partition Unit 400");
  assert.deepEqual(validateBlueprint(generated).errors, []);
});

test("chain expansion creates a thousand-deep topology without recursion", () => {
  const generated = expandTopologyIntent(intent([
    family({ familyId: "stage", mode: "chain", rangeStart: 1, rangeEnd: 1_000 }),
  ]), { ...constraints, maxDepth: 2_000, maxAgents: 2_000, tokenBudget: 10_000_000 });

  assert.equal(generated.nodes.length, 1_001);
  assert.equal(generated.nodes[1].parentId, "orchestrator");
  assert.equal(generated.nodes.at(-1).parentId, generated.nodes.at(-2).id);
  assert.equal(validateBlueprint(generated).maximumDepth, 1_000);
});

test("item sets can repeat below every expanded parent", () => {
  const generated = expandTopologyIntent(intent([
    family({ familyId: "region", mode: "items", items: [{ key: "north", label: "North" }, { key: "south", label: "South" }] }),
    family({ familyId: "scenario", parentFamilyId: "region", mode: "items-per-parent", items: [{ key: "base", label: "Base" }, { key: "stress", label: "Stress" }, { key: "recovery", label: "Recovery" }] }),
  ]), { ...constraints, maxAgents: 20 });

  assert.equal(generated.nodes.length, 9);
  assert.deepEqual(generated.nodes.filter((node) => node.id.includes("-scenario-")).map((node) => node.parentId), [
    "region-north", "region-north", "region-north", "region-south", "region-south", "region-south",
  ]);
  assert.deepEqual(validateBlueprint(generated).errors, []);
});

test("core topology code and planner prompt contain no application-domain catalog", async () => {
  const contract = await readFile(new URL("../planner-contract.mjs", import.meta.url), "utf8");
  const server = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(`${contract}\n${server}`, /chromosome|cosmic|sbs96|human_chromosome/i);
  assert.match(server, /generic repeatable families/i);
  assert.match(server, /one helper per worker/i);
  assert.match(contract, /items-per-parent/);
  assert.match(contract, /chain/);
});

test("ambiguous singleton children under a repeated family fail explicitly", () => {
  const topology = intent([
    family({ familyId: "worker", mode: "numeric-range", rangeStart: 1, rangeEnd: 3 }),
    family({ familyId: "ambiguous", parentFamilyId: "worker", mode: "singleton" }),
  ]);
  assert.throws(() => expandTopologyIntent(topology, constraints), /use a per-parent expansion mode/i);
});

test("model-style family IDs are normalized with all references preserved", () => {
  const topology = intent([
    family({ familyId: "work_unit", mode: "numeric-range", rangeStart: 1, rangeEnd: 2 }),
    family({ familyId: "quality_helper", parentFamilyId: "work_unit", mode: "per-parent", allocationMode: "dynamic" }),
  ]);
  const generated = expandTopologyIntent(topology, { ...constraints, maxAgents: 10 });
  assert.equal(generated.nodes.length, 5);
  assert.equal(generated.nodes.filter((node) => node.id.includes("quality-helper")).length, 2);
  assert.deepEqual(validateBlueprint(generated).errors, []);
});
