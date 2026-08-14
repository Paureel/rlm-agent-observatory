"use client";

import { useMemo, useState } from "react";

import type { AgentPoolHealth, AgentPoolIssueKind } from "../lib/agent-pool-health";
import styles from "./AgentPoolHealthPanel.module.css";

export interface AgentPoolHealthPanelProps {
  health: AgentPoolHealth;
  currentAgentIds?: readonly string[];
  selectedAgentId?: string | null;
  onSelectAgent?: (agentId: string) => void;
  className?: string;
}

const ISSUE_LABELS: Record<AgentPoolIssueKind, string> = {
  orphaned_agent: "ORPHAN",
  missing_relationship: "RELATION",
  missing_lease: "LEASE",
  stalled_worker: "STALLED",
  stalled_compaction: "COMPACTION",
  cleanup_failure: "CLEANUP",
  topology_mismatch: "TOPOLOGY",
};

function compactId(value: string): string {
  return value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

function registrySearchText(entry: AgentPoolHealth["registry"][number]): string {
  return `${entry.name} ${entry.role} ${entry.task} ${entry.mode} ${entry.workLifecycle} ${entry.agentId} ${entry.leaseState}`.toLowerCase();
}

export default function AgentPoolHealthPanel({
  health,
  currentAgentIds,
  selectedAgentId,
  onSelectAgent,
  className,
}: AgentPoolHealthPanelProps) {
  const [query, setQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(160);
  const [issueLimit, setIssueLimit] = useState(120);
  const [registryScope, setRegistryScope] = useState<"current" | "full">("current");
  const currentIdSet = useMemo(
    () => currentAgentIds ? new Set(currentAgentIds) : null,
    [currentAgentIds],
  );
  const scopedRegistry = registryScope === "current" && currentIdSet
    ? health.registry.filter((entry) => currentIdSet.has(entry.agentId))
    : health.registry;
  const normalizedQuery = query.trim().toLowerCase();
  const filteredRegistry = useMemo(
    () => normalizedQuery
      ? scopedRegistry.filter((entry) => registrySearchText(entry).includes(normalizedQuery))
      : scopedRegistry,
    [normalizedQuery, scopedRegistry],
  );
  const visibleRegistry = filteredRegistry.slice(0, visibleLimit);
  const visibleIssues = health.issues.slice(0, issueLimit);
  const issueAgentIds = new Set(health.issues.flatMap((issue) => issue.agentId ? [issue.agentId] : []));

  return (
    <div className={`${styles.root}${className ? ` ${className}` : ""}`}>
      <div className={styles.summary} aria-label={`Agent pool ${health.level}`}>
        <div className={styles.level} data-level={health.level}>
          <i />
          <span>POOL STATE</span>
          <strong>{health.level}</strong>
          <small>{health.counts.live} live / {health.counts.total} registered</small>
          <small>{health.counts.work.complete} verified complete · {health.counts.work.working} working</small>
        </div>
        <div><span>ORPHANED</span><strong>{health.counts.orphaned}</strong><small>unresolved parents</small></div>
        <div><span>MISSING LEASES</span><strong>{health.counts.missingLeases}</strong><small>no attach identity</small></div>
        <div><span>STALLED</span><strong>{health.counts.stalled}</strong><small>{health.counts.stalledCompactions} in compaction</small></div>
        <div><span>CLEANUP</span><strong>{health.counts.cleanupFailures}</strong><small>terminal conflicts</small></div>
        <div><span>PLANNED / ACTUAL</span><strong>{health.counts.plannedRelationships} / {health.counts.actualRelationships}</strong><small>{health.counts.topologyMismatches} mismatches</small></div>
      </div>

      <div className={styles.body}>
        <section className={styles.issueColumn} aria-label="Reconciliation issues">
          <div className={styles.sectionHeader}>
            <div><span>01</span><b>RECONCILIATION</b></div>
            <em>{health.issues.length} SIGNAL{health.issues.length === 1 ? "" : "S"}</em>
          </div>
          <div className={styles.issueList}>
            {health.issues.length === 0 ? (
              <div className={styles.clearState}>
                <i>✓</i>
                <b>Roster reconciled</b>
                <span>All published parent links, leases, task ownership, lifecycle states, and compaction transitions agree.</span>
              </div>
            ) : visibleIssues.map((issue) => (
              <button
                key={issue.id}
                type="button"
                className={styles.issue}
                data-severity={issue.severity}
                disabled={!issue.agentId}
                onClick={() => issue.agentId && onSelectAgent?.(issue.agentId)}
              >
                <span className={styles.issueKind}>{ISSUE_LABELS[issue.kind]}</span>
                <span className={styles.issueText}>
                  <b>{issue.title}</b>
                  <small>{issue.detail}</small>
                </span>
                <em>{issue.agentId ? compactId(issue.agentId) : "pool"}</em>
              </button>
            ))}
            {visibleIssues.length < health.issues.length && (
              <button className={styles.moreIssues} type="button" onClick={() => setIssueLimit((value) => value + 240)}>
                LOAD 240 MORE · {health.issues.length - visibleIssues.length} HIDDEN
              </button>
            )}
          </div>
        </section>

        <section className={styles.registryColumn} aria-label="Agent role and task registry">
          <div className={styles.sectionHeader}>
            <div><span>02</span><b>ROLE + TASK REGISTRY</b></div>
            <div className={styles.scopeSwitch} aria-label="Registry scope">
              <button type="button" data-active={registryScope === "current"} onClick={() => setRegistryScope("current")}>CURRENT POOL</button>
              <button type="button" data-active={registryScope === "full"} onClick={() => setRegistryScope("full")}>FULL RUN</button>
            </div>
            <label>
              <span className={styles.srOnly}>Search agents</span>
              <input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setVisibleLimit(160);
                }}
                placeholder="Search agent, role, task, state…"
              />
              <kbd>⌘ K</kbd>
            </label>
          </div>
          <div className={styles.registryHead} aria-hidden="true">
            <span>AGENT / ROLE</span><span>TASK</span><span>RELATION</span><span>LEASE</span><span>STATE</span>
          </div>
          <div className={styles.registryRows}>
            {visibleRegistry.map((entry) => (
              <button
                key={entry.agentId}
                type="button"
                className={entry.agentId === selectedAgentId ? styles.selected : undefined}
                onClick={() => onSelectAgent?.(entry.agentId)}
              >
                <span className={styles.identity}>
                  <i data-alert={issueAgentIds.has(entry.agentId)}>{entry.depth === 0 ? "R" : `L${entry.depth}`}</i>
                  <span><b>{entry.name}</b><small>{entry.role}</small></span>
                </span>
                <span className={styles.task} title={entry.task}>{entry.task}</span>
                <span className={styles.relation}>{entry.allocation}<small>{entry.parentAgentId ? compactId(entry.parentAgentId) : "root"}</small></span>
                <span className={styles.lease} data-state={entry.leaseState}>{entry.leaseState}<small>{entry.leaseId ? compactId(entry.leaseId) : "none"}</small></span>
                <span className={styles.mode}>{entry.workLifecycle.replaceAll("_", " ")}<small>{entry.mode} · {entry.childStatus}</small></span>
              </button>
            ))}
            {visibleRegistry.length === 0 && <div className={styles.noResults}>No registry entries match this search.</div>}
          </div>
          <div className={styles.registryFooter}>
            <span>Showing {visibleRegistry.length.toLocaleString()} of {filteredRegistry.length.toLocaleString()} · {registryScope === "current" ? "authoritative live pool" : "complete observed run"}</span>
            {visibleRegistry.length < filteredRegistry.length && (
              <button type="button" onClick={() => setVisibleLimit((value) => value + 240)}>LOAD 240 MORE</button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
