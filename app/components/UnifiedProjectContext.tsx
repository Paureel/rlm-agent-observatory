"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

import type { KnowledgeItem } from "../lib/run-knowledge";
import { WORKSPACE_STATE_SCHEMA, type KnowledgeViewState, type LoadedWorkspaceState, type RunViewState, type WorkspaceProjectState } from "../lib/workspace-state";

export type AppSurface = "overview" | "knowledge";

interface UnifiedProjectContextValue {
  activeSurface: AppSurface;
  setActiveSurface: (surface: AppSurface) => void;
  loadedProject: LoadedWorkspaceState | null;
  knowledgeItems: KnowledgeItem[];
  hasProject: boolean;
  publishLiveProject: (run: RunViewState | null, knowledge: KnowledgeItem[]) => void;
  publishRunUi: (ui: RunViewState["ui"]) => void;
  publishKnowledgeUi: (ui: KnowledgeViewState["ui"]) => void;
  createProjectState: () => WorkspaceProjectState;
  loadProject: (state: LoadedWorkspaceState) => void;
  unloadProject: () => void;
}

const UnifiedProjectContext = createContext<UnifiedProjectContextValue | null>(null);

const defaultKnowledgeUi: KnowledgeViewState["ui"] = {
  selectedId: "",
  activeType: "All",
  query: "",
  sortNewest: true,
  columnWidths: { type: 116, title: 250, source: 178 },
};

function visibleKnowledge(items: readonly KnowledgeItem[]): KnowledgeItem[] {
  // Older saved projects may contain the retired Subagent registry category.
  return items.filter((item) => (item.type as string) !== "Subagent");
}

export function UnifiedProjectProvider({ children, initialSurface = "overview" }: { children: ReactNode; initialSurface?: AppSurface }) {
  const [activeSurface, setActiveSurfaceState] = useState<AppSurface>(initialSurface);
  const [loadedProject, setLoadedProject] = useState<LoadedWorkspaceState | null>(null);
  const [liveKnowledge, setLiveKnowledge] = useState<KnowledgeItem[]>([]);
  const [hasLiveProject, setHasLiveProject] = useState(false);
  const liveRunRef = useRef<RunViewState | null>(null);
  const runUiRef = useRef<RunViewState["ui"] | null>(null);
  const liveKnowledgeFingerprint = useRef("");
  const knowledgeUiRef = useRef(defaultKnowledgeUi);

  const setActiveSurface = useCallback((surface: AppSurface) => {
    setActiveSurfaceState(surface);
    const url = new URL(window.location.href);
    if (surface === "knowledge") url.searchParams.set("tab", "knowledge");
    else url.searchParams.delete("tab");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const publishLiveProject = useCallback((run: RunViewState | null, knowledge: KnowledgeItem[]) => {
    liveRunRef.current = run;
    if (run) runUiRef.current = run.ui;
    setHasLiveProject(run !== null);
    const fingerprint = JSON.stringify(knowledge);
    if (fingerprint !== liveKnowledgeFingerprint.current) {
      liveKnowledgeFingerprint.current = fingerprint;
      setLiveKnowledge(knowledge);
    }
  }, []);

  const publishRunUi = useCallback((ui: RunViewState["ui"]) => {
    runUiRef.current = ui;
  }, []);

  const publishKnowledgeUi = useCallback((ui: KnowledgeViewState["ui"]) => {
    knowledgeUiRef.current = ui;
  }, []);

  const knowledgeItems = visibleKnowledge(loadedProject?.payload.knowledge.items ?? liveKnowledge);
  const hasProject = loadedProject !== null || hasLiveProject;

  const createProjectState = useCallback((): WorkspaceProjectState => {
    const projectRun = loadedProject?.payload.run ?? liveRunRef.current;
    if (!projectRun) throw new Error("No live run or loaded project is available to save.");
    const run = { ...projectRun, ui: runUiRef.current ?? projectRun.ui };
    return {
      schema: WORKSPACE_STATE_SCHEMA,
      kind: "run",
      capturedAt: new Date().toISOString(),
      run,
      knowledge: { items: visibleKnowledge(loadedProject?.payload.knowledge.items ?? liveKnowledge), ui: knowledgeUiRef.current },
      ui: { activeSurface },
    };
  }, [activeSurface, liveKnowledge, loadedProject]);

  const loadProject = useCallback((state: LoadedWorkspaceState) => {
    setLoadedProject(state);
    runUiRef.current = state.payload.run.ui;
    knowledgeUiRef.current = state.payload.knowledge.ui;
    setActiveSurface(state.payload.ui.activeSurface);
  }, [setActiveSurface]);

  const unloadProject = useCallback(() => {
    setLoadedProject(null);
  }, []);

  const value = useMemo<UnifiedProjectContextValue>(() => ({
    activeSurface,
    setActiveSurface,
    loadedProject,
    knowledgeItems,
    hasProject,
    publishLiveProject,
    publishRunUi,
    publishKnowledgeUi,
    createProjectState,
    loadProject,
    unloadProject,
  }), [activeSurface, createProjectState, hasProject, knowledgeItems, loadProject, loadedProject, publishKnowledgeUi, publishLiveProject, publishRunUi, setActiveSurface, unloadProject]);

  return <UnifiedProjectContext.Provider value={value}>{children}</UnifiedProjectContext.Provider>;
}

export function useUnifiedProject() {
  const value = useContext(UnifiedProjectContext);
  if (!value) throw new Error("useUnifiedProject must be used inside UnifiedProjectProvider.");
  return value;
}
