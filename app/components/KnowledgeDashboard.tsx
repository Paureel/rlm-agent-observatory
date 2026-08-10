"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

import { createKnowledgeWorkbook } from "../lib/knowledge-export";
import { type KnowledgeType } from "../lib/run-knowledge";
import styles from "./KnowledgeDashboard.module.css";
import RlmAgentObservatoryBrand from "./RlmAgentObservatoryBrand";
import { useUnifiedProject } from "./UnifiedProjectContext";
import WorkspaceStateVault from "./WorkspaceStateVault";

const typeOrder: KnowledgeType[] = ["Memory", "Skill", "Prompt Note", "Refinement"];

const typeMeta: Record<KnowledgeType, { plural: string; short: string; glyph: string; className: string; description: string }> = {
  Memory: { plural: "Memories", short: "MEM", glyph: "M", className: "memory", description: "Decisions and durable facts" },
  Skill: { plural: "Skills", short: "SKL", glyph: "</>", className: "skill", description: "Reusable routines" },
  "Prompt Note": { plural: "Prompt Notes", short: "PMT", glyph: "···", className: "prompt", description: "Instructions and reminders" },
  Refinement: { plural: "Refinements", short: "REF", glyph: "↻", className: "refinement", description: "Promotions and lineage" },
};

const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

function restoredType(value: string): KnowledgeType | "All" {
  return value === "All" || typeOrder.includes(value as KnowledgeType) ? value as KnowledgeType | "All" : "All";
}

