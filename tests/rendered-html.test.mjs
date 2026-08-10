import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function render(pathname = "/") {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request(`http://localhost${pathname}`, {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the Prime observability command center", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /PRIME/);
  assert.match(html, /OBSERVE/);
  assert.match(html, /NO TELEMETRY/);
  assert.match(html, /No live telemetry or project loaded/);
  assert.match(html, /SAVE \/ LOAD/);
  assert.doesNotMatch(html, /SIMULATED FEED/);
  assert.match(html, /AGENT INSPECTOR/);
});

test("keeps live telemetry, causal replay, and provenance explicit", async () => {
  const [dashboard, telemetry, projection, timeline, topology, progress] = await Promise.all([
    readFile(new URL("../app/components/Dashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/use-prime-telemetry.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/telemetry-projection.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ExecutionTimeline.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/AgentTopology.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/progress/page.tsx", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(dashboard, /SIMULATED FEED|SIMULATED FALLBACK/);
  assert.match(dashboard, /NO LIVE DATA/);
  assert.doesNotMatch(dashboard, /OPEN WORKSPACE/);
  assert.match(dashboard, /DAEMON LIVE/);
  assert.match(dashboard, /timelineEventId/);
  assert.match(dashboard, /activity:\$\{sourceActivity\.id\}/);
  assert.match(dashboard, /event\.at\.epochMs <= investigationTime/);
  assert.match(dashboard, /latest reported · not replayed/);
  assert.match(dashboard, /CAUSAL CALL GRAPH/);
  assert.match(dashboard, /arguments redacted/);
  assert.match(dashboard, /selectedDaemonRelatedSpans/);
  assert.match(telemetry, /isLoopbackPrimeTelemetryUrl/);
  assert.match(telemetry, /resyncing/);
  assert.match(projection, /unknownProjectionTime/);
  assert.match(projection, /causalEvidence/);
  assert.match(timeline, /Investigation time cursor/);
  assert.match(topology, /across \$\{layout\.maxDepth\} subagent layers/);
  assert.match(progress, /BUILD WAVE 05/);
});

test("server-renders the live progress surface", async () => {
  const response = await render("/progress");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /PRIME \/ BUILD CONTROL/);
  assert.match(html, /Build progress, 100 percent/);
  assert.match(html, /Live Luna\/max daemon stream, redaction, provenance/);
  assert.match(html, /Release gate passed/);
});

test("server-renders the searchable Knowledge workspace", async () => {
  const response = await render("/knowledge");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /KNOWLEDGE MAP/);
  assert.match(html, /Memories/);
  assert.match(html, /Skills/);
  assert.match(html, /Prompt Notes/);
  assert.match(html, /Subagents/);
  assert.match(html, /Refinements/);
  assert.match(html, /EXPORT TO EXCEL/);
  assert.match(html, /KNOWLEDGE TIMELINE/);
  assert.match(html, /KNOWLEDGE INSPECTOR/);
});

test("Knowledge export emits a real metadata-rich OOXML workbook", async () => {
  const source = await readFile(new URL("../app/lib/knowledge-export.ts", import.meta.url), "utf8");
  const dashboard = await readFile(new URL("../app/components/KnowledgeDashboard.tsx", import.meta.url), "utf8");
  const vault = await readFile(new URL("../app/components/WorkspaceStateVault.tsx", import.meta.url), "utf8");
  assert.match(source, /0x04034b50/);
  assert.match(source, /xl\/worksheets\/sheet1\.xml/);
  assert.match(source, /autoFilter/);
  assert.match(source, /Source Agent/);
  assert.match(source, /Updated At \(UTC\)/);
  assert.match(dashboard, /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
  assert.match(dashboard, /\.xlsx/);
  assert.match(dashboard, /Resize Type column/);
  assert.match(dashboard, /Resize Title column/);
  assert.match(dashboard, /Resize Source Agent column/);
  assert.match(dashboard, /<svg className=\{styles\.connections\}/);
  assert.doesNotMatch(dashboard, /depthRing|depthOne|depthTwo|depthThree/);
  assert.doesNotMatch(dashboard, /Durable learning registry/);
  assert.doesNotMatch(dashboard, /5 durable classes · linked lineage/);
  assert.doesNotMatch(dashboard, /aria-label="Traces"/);
  assert.match(vault, /LOAD & RESUME/);
  assert.match(vault, /SAVE CURRENT/);
});

test("OV and Knowledge use deliberate route transitions", async () => {
  const [transition, dashboard, knowledge, globals] = await Promise.all([
    readFile(new URL("../app/components/RouteTransitionLink.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/Dashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/KnowledgeDashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(transition, /data-route-leaving/);
  assert.match(transition, /router\.push/);
  assert.match(dashboard, /RouteTransitionLink/);
  assert.match(knowledge, /RouteTransitionLink/);
  assert.match(globals, /html\[data-route-leaving="true"\]/);
});

test("workspace states use durable metadata and blob-backed payloads", async () => {
  const [route, schema, stateTypes, dashboard] = await Promise.all([
    readFile(new URL("../app/api/states/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../db/schema.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/workspace-state.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/components/Dashboard.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(route, /env\.STATE_BLOBS\.put/);
  assert.match(route, /workspace_states/);
  assert.match(route, /MAX_STATE_BYTES/);
  assert.match(schema, /idx_workspace_states_created_at/);
  assert.match(stateTypes, /prime-observe-state@1/);
  assert.match(dashboard, /SAVED REPLAY/);
  assert.match(dashboard, /RETURN TO LIVE STREAM/);
  assert.match(dashboard, /token\|secret\|key\|auth\|credential/);
});
