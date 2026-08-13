"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";

import {
  MAX_WORKSPACE_STATE_BYTES,
  parseWorkspaceProjectFile,
  serializeWorkspaceProjectFile,
  type LoadedWorkspaceState,
  type WorkspaceStatePayload,
  type WorkspaceStateRecord,
} from "../lib/workspace-state";
import {
  deleteWorkspaceState,
  listWorkspaceStates,
  loadWorkspaceState,
  saveWorkspaceState,
} from "../lib/workspace-state-store";
import styles from "./WorkspaceStateVault.module.css";

interface WorkspaceStateVaultProps {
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

export function WorkspaceStateVault({ createState, onLoad, triggerClassName, canSave = true, saveDisabledReason }: WorkspaceStateVaultProps) {
  const [open, setOpen] = useState(false);
  const [states, setStates] = useState<WorkspaceStateRecord[]>([]);
  const [name, setName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      setStates(await listWorkspaceStates());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load saved states.");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const fallbackTrigger = triggerRef.current;
    window.setTimeout(() => nameRef.current?.focus(), 0);
    const handleDialogKeys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])')]
        .filter((element) => !element.hidden);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleDialogKeys);
    return () => {
      window.removeEventListener("keydown", handleDialogKeys);
      (previousFocus ?? fallbackTrigger)?.focus();
    };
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
    setStatus(null);
    try {
      await saveWorkspaceState(trimmedName, createState());
      setName("");
      setStatus(`Saved ${trimmedName}.`);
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
    setStatus(null);
    try {
      const result = await loadWorkspaceState(id);
      onLoad(result);
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load this state.");
    } finally {
      setBusyId(null);
    }
  }, [onLoad]);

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
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      setStatus("Press confirm delete to permanently remove this local project.");
      return;
    }
    setBusyId(id);
    setError(null);
    setStatus(null);
    try {
      await deleteWorkspaceState(id);
      setStates((current) => current.filter((state) => state.id !== id));
      setConfirmDeleteId(null);
      setStatus("Local project deleted.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete this state.");
    } finally {
      setBusyId(null);
    }
  };

  const exportState = async (state: WorkspaceStateRecord) => {
    setBusyId(`export:${state.id}`);
    setError(null);
    setStatus(null);
    try {
      const loaded = await loadWorkspaceState(state.id);
      const serialized = serializeWorkspaceProjectFile(state.name, loaded.payload);
      const blob = new Blob([serialized], { type: "application/json" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${state.name.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || "recursopus-project"}.recursopus.json`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 0);
      setStatus(`Exported ${state.name}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not export this project.");
    } finally {
      setBusyId(null);
    }
  };

  const importState = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusyId("import");
    setError(null);
    setStatus(null);
    try {
      if (file.size > MAX_WORKSPACE_STATE_BYTES) throw new Error("Project is larger than the 32 MB file limit.");
      const imported = parseWorkspaceProjectFile(await file.text());
      await saveWorkspaceState(imported.name, imported.payload);
      await refresh();
      setStatus(`Imported ${imported.name}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not import this project.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <button ref={triggerRef} className={triggerClassName} onClick={() => { setOpen(true); setStatus(null); setConfirmDeleteId(null); void refresh(); }} aria-haspopup="dialog" aria-controls="state-vault">SAVE / LOAD</button>
      {open && typeof document !== "undefined" ? createPortal(
        <div className={styles.backdrop} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setOpen(false)}>
          <section ref={dialogRef} id="state-vault" className={styles.vault} role="dialog" aria-modal="true" aria-labelledby="state-vault-title" aria-busy={busyId !== null}>
            <header>
              <div><span>STATE VAULT</span><i>● DURABLE</i></div>
              <h2 id="state-vault-title">Save the exact workspace state</h2>
              <p>Capture the current visualization, selection, replay cursor, and redacted run data. Loading resumes the view without mutating the agent.</p>
              <button onClick={() => setOpen(false)} aria-label="Close state vault">×</button>
            </header>

            <div className={styles.saveRow}>
              <label><span>PROJECT NAME</span><input ref={nameRef} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void save()} placeholder={`Project checkpoint · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`} /></label>
              <button onClick={() => void save()} disabled={busyId !== null || !canSave} title={!canSave ? saveDisabledReason : undefined}>{busyId === "save" ? "SAVING…" : "SAVE CURRENT"}</button>
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}
            {status && <p className={styles.status} role="status">{status}</p>}

            <div className={styles.listHeader}>
              <span>SAVED PROJECTS <em>{states.length} local records</em></span>
              <button onClick={() => importRef.current?.click()} disabled={busyId !== null}>{busyId === "import" ? "IMPORTING…" : "IMPORT PROJECT"}</button>
              <input ref={importRef} type="file" accept=".json,.recursopus.json,.rlmobservatory.json,application/json" onChange={(event) => void importState(event)} hidden />
            </div>
            <div className={styles.stateList}>
              {states.length === 0 && !error && <div className={styles.empty}><b>NO SAVED STATES YET</b><span>Your first checkpoint will appear here.</span></div>}
              {states.map((state) => (
                <article key={state.id} className={styles.compatible}>
                  <div className={styles.stateGlyph}>PRJ</div>
                  <div className={styles.stateCopy}>
                    <div><b>{state.name}</b><span>PROJECT</span></div>
                    <p>{state.summary}</p>
                    <small>{formatter.format(new Date(state.createdAt))} · {state.source} · {bytesLabel(state.byteSize)}</small>
                  </div>
                  <div className={styles.stateActions}>
                    <button onClick={() => void load(state.id)} disabled={busyId !== null}>{busyId === state.id ? "LOADING…" : "LOAD PROJECT"}</button>
                    <button onClick={() => void exportState(state)} disabled={busyId !== null}>{busyId === `export:${state.id}` ? "EXPORTING…" : "EXPORT"}</button>
                    <button className={confirmDeleteId === state.id ? styles.confirmDelete : undefined} onClick={() => void remove(state.id)} disabled={busyId !== null} aria-label={`${confirmDeleteId === state.id ? "Confirm delete" : "Delete"} ${state.name}`}>{confirmDeleteId === state.id ? "CONFIRM DELETE" : "DELETE"}</button>
                  </div>
                </article>
              ))}
            </div>
            <footer><i /> LOCAL BROWSER STORAGE · RUN + KNOWLEDGE · EXPORTS MAY CONTAIN SENSITIVE DATA <span>SCHEMA V3</span></footer>
          </section>
        </div>,
        document.body,
      ) : null}
    </>
  );
}

export default WorkspaceStateVault;
