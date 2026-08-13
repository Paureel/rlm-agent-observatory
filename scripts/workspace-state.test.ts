import assert from "node:assert/strict";
import test from "node:test";

import {
  LEGACY_RLM_WORKSPACE_STATE_SCHEMA,
  LEGACY_WORKSPACE_PROJECT_FILE_SCHEMA,
  WORKSPACE_PROJECT_FILE_SCHEMA,
  WORKSPACE_STATE_SCHEMA,
  isWorkspaceStatePayload,
  parseWorkspaceProjectFile,
  serializeWorkspaceProjectFile,
  type WorkspaceProjectState,
} from "../app/lib/workspace-state.js";

function fixture(): WorkspaceProjectState {
  return {
    schema: WORKSPACE_STATE_SCHEMA,
    kind: "run",
    capturedAt: "2026-08-10T12:00:00.000Z",
    run: {
      source: { mode: "saved", telemetryUrl: null, rootSessionId: "root:fixture", observedAt: "2026-08-10T11:59:59.000Z" },
      telemetryState: null,
      ui: {
        selectedId: "agent:root",
        live: false,
        query: "",
        activeTab: "overview",
        investigationTime: null,
        investigationLabel: null,
        investigationEventId: null,
      },
    },
    knowledge: {
      items: [{
        id: "knowledge:one",
        type: "Skill",
        title: "Verify state files",
        sourceAgent: "agent:root",
        sourceRun: "root:fixture",
        trigger: "release gate",
        outcome: "portable replay",
        content: "Validate before restoring.",
        tags: ["release", "state"],
        version: "1",
        updatedAt: "2026-08-10T12:00:00.000Z",
      }],
      ui: { selectedId: "knowledge:one", activeType: "All", query: "", sortNewest: true, columnWidths: { type: 116, title: 250, source: 178 } },
    },
    ui: { activeSurface: "overview" },
  };
}

test("project files round-trip through the versioned portable format", () => {
  const serialized = serializeWorkspaceProjectFile("Release checkpoint", fixture());
  const parsedFile = JSON.parse(serialized) as { schema: string };
  assert.equal(parsedFile.schema, WORKSPACE_PROJECT_FILE_SCHEMA);
  const restored = parseWorkspaceProjectFile(serialized);
  assert.equal(restored.name, "Release checkpoint");
  assert.deepEqual(restored.payload, fixture());
});

test("pre-Recursopus project files remain importable", () => {
  const payload = structuredClone(fixture()) as WorkspaceProjectState;
  payload.schema = LEGACY_RLM_WORKSPACE_STATE_SCHEMA;
  const serialized = JSON.stringify({
    schema: LEGACY_WORKSPACE_PROJECT_FILE_SCHEMA,
    exportedAt: "2026-08-10T12:00:00.000Z",
    name: "Legacy checkpoint",
    payload,
  });
  const restored = parseWorkspaceProjectFile(serialized);
  assert.equal(restored.name, "Legacy checkpoint");
  assert.equal(restored.payload.schema, LEGACY_RLM_WORKSPACE_STATE_SCHEMA);
});

test("project validation rejects retired knowledge categories and unsafe dimensions", () => {
  const retired = structuredClone(fixture()) as WorkspaceProjectState;
  retired.knowledge.items[0].type = "Subagent" as "Skill";
  assert.equal(isWorkspaceStatePayload(retired), false);

  const oversizedColumn = structuredClone(fixture()) as WorkspaceProjectState;
  oversizedColumn.knowledge.ui.columnWidths.title = 10_000;
  assert.equal(isWorkspaceStatePayload(oversizedColumn), false);
});

test("project files reject unversioned JSON and invalid payloads", () => {
  assert.throws(() => parseWorkspaceProjectFile("{}"), /unsupported/);
  const invalid = JSON.stringify({ schema: WORKSPACE_PROJECT_FILE_SCHEMA, name: "Broken", payload: { schema: WORKSPACE_STATE_SCHEMA } });
  assert.throws(() => parseWorkspaceProjectFile(invalid), /invalid or unsupported/);
});