export function KnowledgeDashboard() {
  const {
    setActiveSurface,
    loadedProject,
    knowledgeItems: records,
    hasProject,
    publishKnowledgeUi,
    createProjectState,
    loadProject,
    unloadProject,
  } = useUnifiedProject();
  const [activeType, setActiveType] = useState<KnowledgeType | "All">("All");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [sortNewest, setSortNewest] = useState(true);
  const [exported, setExported] = useState(false);
  const [columnWidths, setColumnWidths] = useState({ type: 116, title: 250, source: 178 });
  const restoredProjectRef = useRef<string | null>(null);
  const resizeState = useRef<{ key: keyof typeof columnWidths; pointerId: number; startX: number; startWidth: number; minimum: number; maximum: number } | null>(null);

  const counts = useMemo(() => Object.fromEntries(
    typeOrder.map((type) => [type, records.filter((item) => item.type === type).length]),
  ) as Record<KnowledgeType, number>, [records]);
  const filteredItems = useMemo(() => {
    const term = query.trim().toLowerCase();
    return records
      .filter((item) => activeType === "All" || item.type === activeType)
      .filter((item) => !term || [item.title, item.sourceAgent, item.sourceRun, item.trigger, item.outcome, item.content, item.tags.join(" ")].join(" ").toLowerCase().includes(term))
      .sort((left, right) => (sortNewest ? -1 : 1) * left.updatedAt.localeCompare(right.updatedAt));
  }, [activeType, query, records, sortNewest]);
  const selected = filteredItems.find((item) => item.id === selectedId) ?? filteredItems[0] ?? records[0] ?? null;
  const sourceRun = records[0]?.sourceRun ?? loadedProject?.payload.run.source.rootSessionId ?? "No run loaded";

  useEffect(() => {
    publishKnowledgeUi({ selectedId, activeType, query, sortNewest, columnWidths });
  }, [activeType, columnWidths, publishKnowledgeUi, query, selectedId, sortNewest]);

  useEffect(() => {
    if (!loadedProject) {
      if (!restoredProjectRef.current) return;
      restoredProjectRef.current = null;
      const timer = window.setTimeout(() => {
        setSelectedId("");
        setActiveType("All");
        setQuery("");
        setSortNewest(true);
        setColumnWidths({ type: 116, title: 250, source: 178 });
      }, 0);
      return () => window.clearTimeout(timer);
    }
    restoredProjectRef.current = loadedProject.id;
    const ui = loadedProject.payload.knowledge.ui;
    const timer = window.setTimeout(() => {
      setSelectedId(ui.selectedId);
      setActiveType(restoredType(ui.activeType));
      setQuery(ui.query);
      setSortNewest(ui.sortNewest);
      setColumnWidths(ui.columnWidths);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadedProject]);

  const exportAll = () => {
    if (records.length === 0) return;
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
    setSelectedId(first?.id ?? "");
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

  return (
    <div className={styles.shell}>
      <header className={styles.topbar}>
        <RlmAgentObservatoryBrand />
        <div className={styles.metrics} aria-label="Knowledge counts">
          <div><b>{records.length}</b><span>TOTAL</span></div>
          {typeOrder.map((type) => <div key={type}><b>{counts[type]}</b><span>{typeMeta[type].short}</span></div>)}
        </div>
        <div className={styles.knowledgeActions}>
          <WorkspaceStateVault
            createState={createProjectState}
            onLoad={loadProject}
            canSave={hasProject}
            saveDisabledReason="Connect live telemetry or load a project before saving."
            triggerClassName={styles.stateButton}
          />
          <button className={styles.exportButton} onClick={exportAll} disabled={records.length === 0} aria-live="polite"><span>XLSX</span>{exported ? "EXPORTED" : "EXPORT TO EXCEL"}</button>
        </div>
      </header>

      <nav className={styles.rail} aria-label="Dashboard tabs">
        <div>
          <button onClick={() => setActiveSurface("overview")} aria-label="Run overview"><span>OV</span></button>
          <button className={styles.railActive} aria-label="Knowledge" aria-current="page"><span>KN</span></button>
        </div>
      </nav>

      <main className={styles.main}>
        <section className={styles.heroHeader}>
          <div><p>SOURCE: PRIME AGENT / RUN KNOWLEDGE</p><h1>Knowledge</h1><span>Durable evidence learned by the active or restored run.</span></div>
          <div className={`${styles.syncState} ${!hasProject ? styles.syncStateEmpty : ""}`}><i /><span>{loadedProject ? "PROJECT RESTORED" : hasProject ? "RUN LINKED" : "NO PROJECT"}</span><b>{loadedProject?.name ?? sourceRun}</b>{loadedProject && <button onClick={unloadProject}>UNLOAD</button>}</div>
        </section>

        <section className={styles.graphPanel} aria-label="Circular learned knowledge visualization">
          <div className={styles.panelLabel}><span>01</span><b>KNOWLEDGE MAP</b></div>
          {hasProject ? (
            <div className={styles.graph}>
              <svg className={styles.connections} aria-hidden="true" preserveAspectRatio="none">
                <line className={styles.lineMemory} x1="50%" y1="46%" x2="22%" y2="27%" />
                <line className={styles.lineSkill} x1="50%" y1="46%" x2="78%" y2="27%" />
                <line className={styles.linePrompt} x1="50%" y1="46%" x2="24%" y2="72%" />
                <line className={styles.lineRefinement} x1="50%" y1="46%" x2="76%" y2="72%" />
              </svg>
              <button className={styles.centerNode} onClick={() => selectType("All")} aria-pressed={activeType === "All"}>
                <svg className={styles.knowledgeIcon} viewBox="0 0 48 48" aria-hidden="true">
                  <path d="M24 14.5v-6M14.6 19.8 9.4 17M33.4 19.8l5.2-2.8M15 29l-5 3.1M33 29l5 3.1M24 33.5v6" />
                  <circle cx="24" cy="24" r="9.5" />
                  <circle cx="24" cy="7" r="2.5" />
                  <circle cx="7.5" cy="16" r="2.5" />
                  <circle cx="40.5" cy="16" r="2.5" />
                  <circle cx="7.5" cy="33" r="2.5" />
                  <circle cx="40.5" cy="33" r="2.5" />
                  <circle cx="24" cy="41" r="2.5" />
                  <path className={styles.knowledgeGlyph} d="M19.2 24.1h9.6M24 19.3v9.6M20.6 20.7l6.8 6.8M27.4 20.7l-6.8 6.8" />
                </svg>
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
          ) : (
            <div className={styles.projectEmpty}><i /><b>NO PROJECT KNOWLEDGE LOADED</b><span>Load a saved project or attach live telemetry in OV. Its run and knowledge will appear together.</span><button onClick={() => setActiveSurface("overview")}>GO TO RUN OVERVIEW</button></div>
          )}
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
                    className={item.id === selected?.id ? styles.rowSelected : ""}
                    onClick={() => setSelectedId(item.id)}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setSelectedId(item.id); }}
                    tabIndex={0}
                    aria-selected={item.id === selected?.id}
                  >
                    <td><span className={`${styles.typeMark} ${styles[typeMeta[item.type].className]}`}>{typeMeta[item.type].glyph}</span>{item.type}</td>
                    <td><b>{item.title}</b><small>{item.tags.slice(0, 2).join(" · ")}</small></td>
                    <td>{item.sourceAgent}</td><td>{item.trigger}</td><td>{item.outcome}</td><td><time dateTime={item.updatedAt}>{timeFormatter.format(new Date(item.updatedAt))}</time></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredItems.length === 0 && <div className={styles.emptyState}><b>{hasProject ? "NO MATCHING RUN KNOWLEDGE" : "NO PROJECT LOADED"}</b><span>{hasProject ? "Change the filter or search phrase." : "Run knowledge is cleared together with its run."}</span></div>}
          </div>
          <footer><span>Showing {filteredItems.length} of {records.length} items</span><span>{sourceRun} · UTC</span></footer>
        </section>

        <section className={styles.timelinePanel} aria-label="Knowledge timeline">
          <div className={styles.timelineHeader}><div><span>02</span><b>KNOWLEDGE TIMELINE</b>{hasProject && <em><i /> LINKED</em>}</div><button onClick={() => selectType("All")}>VIEW ALL EVENTS →</button></div>
          <div className={styles.timeline}>
            {records.slice(0, 6).map((item, index) => (
              <button key={item.id} onClick={() => { setActiveType("All"); setSelectedId(item.id); }} className={item.id === selected?.id ? styles.timelineSelected : ""}>
                <span className={`${styles.timelineOrb} ${styles[typeMeta[item.type].className]}`}>{typeMeta[item.type].glyph}</span>
                <div><time>{timeFormatter.format(new Date(item.updatedAt))}</time><b>{item.type} {index === 0 ? "updated" : "recorded"}</b><small>{item.title}</small></div>
              </button>
            ))}
            {records.length === 0 && <div className={styles.timelineEmpty}>No run-linked knowledge events</div>}
          </div>
        </section>
      </main>

      <aside className={styles.inspector} aria-label="Knowledge inspector">
        {selected ? (
          <>
            <header><div><span>KNOWLEDGE INSPECTOR</span><i /> LINKED</div><b>{selected.title}</b><em className={styles[typeMeta[selected.type].className]}>{selected.type}</em></header>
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
              <section className={styles.lineageSection}><div className={styles.inspectorLabel}>RUN LINEAGE</div><div className={styles.lineage}><i /><span><b>{selected.sourceRun}</b><small>source run</small></span><i /><span><b>{selected.sourceAgent}</b><small>source agent</small></span><i /><span><b>{selected.version}</b><small>current version</small></span></div></section>
            </div>
            <footer><button onClick={() => navigator.clipboard?.writeText(selected.id)}>COPY KNOWLEDGE ID</button><button onClick={exportAll}>DOWNLOAD .XLSX</button></footer>
          </>
        ) : (
          <div className={styles.inspectorEmpty}><small>KNOWLEDGE INSPECTOR</small><i /><b>NO KNOWLEDGE SELECTED</b><span>The inspector is cleared whenever its run is not live or loaded.</span><button onClick={() => setActiveSurface("overview")}>OPEN RUN TAB</button></div>
        )}
      </aside>
    </div>
  );
}

export default KnowledgeDashboard;
