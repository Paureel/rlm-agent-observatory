import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function render(pathname = "/") {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: handleRequest } = await import(workerUrl.href);

  return handleRequest(
    new Request(`http://localhost${pathname}`, {
      headers: { accept: "text/html" },
    }),
  );
}

test("server-renders Recursopus", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /RECURSOPUS/);
  assert.doesNotMatch(html, /INDEPENDENT · PRIME AGENT COMPATIBLE/);
  assert.doesNotMatch(html, /NOT AFFILIATED WITH PRIME INTELLECT · NOTICE/);
  assert.doesNotMatch(html, /PRIME\s*\/\s*OBSERVE/);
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
  assert.match(dashboard, /PAUSED · RESUME/);
  assert.match(dashboard, /renderIntervalMs: 180/);
  assert.match(telemetry, /isLoopbackPrimeTelemetryUrl/);
  assert.match(telemetry, /resyncing/);
  assert.match(telemetry, /coalesce/);
  assert.match(telemetry, /sameEndpoint/);
  assert.match(projection, /unknownProjectionTime/);
  assert.match(projection, /causalEvidence/);
  assert.match(timeline, /Investigation time cursor/);
  assert.match(topology, /across \$\{layout\.maxDepth\} subagent layers/);
  assert.match(progress, /BUILD WAVE 05/);
  assert.doesNotMatch(dashboard, /prime-butterfly\.svg|PRIME\s*\/\s*OBSERVE/);
});

test("server-renders the live progress surface", async () => {
  const response = await render("/progress");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /RECURSOPUS/);
  assert.match(html, /Build progress, 100 percent/);
  assert.match(html, /Live Luna\/max daemon stream, redaction, provenance/);
  assert.match(html, /Release gate passed/);
});

test("server-renders Knowledge as the second surface of one app", async () => {
  const response = await render("/?tab=knowledge");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /KNOWLEDGE MAP/);
  assert.match(html, /Memories/i);
  assert.match(html, /Skills/i);
  assert.match(html, /Prompt Notes/i);
  assert.doesNotMatch(html, />SUBAGENTS</i);
  assert.match(html, /Refinements/i);
  assert.match(html, /EXPORT TO EXCEL/);
  assert.match(html, /KNOWLEDGE TIMELINE/);
  assert.match(html, /KNOWLEDGE INSPECTOR/);
  assert.match(html, /NO PROJECT KNOWLEDGE LOADED/);
  assert.doesNotMatch(html, /Retry flaky authentication tests/);

  const alias = await render("/knowledge");
  assert.equal(alias.status, 307);
  assert.match(alias.headers.get("location") ?? "", /\?tab=knowledge$/);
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
  assert.match(dashboard, /className=\{styles\.knowledgeIcon\}/);
  assert.doesNotMatch(dashboard, /depthRing|depthOne|depthTwo|depthThree/);
  assert.doesNotMatch(dashboard, /Durable learning registry/);
  assert.doesNotMatch(dashboard, /5 durable classes · linked lineage/);
  assert.doesNotMatch(dashboard, /aria-label="Traces"/);
  assert.match(vault, /LOAD PROJECT/);
  assert.match(vault, /SAVE CURRENT/);
});

test("packages the Prime Agent MIT attribution without presenting it as UI branding", async () => {
  const [sourceNotice, publicNotice, brand] = await Promise.all([
    readFile(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8"),
    readFile(new URL("../public/third-party-notices.txt", import.meta.url), "utf8"),
    readFile(new URL("../app/components/RecursopusBrand.tsx", import.meta.url), "utf8"),
  ]);
  for (const notice of [sourceNotice, publicNotice]) {
    assert.match(notice, /Copyright \(c\) 2025 Mario Zechner/);
    assert.match(notice, /Copyright \(c\) 2026 Prime Intellect/);
    assert.match(notice, /not affiliated with, sponsored by, or endorsed by Prime Intellect/i);
    assert.match(notice, /MIT License/);
  }
  assert.doesNotMatch(brand, /PRIME AGENT COMPATIBLE|NOT AFFILIATED/);
});

test("OV and Knowledge are persistent tabs in one unified project shell", async () => {
  const [shell, context, dashboard, knowledge, globals] = await Promise.all([
    readFile(new URL("../app/components/RecursopusApp.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/UnifiedProjectContext.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/Dashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/KnowledgeDashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(shell, /<Dashboard \/>/);
  assert.match(shell, /<KnowledgeDashboard \/>/);
  assert.match(shell, /hidden=\{activeSurface !== "overview"\}/);
  assert.match(shell, /hidden=\{activeSurface !== "knowledge"\}/);
  assert.match(context, /loadedProject\?\.payload\.knowledge\.items \?\? liveKnowledge/);
  assert.match(context, /run,\s*knowledge:/);
  assert.match(context, /unloadProject/);
  assert.match(dashboard, /setActiveSurface\("knowledge"\)/);
  assert.match(knowledge, /setActiveSurface\("overview"\)/);
  assert.doesNotMatch(knowledge, /const knowledgeItems|run_326|Retry flaky authentication tests/);
  assert.doesNotMatch(globals, /data-route-leaving/);
});

test("workspace states are local, portable, bounded, and schema validated", async () => {
  const [store, stateTypes, vault, dashboard, health, middleware] = await Promise.all([
    readFile(new URL("../app/lib/workspace-state-store.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/workspace-state.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/components/WorkspaceStateVault.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/Dashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/health/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../proxy.ts", import.meta.url), "utf8"),
  ]);
  assert.match(store, /indexedDB\.open/);
  assert.match(store, /MAX_SAVED_WORKSPACE_STATES/);
  assert.match(store, /MAX_WORKSPACE_STATE_BYTES/);
  assert.match(stateTypes, /recursopus-project@3/);
  assert.match(stateTypes, /rlm-agent-observatory-project@2/);
  assert.match(stateTypes, /prime-observe-project@2/);
  assert.match(stateTypes, /recursopus-project-file@1/);
  assert.match(stateTypes, /rlm-agent-observatory-project-file@1/);
  assert.match(stateTypes, /run: RunViewState/);
  assert.match(stateTypes, /knowledge: KnowledgeViewState/);
  assert.match(vault, /IMPORT PROJECT/);
  assert.match(vault, /CONFIRM DELETE/);
  assert.match(vault, /\.recursopus\.json/);
  assert.match(vault, /\.rlmobservatory\.json/);
  assert.doesNotMatch(vault, /fetch\("\/api\/states/);
  assert.match(dashboard, /SAVED REPLAY/);
  assert.match(dashboard, /UNLOAD PROJECT/);
  assert.match(dashboard, /token\|secret\|key\|auth\|credential/);
  assert.match(health, /browser-indexeddb/);
  assert.match(middleware, /Content-Security-Policy/);
  assert.match(middleware, /X-Frame-Options/);
});
