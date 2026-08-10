"use client";

import { useCallback, useEffect, useState } from "react";

import type { LoadedWorkspaceState, WorkspaceStatePayload, WorkspaceStateRecord } from "../lib/workspace-state";
import styles from "./WorkspaceStateVault.module.css";

interface WorkspaceStateVaultProps {
  kind: WorkspaceStatePayload["kind"];
  createState: () => WorkspaceStatePayload;
  onLoad: (state: LoadedWorkspaceState) => void;
  triggerClassName?: string;
  canSave?: boolean;
  saveDisabledReason?: string;
}

const formatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function bytesLabel(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function WorkspaceStateVault({ kind, createState, onLoad, triggerClassName, canSave = true, saveDisabledReason }: WorkspaceStateVaultProps) {
  const [open, setOpen] = useState(false);
  const [states, setStates] = useState<WorkspaceStateRecord[]>([]);
  const [name, setName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const response = await fetch("/api/states", { cache: "no-store" });
      const result = await response.json() as { states?: WorkspaceStateRecord[]; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not load saved states.");
      setStates(result.states ?? []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load saved states.");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  const save = async () => {
    if (!canSave) {
      setError(saveDisabledReason ?? "Connect or load a state before saving.");
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Name this state before saving it.");
      return;
    }
    setBusyId("save");
    setError(null);
    try {
      const response = await fetch("/api/states", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmedName, payload: createState() }),
      });
      const result = await response.json() as WorkspaceStateRecord & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not save this state.");
      setName("");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this state.");
    } finally {
      setBusyId(null);
    }
  };

  const load = useCallback(async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      const response = await fetch(`/api/states?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      const result = await response.json() as LoadedWorkspaceState & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not load this state.");
      if (result.kind !== kind) throw new Error(`Open the ${result.kind === "run" ? "Live Runs" : "Knowledge"} page to resume this state.`);
      onLoad(result);
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load this state.");
    } finally {
      setBusyId(null);
    }
  }, [kind, onLoad]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const requestedState = url.searchParams.get("state");
    if (!requestedState) return;
    url.searchParams.delete("state");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    const timer = window.setTimeout(() => void load(requestedState), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const remove = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      const response = await fetch(`/api/states?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not delete this state.");
      setStates((current) => current.filter((state) => state.id !== id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete this state.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <button className={triggerClassName} onClick={() => { setOpen(true); void refresh(); }} aria-haspopup="dialog">SAVE / LOAD</button>
      {open && (
        <div className={styles.backdrop} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setOpen(false)}>
          <section className={styles.vault} role="dialog" aria-modal="true" aria-labelledby="state-vault-title">
            <header>
              <div><span>STATE VAULT</span><i>● DURABLE</i></div>
              <h2 id="state-vault-title">Save the exact workspace state</h2>
              <p>Capture the current visualization, selection, replay cursor, and redacted run data. Loading resumes the view without mutating the agent.</p>
              <button onClick={() => setOpen(false)} aria-label="Close state vault">×</button>
            </header>

            <div className={styles.saveRow}>
              <label><span>STATE NAME</span><input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void save()} placeholder={`${kind === "run" ? "Run checkpoint" : "Knowledge checkpoint"} · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`} /></label>
              <button onClick={() => void save()} disabled={busyId !== null || !canSave} title={!canSave ? saveDisabledReason : undefined}>{busyId === "save" ? "SAVING…" : "SAVE CURRENT"}</button>
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}

            <div className={styles.listHeader}><span>SAVED STATES</span><em>{states.length} records</em></div>
            <div className={styles.stateList}>
              {states.length === 0 && !error && <div className={styles.empty}><b>NO SAVED STATES YET</b><span>Your first checkpoint will appear here.</span></div>}
              {states.map((state) => (
                <article key={state.id} className={state.kind === kind ? styles.compatible : undefined}>
                  <div className={styles.stateGlyph}>{state.kind === "run" ? "RUN" : "KN"}</div>
                  <div className={styles.stateCopy}>
                    <div><b>{state.name}</b><span>{state.kind.toUpperCase()}</span></div>
                    <p>{state.summary}</p>
                    <small>{formatter.format(new Date(state.createdAt))} · {state.source} · {bytesLabel(state.byteSize)}</small>
                  </div>
                  <div className={styles.stateActions}>
                    <button onClick={() => state.kind === kind ? void load(state.id) : window.location.assign(`${state.kind === "run" ? "/" : "/knowledge"}?state=${encodeURIComponent(state.id)}`)} disabled={busyId !== null}>{busyId === state.id ? "LOADING…" : state.kind === kind ? "LOAD & RESUME" : state.kind === "run" ? "OPEN LIVE RUNS" : "OPEN KNOWLEDGE"}</button>
                    <button onClick={() => void remove(state.id)} disabled={busyId !== null} aria-label={`Delete ${state.name}`}>DELETE</button>
                  </div>
                </article>
              ))}
            </div>
            <footer><i /> SAVED STATES ARE IMMUTABLE, REDACTED CHECKPOINTS <span>SCHEMA V1</span></footer>
          </section>
        </div>
      )}
    </>
  );
}

export default WorkspaceStateVault;
