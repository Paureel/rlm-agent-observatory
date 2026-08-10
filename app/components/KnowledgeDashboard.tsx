"use client";

import Link from "next/link";
import { useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

import { createKnowledgeWorkbook } from "../lib/knowledge-export";
import { WORKSPACE_STATE_SCHEMA, type KnowledgeWorkspaceState, type LoadedWorkspaceState } from "../lib/workspace-state";
import styles from "./KnowledgeDashboard.module.css";
import WorkspaceStateVault from "./WorkspaceStateVault";
import RouteTransitionLink from "./RouteTransitionLink";

type KnowledgeType = "Memory" | "Skill" | "Prompt Note" | "Subagent" | "Refinement";

interface KnowledgeItem {
  id: string;
  type: KnowledgeType;
  title: string;
  sourceAgent: string;
  sourceRun: string;
  trigger: string;
  outcome: string;
  content: string;
  tags: string[];
  version: string;
  updatedAt: string;
}

const knowledgeItems: KnowledgeItem[] = [
  {
    id: "mem-auth-retry",
    type: "Memory",
    title: "Retry flaky authentication tests 3×",
    sourceAgent: "Auth Service Refactor",
    sourceRun: "run_326 · 00:12:43",
    trigger: "Rate-limit failures in the authentication suite",
    outcome: "CI stabilized with 92% fewer transient failures",
    content: "When authentication tests fail because of rate limiting or a transient network fault, retry up to three times with exponential backoff: 500 ms, 1 s, then 2 s. Never retry invalid credentials or permanent 4xx responses other than 429.",
    tags: ["testing", "retry", "auth", "stability"],
    version: "v3",
    updatedAt: "2026-08-10T08:11:00.000Z",
  },
  {
    id: "skill-retry-helper",
    type: "Skill",
    title: "retry_flaky_test helper",
    sourceAgent: "QA Agent Overhaul",
    sourceRun: "run_325 · 00:18:09",
    trigger: "Same retry pattern appeared in four runs",
    outcome: "Reusable test helper adopted across five suites",
    content: "Wrap a test callback with bounded exponential retry, preserve the first and final errors, and emit one structured attempt event per retry. The helper accepts a classifier so callers can distinguish transient failures from deterministic assertions.",
    tags: ["testing", "helper", "automation"],
    version: "v1",
    updatedAt: "2026-08-10T07:47:00.000Z",
  },
  {
    id: "prompt-edge-cases",
    type: "Prompt Note",
    title: "Check middleware edge cases before patching",
    sourceAgent: "Endpoint Modernization",
    sourceRun: "run_324 · 00:09:32",
    trigger: "Regression found at an unauthenticated route boundary",
    outcome: "Preflight checklist prevented a second regression",
    content: "Before changing shared middleware, enumerate public routes, preflight requests, streaming responses, expired sessions, missing headers, and downstream redirects. State which cases are intentionally unchanged before proposing the patch.",
    tags: ["prompt", "middleware", "regression"],
    version: "v2",
    updatedAt: "2026-08-10T07:32:00.000Z",
  },
  {
    id: "subagent-auth-reviewer",
    type: "Subagent",
    title: "Authentication reviewer",
    sourceAgent: "Prime Architect",
    sourceRun: "run_323 · 00:06:18",
    trigger: "Security-sensitive changes needed focused review",
    outcome: "Authorization defects surfaced before integration",
    content: "A specialist reviewer for authentication and authorization changes. It traces trust boundaries, session lifecycle, tenant isolation, credential handling, and downgrade paths, then returns only concrete findings with evidence and severity.",
    tags: ["subagent", "security", "review"],
    version: "v1",
    updatedAt: "2026-08-09T22:18:00.000Z",
  },
  {
    id: "refine-promote-retry",
    type: "Refinement",
    title: "Promote stable retry pattern to a skill",
    sourceAgent: "Knowledge Curator",
    sourceRun: "run_322 · 00:04:02",
    trigger: "Pattern repeated successfully across four runs",
    outcome: "Memory consolidated into a reusable skill",
    content: "The original retry memory was narrowed to transient failures, parameterized, and promoted to a callable skill. The refinement preserves the source evidence and supersedes two older prompt notes without deleting their history.",
    tags: ["refinement", "promotion", "lineage"],
    version: "v4",
    updatedAt: "2026-08-09T21:42:00.000Z",
  },
  {
    id: "mem-schema-order",
    type: "Memory",
    title: "Validate schema compatibility before rollout",
    sourceAgent: "Protocol Validator",
    sourceRun: "run_321 · 00:21:17",
    trigger: "Consumer started before its schema migration landed",
    outcome: "Deploy order made deterministic",
    content: "For protocol changes, validate producer and consumer schema revisions before rollout. Migrate readers first, preserve additive compatibility for one release, and record the exact schema identifier in the run evidence.",
    tags: ["schema", "protocol", "deployment"],
    version: "v2",
    updatedAt: "2026-08-09T20:55:00.000Z",
  },
  {
    id: "skill-contract-matrix",
    type: "Skill",
    title: "contract_compatibility_matrix",
    sourceAgent: "API Layer Overhaul",
    sourceRun: "run_320 · 00:16:44",
    trigger: "Three services used different protocol revisions",
    outcome: "Compatibility failures reproduced before merge",
    content: "Build a producer-by-consumer matrix from declared schema revisions, exercise forward and backward compatibility, and return a compact failure table linked to the exact fixture and assertion.",
    tags: ["api", "schema", "test-matrix"],
    version: "v2",
    updatedAt: "2026-08-09T19:26:00.000Z",
  },
  {
    id: "prompt-source-honesty",
    type: "Prompt Note",
    title: "Separate emitted facts from inferred state",
    sourceAgent: "Observability Enhancements",
    sourceRun: "run_319 · 00:13:52",
    trigger: "Dashboard implied latency that the daemon did not emit",
    outcome: "Unknown and derived values became explicit",
    content: "Label every field as emitted, derived, or unavailable. Do not convert missing telemetry into zero. When a view uses cumulative data during historical replay, label it as the latest reported value rather than historical state.",
    tags: ["observability", "provenance", "prompt"],
    version: "v3",
    updatedAt: "2026-08-09T18:14:00.000Z",
  },
  {
    id: "refine-evidence-link",
    type: "Refinement",
    title: "Link every activity row to one exact span",
    sourceAgent: "Trace Correlator",
    sourceRun: "run_318 · 00:27:09",
    trigger: "Filtered activity shifted a selected timestamp",
    outcome: "Causal replay remained stable under filtering",
    content: "Activity selection now stores the stable timeline event identifier instead of a display index. Filters can reorder or remove rows without changing the selected timestamp, source span, or inspector evidence.",
    tags: ["trace", "causality", "timeline"],
    version: "v5",
    updatedAt: "2026-08-09T17:03:00.000Z",
  },
  {
    id: "subagent-load-critic",
    type: "Subagent",
    title: "Real-load visual critic",
    sourceAgent: "Prime Architect",
    sourceRun: "run_317 · 00:31:26",
    trigger: "Builder summaries concealed interaction defects",
    outcome: "Independent running-output review became a release gate",
    content: "A fresh-context critic that operates the actual dashboard, compares it blindly with the reference and Datadog, identifies exactly one largest gap, and withholds approval until the running product passes.",
    tags: ["subagent", "critic", "quality-gate"],
    version: "v2",
    updatedAt: "2026-08-09T15:48:00.000Z",
  },
  {
    id: "mem-loopback-only",
    type: "Memory",
    title: "Keep observer telemetry on loopback",
    sourceAgent: "Daemon Bridge",
    sourceRun: "run_316 · 00:14:30",
    trigger: "Live agent telemetry included sensitive execution context",
    outcome: "Read-only feed constrained to the local machine",
    content: "Bind the observer bridge to 127.0.0.1, require a high-entropy stream token, allow only the dashboard origin, and redact prompts, reasoning, paths, tool inputs, tool outputs, and raw daemon identities by default.",
    tags: ["security", "telemetry", "loopback"],
    version: "v4",
    updatedAt: "2026-08-09T14:20:00.000Z",
  },
  {
    id: "skill-cursor-replay",
    type: "Skill",
    title: "synchronized_causal_replay",
    sourceAgent: "Execution Timeline",
    sourceRun: "run_315 · 00:19:08",
    trigger: "Topology and inspector stayed live while timeline was historical",
    outcome: "All investigation panes share one cursor",
    content: "Project topology state, timeline status, activity cutoff, evidence, and inspector mode from one investigation timestamp. Hide future exact-time events and mark cumulative metrics that cannot be replayed.",
    tags: ["timeline", "replay", "observability"],
    version: "v2",
    updatedAt: "2026-08-09T13:05:00.000Z",
  },
  {
    id: "prompt-single-gap",
    type: "Prompt Note",
    title: "Return one largest quality gap",
    sourceAgent: "Review Orchestrator",
    sourceRun: "run_314 · 00:08:51",
    trigger: "Long reviews produced diffuse, unactionable feedback",
    outcome: "Each improvement loop gained a clear next action",
    content: "When a product loses a blind comparison, name exactly one highest-impact gap. Include observable evidence, the affected workflow, and the condition that will prove the fix in the running output.",
    tags: ["prompt", "review", "iteration"],
    version: "v1",
    updatedAt: "2026-08-09T12:22:00.000Z",
  },
  {
    id: "refine-backpressure",
    type: "Refinement",
    title: "Treat SSE backpressure as accepted buffering",
    sourceAgent: "Daemon Bridge",
    sourceRun: "run_313 · 00:11:36",
    trigger: "Healthy browsers disconnected on large snapshots",
    outcome: "Live stream remained stable at zero recoveries",
    content: "A false write return means Node accepted the bytes but reached its high-water mark. Bound actual queued bytes and let the transport drain instead of treating normal backpressure as a broken client.",
    tags: ["sse", "backpressure", "reliability"],
    version: "v2",
    updatedAt: "2026-08-09T11:41:00.000Z",
  },
  {
    id: "mem-circular-fanout",
    type: "Memory",
    title: "Fan recursive agents around the root",
    sourceAgent: "Topology Layout",
    sourceRun: "run_312 · 00:24:15",
    trigger: "One-direction trees wasted horizontal space",
    outcome: "Five layers remained legible at operational density",
    content: "Distribute child branches around the full circumference of the root. Reserve label space, highlight the selected ancestry path, and adapt radial extent to the viewport aspect ratio rather than forcing a one-direction tree.",
    tags: ["topology", "layout", "fanout"],
    version: "v3",
    updatedAt: "2026-08-09T10:10:00.000Z",
  },
];

const typeOrder: KnowledgeType[] = ["Memory", "Skill", "Prompt Note", "Subagent", "Refinement"];

const typeMeta: Record<KnowledgeType, { plural: string; short: string; glyph: string; className: string; description: string }> = {
  Memory: { plural: "Memories", short: "MEM", glyph: "M", className: "memory", description: "Decisions and durable facts" },
  Skill: { plural: "Skills", short: "SKL", glyph: "</>", className: "skill", description: "Reusable routines" },
  "Prompt Note": { plural: "Prompt Notes", short: "PMT", glyph: "···", className: "prompt", description: "Instructions and reminders" },
  Subagent: { plural: "Subagents", short: "AGT", glyph: "◎", className: "subagent", description: "Specialized collaborators" },
  Refinement: { plural: "Refinements", short: "REF", glyph: "↻", className: "refinement", description: "Promotions and lineage" },
};

const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

function isKnowledgeItem(value: unknown): value is KnowledgeItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string"
    && typeOrder.includes(item.type as KnowledgeType)
    && typeof item.title === "string"
    && typeof item.sourceAgent === "string"
    && typeof item.sourceRun === "string"
    && typeof item.trigger === "string"
    && typeof item.outcome === "string"
    && typeof item.content === "string"
    && Array.isArray(item.tags)
    && item.tags.every((tag) => typeof tag === "string")
    && typeof item.version === "string"
    && typeof item.updatedAt === "string";
}

