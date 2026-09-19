import { readFile } from 'node:fs/promises';
import type { DashboardWorkflowSource } from '../app/lib/prime-telemetry.js';
import { validateWorkflowSpec, type WorkflowState } from '../upstream/prime-agent/packages/coding-agent/src/core/native-workflow.js';

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const timestamp = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

/** Validate every shape used by the read-only projector before adopting a new version. */
function parseState(text: string): WorkflowState {
  const s: unknown = JSON.parse(text);
  if (!record(s) || s.schema !== 'prime-workflow-state@1' || !record(s.bindings)
    || !Array.isArray(s.tasks) || !Array.isArray(s.events)
    || !s.events.every((e) => record(e) && timestamp(e.at) && typeof e.type === 'string' && typeof e.taskId === 'string')
    || !timestamp(s.updatedAt) || !timestamp(s.createdAt)
    || !Number.isInteger(s.revision) || (s.revision as number) < 0) throw new Error('Invalid native workflow state');
  const spec = validateWorkflowSpec(s.spec);
  validateWorkflowSpec({ ...spec, tasks: s.tasks });
  if (s.tasks.length !== spec.tasks.length || s.tasks.some((t) => !record(t)
    || !spec.tasks.some((original) => original.id === t.id && original.role === t.role)
    || !['pending','dispatched','running','complete','skipped','failed','invalidated'].includes(String(t.state))
    || !Array.isArray(t.artifacts) || !Array.isArray(t.boundInputs)
    || (t.history !== undefined && !Array.isArray(t.history))
    || ['completedAt','claimedAt','dispatchedAt','retryAfter'].some((key) => t[key] !== undefined && !timestamp(t[key])))) throw new Error('Invalid native task state');
  for (const [id, binding] of Object.entries(s.bindings)) {
    if (!spec.roles.some((r) => r.id === id) || !record(binding)
      || typeof binding.sessionId !== 'string' || typeof binding.activeSessionId !== 'string') throw new Error('Invalid native role binding');
  }
  if (s.capabilities !== undefined && (!record(s.capabilities) || Object.values(s.capabilities).some((c) =>
    !record(c) || typeof c.available !== 'boolean' || typeof c.retryable !== 'boolean' || typeof c.reason !== 'string'))) throw new Error('Invalid native capability state');
  return s as unknown as WorkflowState;
}

/** Missing-before-start is expected. Errors after a good read preserve explicitly stale evidence. */
export class NativeWorkflowMonitor {
  state?: WorkflowState;
  source?: DashboardWorkflowSource;
  private fingerprint = '';

  async refresh(path: string, now = new Date().toISOString()): Promise<{ changed: boolean; diagnostic?: string }> {
    let source: DashboardWorkflowSource;
    try {
      const state = parseState(await readFile(path, 'utf8'));
      if (this.state && state.spec.id === this.state.spec.id && state.createdAt === this.state.createdAt
        && state.revision < this.state.revision) throw new Error('Native workflow revision moved backwards');
      this.state = state;
      source = { status: 'ready', checkedAt: now, lastGoodAt: now };
    } catch (error) {
      const missing = record(error) && error.code === 'ENOENT';
      source = {
        status: missing && !this.state ? 'waiting_for_state' : 'unavailable', checkedAt: now,
        ...(this.source?.lastGoodAt ? { lastGoodAt: this.source.lastGoodAt } : {}),
        message: missing ? this.state ? 'Workflow state disappeared; showing the last confirmed status.' : 'Waiting for the runner to create workflow state.'
          : 'Workflow state cannot be read or validated; showing the last confirmed status when available.',
      };
    }
    const fingerprint = JSON.stringify([source.status, source.message, this.state?.spec.id, this.state?.createdAt, this.state?.revision, this.state?.updatedAt]);
    const changed = fingerprint !== this.fingerprint;
    const diagnostic = changed && source.status === 'unavailable' ? source.message : undefined;
    this.fingerprint = fingerprint;
    this.source = source;
    return { changed, diagnostic };
  }
}
