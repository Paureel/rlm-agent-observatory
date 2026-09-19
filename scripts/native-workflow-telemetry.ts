import { opaqueId } from "./prime-daemon-contract.js";
import type { DashboardSnapshot, DashboardStatus, DashboardTask, DashboardWorkflow, WorkMode } from '../app/lib/prime-telemetry.js';
import { workflowBlockReason, roleIsWithin, type WorkflowState } from '../upstream/prime-agent/packages/coding-agent/src/core/native-workflow.js';

/** Read native task truth without treating a bootstrap turn's completion as finished work. */
export function projectNativeWorkflow(snapshot: DashboardSnapshot, state: WorkflowState): DashboardSnapshot {
  const rootRole = state.spec.roles.find((r) => r.parent === null);
  const rootBinding = rootRole && state.bindings[rootRole.id];
  const root = snapshot.agents.find((a) => a.id === snapshot.rootAgentId);
  if (!rootBinding || !root || (root.sessionId !== rootBinding.sessionId && root.activeSessionId !== rootBinding.activeSessionId && root.activeSessionId !== opaqueId("active", rootBinding.activeSessionId))) return snapshot;
  const agentByRole = new Map(state.spec.roles.map((role) => {
    const binding = state.bindings[role.id];
    return [role.id, binding ? snapshot.agents.find((agent) => agent.sessionId === binding.sessionId || agent.activeSessionId === binding.activeSessionId || agent.activeSessionId === opaqueId("active", binding.activeSessionId)) : undefined];
  }));
  const nativeAgentIds = new Set([...agentByRole.values()].filter((a) => a !== undefined).map((a) => a.id));
  const deadline = state.events.findLast(e => e.type === "runtime_deadline");
  const tasks: DashboardTask[] = state.tasks.flatMap((task) => {
    const agent = agentByRole.get(task.role);
    // Planned roles have no fabricated runtime node. They remain in workflow.roles.
    if (!agent) return [];
    const reason = workflowBlockReason(state, task);
    const mapped = deadline && !['complete','skipped'].includes(task.state) ? 'failed' : task.state === 'pending' ? reason ? 'blocked' : 'created'
      : task.state === 'running' ? 'working' : task.state === 'dispatched' ? 'assigned'
      : task.state === 'invalidated' ? 'failed' : task.state;
    return [{ id: `native-task:${state.spec.id}:${task.id}`, agentId: agent.parentAgentId ?? agent.id,
      kind: 'controller_assignment' as const, state: mapped, label: `${task.id}: ${task.skipReason ?? task.error ?? (deadline && !['complete','skipped'].includes(task.state) ? 'Stopped at runtime deadline; partial evidence retained' : reason ?? task.state)}`,
      childAgentId: agent.id, assignmentId: task.id, attemptId: task.attemptId,
      attemptCount: (task.history?.length ?? 0) + (task.attemptId ? 1 : 0), resultVerified: task.state === 'complete',
    }];
  });
  const statuses = new Map(snapshot.statuses.map((status) => [status.agentId, status]));
  for (const role of state.spec.roles) {
    const agent = agentByRole.get(role.id); if (!agent) continue;
    const owned = state.tasks.filter((t) => roleIsWithin(state.spec, t.role, role.id));
    const active = owned.filter((t) => ['running', 'dispatched'].includes(t.state));
    const failed = (deadline && owned.some(t => !['complete','skipped'].includes(t.state))) || owned.some((t) => ['failed', 'invalidated'].includes(t.state));
    const terminal = owned.length > 0 && owned.every((t) => ['complete','skipped'].includes(t.state));
    let mode: WorkMode = failed ? 'failed' : terminal ? owned.every((t) => t.state === 'skipped') ? 'idle' : 'completed'
      : active.some((t) => t.role === role.id) ? 'executing' : 'waiting_for_input';
    const old = statuses.get(agent.id);
    // Keep actual tool/model activity while a native task is active.
    if (active.some((t) => t.role === role.id) && old && !['completed','closed','idle','waiting_for_input'].includes(old.mode)) mode = old.mode;
    const reason = owned.filter((t) => t.state === 'pending').map((t) => workflowBlockReason(state,t)).filter(Boolean).join('; ');
    const finishedAt = terminal ? owned.map((t) => t.completedAt).filter((at): at is string => !!at).sort().at(-1) : undefined;
    const status: DashboardStatus = { agentId: agent.id, mode,
      since: finishedAt ?? (old?.mode === mode ? old.since : state.updatedAt),
      ...(active.some((t) => t.role === role.id) ? { toolCallId: old?.toolCallId, toolName: old?.toolName } : {}),
      evidence: { source: 'derived', confidence: 'exact', signals: [`native-workflow:${state.spec.id}`, `${owned.filter((t) => t.state === 'complete').length}/${owned.length} completed; ${owned.filter((t) => t.state === 'skipped').length} skipped`, ...(reason ? [reason] : [])] } };
    statuses.set(agent.id, status);
  }
  const complete = state.tasks.filter((t) => t.state === 'complete').length;
  const skipped = state.tasks.filter((t) => t.state === 'skipped').length;
  const timeline: NonNullable<DashboardWorkflow['timeline']> = [];
  const pending = new Map<string, (typeof timeline)[number]>();
  const taskById = new Map(state.tasks.map((t) => [t.id,t]));
  for (const [index,event] of state.events.entries()) {
    if (event.type === 'runtime_deadline') {
      for (const span of pending.values()) { span.endedAt = event.at; span.state = 'failed'; span.outcome = 'runtime_deadline'; }
      pending.clear();
    }
    const task = taskById.get(event.taskId);
    const agent = task && agentByRole.get(task.role);
    if (!agent) continue;
    if (event.type === 'dispatched' || event.type === 'claimed') {
      const previous = pending.get(event.taskId);
      if (previous) previous.endedAt = event.at;
      const span: (typeof timeline)[number] = { id:`native-span:${state.spec.id}:${index}`,taskId:event.taskId,agentId:agent.id,
        startedAt:event.at,state:event.type === 'claimed' ? 'running' : 'queued' };
      timeline.push(span); pending.set(event.taskId,span);
    } else if (['complete','capability_retry','failed','invalidated','recovery_invalidated','skipped','condition_rejected','input_rejected','result_rejected'].includes(event.type)) {
      const previous = pending.get(event.taskId);
      if (previous) {
        previous.endedAt = event.at;
        previous.state = event.type === 'complete' ? 'succeeded' : 'failed';
        previous.outcome = event.type;
        pending.delete(event.taskId);
      }
    }
  }
  return { ...snapshot,
    agents: snapshot.agents.map((a) => {
      const role = state.spec.roles.find((r) => agentByRole.get(r.id)?.id === a.id);
      return role ? { ...a, label: role.name, role: role.id, sessionName: role.name,
        task: state.tasks.filter((t) => t.role === role.id && t.state !== 'complete').map((t) => `${t.id}: ${t.skipReason ?? workflowBlockReason(state,t) ?? t.state}`).join('; ') || 'Assigned native tasks complete' } : a;
    }),
    statuses: [...statuses.values()],
    tasks: [...snapshot.tasks.filter((t) => !t.id.startsWith(`native-task:${state.spec.id}:`) && !(t.kind === "rlm_task" && t.childAgentId && nativeAgentIds.has(t.childAgentId)) && !(t.kind === "turn_verdict" && nativeAgentIds.has(t.agentId))), ...tasks],
    workflow: { id: state.spec.id, observedAt: state.updatedAt,
      status: (deadline && complete + skipped !== state.tasks.length) || state.tasks.some((t) => ['failed','invalidated'].includes(t.state)) ? 'needs_attention'
        : complete + skipped === state.tasks.length ? 'complete' : state.tasks.some((t) => ['running','dispatched'].includes(t.state)) ? 'running' : 'waiting',
      completedTasks: complete, skippedTasks: skipped, totalTasks: state.tasks.length,
      roles: state.spec.roles.map((r) => ({ id: r.id, parent: r.parent, depth: r.depth, admitted: !!state.bindings[r.id] })),
      capabilities: Object.entries(state.capabilities ?? {}).map(([id,c]) => ({ id, available: c.available, retryable: c.retryable, reason: c.reason })),
      timeline,
    },
  };
}