export function KnowledgeDashboard() {
  const [records, setRecords] = useState<KnowledgeItem[]>(knowledgeItems);
  const [activeType, setActiveType] = useState<KnowledgeType | "All">("All");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(knowledgeItems[0].id);
  const [sortNewest, setSortNewest] = useState(true);
  const [exported, setExported] = useState(false);
  const [loadedStateName, setLoadedStateName] = useState<string | null>(null);
  const [columnWidths, setColumnWidths] = useState({ type: 116, title: 250, source: 178 });
  const resizeState = useRef<{ key: keyof typeof columnWidths; pointerId: number; startX: number; startWidth: number; minimum: number; maximum: number } | null>(null);

  const counts = useMemo(() => Object.fromEntries(typeOrder.map((type) => [type, records.filter((item) => item.type === type).length])) as Record<KnowledgeType, number>, [records]);
  const filteredItems = useMemo(() => {
    const term = query.trim().toLowerCase();
    return records
      .filter((item) => activeType === "All" || item.type === activeType)
      .filter((item) => !term || [item.title, item.sourceAgent, item.sourceRun, item.trigger, item.outcome, item.content, item.tags.join(" ")].join(" ").toLowerCase().includes(term))
      .sort((left, right) => (sortNewest ? -1 : 1) * left.updatedAt.localeCompare(right.updatedAt));
  }, [activeType, query, records, sortNewest]);
  const selected = filteredItems.find((item) => item.id === selectedId) ?? filteredItems[0] ?? records[0] ?? knowledgeItems[0];

  const exportAll = () => {
    const workbook = createKnowledgeWorkbook(records);
    const blob = new Blob([workbook], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `prime-agent-knowledge-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    setExported(true);
    window.setTimeout(() => setExported(false), 2_000);
  };

  const selectType = (type: KnowledgeType | "All") => {
    setActiveType(type);
    const first = type === "All" ? records[0] : records.find((item) => item.type === type);
    if (first) setSelectedId(first.id);
  };

  const beginColumnResize = (
    key: keyof typeof columnWidths,
    minimum: number,
    maximum: number,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeState.current = { key, pointerId: event.pointerId, startX: event.clientX, startWidth: columnWidths[key], minimum, maximum };
  };

  const moveColumnResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const state = resizeState.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const nextWidth = Math.min(state.maximum, Math.max(state.minimum, state.startWidth + event.clientX - state.startX));
    setColumnWidths((current) => ({ ...current, [state.key]: Math.round(nextWidth) }));
  };

  const endColumnResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (resizeState.current?.pointerId !== event.pointerId) return;
    resizeState.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const columnStyle = {
    "--type-column": `${columnWidths.type}px`,
    "--title-column": `${columnWidths.title}px`,
    "--source-column": `${columnWidths.source}px`,
  } as CSSProperties;

  const createWorkspaceState = (): KnowledgeWorkspaceState => ({
    schema: WORKSPACE_STATE_SCHEMA,
    kind: "knowledge",
    capturedAt: new Date().toISOString(),
    source: { mode: "knowledge" },
    items: records,
    ui: { selectedId, activeType, query, sortNewest, columnWidths },
  });

  const loadWorkspaceState = (state: LoadedWorkspaceState) => {
    if (state.payload.kind !== "knowledge") return;
    const restoredItems = state.payload.items.filter(isKnowledgeItem);
    if (restoredItems.length === 0) return;
    const restoredType = state.payload.ui.activeType;
    setRecords(restoredItems);
    setSelectedId(state.payload.ui.selectedId);
    setActiveType(restoredType === "All" || typeOrder.includes(restoredType as KnowledgeType) ? restoredType as KnowledgeType | "All" : "All");
    setQuery(state.payload.ui.query);
    setSortNewest(state.payload.ui.sortNewest);
    setColumnWidths(state.payload.ui.columnWidths);
    setLoadedStateName(state.name);
  };

  return (
    <div className={styles.shell}>
      <header className={styles.topbar}>
        <Link className={styles.brand} href="/" aria-label="Prime Observe home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/prime-butterfly.svg" alt="" />
          <b>PRIME</b><span>/ OBSERVE</span>
        </Link>
        <div className={styles.metrics} aria-label="Knowledge counts">
          <div><b>{records.length}</b><span>TOTAL</span></div>
          {typeOrder.map((type) => <div key={type}><b>{counts[type]}</b><span>{typeMeta[type].short}</span></div>)}
        </div>
        <div className={styles.knowledgeActions}>
          <WorkspaceStateVault kind="knowledge" createState={createWorkspaceState} onLoad={loadWorkspaceState} triggerClassName={styles.stateButton} />
          <button className={styles.exportButton} onClick={exportAll} aria-live="polite"><span>XLSX</span>{exported ? "EXPORTED" : "EXPORT TO EXCEL"}</button>
        </div>
      </header>

      <nav className={styles.rail} aria-label="Dashboard sections">
        <div>
          <RouteTransitionLink href="/" aria-label="Live runs"><span>OV</span></RouteTransitionLink>
          <Link className={styles.railActive} href="/knowledge" aria-label="Knowledge"><span>KN</span></Link>
        </div>
      </nav>

      <main className={styles.main}>
        <section className={styles.heroHeader}>
          <div><p>PRIME AGENT / DURABLE STATE</p><h1>Knowledge</h1><span>What the workspace learned, where it came from, and what changed.</span></div>
          <div className={styles.syncState}><i /><span>{loadedStateName ? "STATE RESTORED" : "INDEX LIVE"}</span><b>{loadedStateName ?? `${records.length} records · just now`}</b></div>
        </section>

        <section className={styles.graphPanel} aria-label="Circular learned knowledge visualization">
          <div className={styles.panelLabel}><span>01</span><b>KNOWLEDGE MAP</b></div>
          <div className={styles.graph}>
            <svg className={styles.connections} aria-hidden="true" preserveAspectRatio="none">
              <line className={styles.lineMemory} x1="50%" y1="46%" x2="20%" y2="25%" />
              <line className={styles.lineSkill} x1="50%" y1="46%" x2="80%" y2="25%" />
              <line className={styles.linePrompt} x1="50%" y1="46%" x2="18%" y2="70%" />
              <line className={styles.lineSubagent} x1="50%" y1="46%" x2="82%" y2="70%" />
              <line className={styles.lineRefinement} x1="50%" y1="46%" x2="50%" y2="88%" />
            </svg>
            <button className={styles.centerNode} onClick={() => selectType("All")} aria-pressed={activeType === "All"}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/prime-butterfly.svg" alt="" />
              <b>LEARNED<br />KNOWLEDGE</b><span>{records.length} items</span>
            </button>
            {typeOrder.map((type) => (
              <button
                key={type}
                className={`${styles.categoryNode} ${styles[typeMeta[type].className]} ${activeType === type ? styles.categorySelected : ""}`}
                onClick={() => selectType(type)}
                aria-pressed={activeType === type}
              >
                <span>{typeMeta[type].glyph}</span><b>{typeMeta[type].plural}</b><small>{counts[type]} · {typeMeta[type].description}</small>
              </button>
            ))}
          </div>
        </section>

        <section className={styles.registryPanel}>
          <div className={styles.registryControls}>
            <div className={styles.filters} aria-label="Knowledge type filters">
              <button className={activeType === "All" ? styles.filterActive : ""} onClick={() => selectType("All")}>ALL <span>{records.length}</span></button>
              {typeOrder.map((type) => <button key={type} className={activeType === type ? styles.filterActive : ""} onClick={() => selectType(type)}>{typeMeta[type].plural.toUpperCase()} <span>{counts[type]}</span></button>)}
            </div>
            <label className={styles.search}><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search title, source, trigger, tag…" aria-label="Search knowledge" /><kbd>⌘ K</kbd></label>
          </div>
          <div className={styles.tableWrap}>
            <table style={columnStyle}>
              <thead><tr>
                <th>TYPE<button className={styles.resizeHandle} aria-label="Resize Type column" onPointerDown={(event) => beginColumnResize("type", 78, 220, event)} onPointerMove={moveColumnResize} onPointerUp={endColumnResize} onPointerCancel={endColumnResize} /></th>
                <th>TITLE<button className={styles.resizeHandle} aria-label="Resize Title column" onPointerDown={(event) => beginColumnResize("title", 140, 480, event)} onPointerMove={moveColumnResize} onPointerUp={endColumnResize} onPointerCancel={endColumnResize} /></th>
                <th>SOURCE AGENT<button className={styles.resizeHandle} aria-label="Resize Source Agent column" onPointerDown={(event) => beginColumnResize("source", 112, 360, event)} onPointerMove={moveColumnResize} onPointerUp={endColumnResize} onPointerCancel={endColumnResize} /></th>
                <th>TRIGGER</th><th>OUTCOME</th><th><button onClick={() => setSortNewest((value) => !value)}>UPDATED {sortNewest ? "↓" : "↑"}</button></th>
              </tr></thead>
              <tbody>
                {filteredItems.map((item) => (
                  <tr
                    key={item.id}
                    className={item.id === selected.id ? styles.rowSelected : ""}
                    onClick={() => setSelectedId(item.id)}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setSelectedId(item.id); }}
                    tabIndex={0}
                    aria-selected={item.id === selected.id}
                  >
                    <td><span className={`${styles.typeMark} ${styles[typeMeta[item.type].className]}`}>{typeMeta[item.type].glyph}</span>{item.type}</td>
                    <td><b>{item.title}</b><small>{item.tags.slice(0, 2).join(" · ")}</small></td>
                    <td>{item.sourceAgent}</td><td>{item.trigger}</td><td>{item.outcome}</td><td><time dateTime={item.updatedAt}>{timeFormatter.format(new Date(item.updatedAt))}</time></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredItems.length === 0 && <div className={styles.emptyState}><b>NO MATCHING KNOWLEDGE</b><span>Change the filter or search phrase.</span></div>}
          </div>
          <footer><span>Showing {filteredItems.length} of {records.length} items</span><span>Durable state vault · UTC</span></footer>
        </section>

        <section className={styles.timelinePanel} aria-label="Knowledge timeline">
          <div className={styles.timelineHeader}><div><span>02</span><b>KNOWLEDGE TIMELINE</b><em><i /> LIVE</em></div><button onClick={() => selectType("All")}>VIEW ALL EVENTS →</button></div>
          <div className={styles.timeline}>
            {records.slice(0, 6).map((item, index) => (
              <button key={item.id} onClick={() => { setActiveType("All"); setSelectedId(item.id); }} className={item.id === selected.id ? styles.timelineSelected : ""}>
                <span className={`${styles.timelineOrb} ${styles[typeMeta[item.type].className]}`}>{typeMeta[item.type].glyph}</span>
                <div><time>{timeFormatter.format(new Date(item.updatedAt))}</time><b>{item.type} {index === 0 ? "updated" : "recorded"}</b><small>{item.title}</small></div>
              </button>
            ))}
          </div>
        </section>
      </main>

      <aside className={styles.inspector} aria-label="Knowledge inspector">
        <header><div><span>KNOWLEDGE INSPECTOR</span><i /> LIVE</div><b>{selected.title}</b><em className={styles[typeMeta[selected.type].className]}>{selected.type}</em></header>
        <div className={styles.inspectorScroll}>
          <section className={styles.provenance}>
            <div><span>SOURCE AGENT</span><b>{selected.sourceAgent}</b></div>
            <div><span>SOURCE RUN</span><b>{selected.sourceRun}</b></div>
            <div><span>TRIGGER</span><b>{selected.trigger}</b></div>
            <div><span>OUTCOME</span><b>{selected.outcome}</b></div>
            <div><span>VERSION</span><b>{selected.version}</b></div>
            <div><span>UPDATED</span><b>{timeFormatter.format(new Date(selected.updatedAt))} UTC</b></div>
          </section>
          <section className={styles.contentSection}><div className={styles.inspectorLabel}>CONTENT</div><p>{selected.content}</p></section>
          <section className={styles.tagsSection}><div className={styles.inspectorLabel}>TAGS <em>{selected.tags.length}</em></div><div>{selected.tags.map((tag) => <button key={tag} onClick={() => setQuery(tag)}>{tag}</button>)}</div></section>
          <section className={styles.lineageSection}><div className={styles.inspectorLabel}>LINEAGE</div><div className={styles.lineage}><i /><span><b>{selected.sourceRun.split(" · ")[0]}</b><small>source run</small></span><i /><span><b>{selected.sourceAgent}</b><small>source agent</small></span><i /><span><b>{selected.version}</b><small>current version</small></span></div></section>
        </div>
        <footer><button onClick={() => navigator.clipboard?.writeText(selected.id)}>COPY KNOWLEDGE ID</button><button onClick={exportAll}>DOWNLOAD .XLSX</button></footer>
      </aside>
    </div>
  );
}

export default KnowledgeDashboard;
