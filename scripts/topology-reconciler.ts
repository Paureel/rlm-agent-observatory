import { setTimeout as delay } from "node:timers/promises";

import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import type { AgentConnectionRlmChildAgentSnapshot } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import type { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import {
  topologyAdmissionProgress,
  type TopologyAdmissionProgress,
  type TopologyManifest,
  type TopologyRoleManifest,
} from "./run-controller-contract.js";

export interface TopologyReconcileResult {
  progress: TopologyAdmissionProgress;
  promptedParentRoleIds: string[];
  abortedActiveSessions: number;
  messagesPaused: boolean;
}

function childAdmissionPrompt(role: TopologyRoleManifest): string {
  return [
    `You are the persistent logical role ${role.id}.`,
    "This turn is topology admission only.",
    "Do not access scientific/project data, labels, held-out inputs, or external services.",
    "Do not send heartbeats, availability notices, acknowledgements, or other agent messages.",
    "Retain the assignment below for the controller's later phase prompt, return ADMITTED once, and become idle.",
    "",
    `Declared assignment: ${role.assignmentTemplate}`,
  ].join("\n");
}

function branchAdmissionPrompt(
  role: TopologyRoleManifest,
  topology: TopologyManifest,
  batchSize: number,
): string {
  const children = topology.roles
    .filter((candidate) => candidate.parentRoleId === role.id)
    .sort((left, right) => left.id.localeCompare(right.id));
  const lines = [childAdmissionPrompt(role)];
  if (children.length === 0) return lines.join("\n");
  const childSpecs = children.map((child) => ({
    roleId: child.id,
    sessionName: child.id,
    prompt: branchAdmissionPrompt(child, topology, batchSize),
  }));
  return [
    `You are the persistent logical role ${role.id}.`,
    "This turn is topology admission and repair only.",
    "Do not access scientific/project data, labels, held-out inputs, or external services.",
    "Do not send heartbeats, availability notices, acknowledgements, or other agent messages.",
    `Reconcile your declared direct children in batches of at most ${batchSize}.`,
    "Before every batch call rlm.list_subagents(). For each exact sessionName below:",
    "- keep an existing child only when it has a non-null active_session_id;",
    "- delete an inactive/error child with rlm.delete_subagent(sessionName), then recreate it;",
    "- spawn a missing child with rlm.run(prompt, name=sessionName).",
    "Never duplicate a live session. An admitted rlm.run handle is sufficient; do not wait for child completion.",
    "After all direct children are admitted, return ADMITTED once and become idle.",
    "",
    `Declared assignment: ${role.assignmentTemplate}`,
    "",
    JSON.stringify(childSpecs, null, 2),
  ].join("\n");
}

export function buildTopologyBranchRepairPrompt(
  parentRoleId: string,
  roles: readonly TopologyRoleManifest[],
  topology: TopologyManifest,
  batchSize = 4,
): string {
  const branches = roles.map((role) => ({
    roleId: role.id,
    sessionName: role.id,
    prompt: branchAdmissionPrompt(role, topology, batchSize),
  }));
  return [
    "RECUSOPUS TOPOLOGY BRANCH REPAIR",
    `Repair only the declared direct branches of logical parent ${parentRoleId}.`,
    "Agent-to-agent messaging is paused by the controller; do not do scientific work or send status chatter.",
    "Every branch below was selected because it or one of its descendants is unavailable.",
    "Call rlm.list_subagents() before every batch. For each exact sessionName below:",
    "- if the branch exists, delete it once with rlm.delete_subagent(sessionName), even when its own lease is active;",
    "- recreate that same logical branch with rlm.run(prompt, name=sessionName);",
    "- do not touch any direct child that is not listed below.",
    `Use batches of at most ${batchSize}; an admitted handle is enough and you must not wait for completion.`,
    "Never create an alternate name. Return one local summary after all branches are admitted.",
    "",
    JSON.stringify(branches, null, 2),
  ].join("\n");
}

export function buildTopologyAdmissionPrompt(
  parentRoleId: string,
  roles: readonly TopologyRoleManifest[],
  batchSize = 4,
): string {
  const children = roles.map((role) => ({
    roleId: role.id,
    sessionName: role.id,
    prompt: childAdmissionPrompt(role),
  }));
  return [
    "RECUSOPUS TOPOLOGY RECOVERY CONTROL",
    `Reconcile only the missing direct children of logical parent ${parentRoleId}.`,
    "Agent-to-agent messaging is temporarily paused by the external controller to prevent queue saturation.",
    "Do not send status messages, poll siblings, wait for child completion, access project data, or start scientific work.",
    "For every entry below, first call rlm.list_subagents() and reuse an existing child with that exact sessionName.",
    `Spawn only genuinely missing entries with rlm.run(prompt, name=sessionName), in batches of at most ${batchSize}.`,
    "rlm.run returning its admission handle is sufficient. Never duplicate a session after a timeout; list again before retrying.",
    "After all admissions are confirmed, return one concise local summary and become idle. Do not message your parent.",
    "",
    JSON.stringify(children, null, 2),
  ].join("\n");
}

async function attach(
  client: DaemonClient,
  activeSessionId: string,
): Promise<DaemonAgentConnection> {
  return DaemonAgentConnection.attach(client, activeSessionId, {
    closeClientOnDispose: false,
    sendClientEnv: false,
    supportsExtensionUi: false,
    ownedSession: false,
  });
}

async function mapBounded<T>(
  values: readonly T[],
  concurrency: number,
  action: (value: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      await action(values[index]);
    }
  }));
}

export async function reconcileTopologyAdmission(input: {
  client: DaemonClient;
  rootConnection: DaemonAgentConnection;
  topology: TopologyManifest;
  children: readonly AgentConnectionRlmChildAgentSnapshot[];
  abortCurrentWork?: boolean;
  abortAllChildren?: boolean;
  batchSize?: number;
}): Promise<TopologyReconcileResult> {
  const progress = topologyAdmissionProgress(input.children, input.topology);
  if (progress.missingRoleIds.length === 0 && progress.unavailableRoleIds.length === 0) {
    return { progress, promptedParentRoleIds: [], abortedActiveSessions: 0, messagesPaused: false };
  }

  await input.rootConnection.pauseAgentMessages();
  let abortedActiveSessions = 0;
  if (input.abortCurrentWork) {
    await input.rootConnection.abort().catch(() => undefined);
    abortedActiveSessions += 1;
    const abortTargets = input.abortAllChildren
      ? input.children.filter((child) => child.activeSessionId && (child.status === "queued" || child.status === "running"))
      : [];
    await mapBounded(abortTargets, 8, async (child) => {
      let connection: DaemonAgentConnection;
      try {
        connection = await attach(input.client, child.activeSessionId!);
      } catch {
        // A child may finish between the atomic snapshot and this bounded
        // recovery pass. Its vanished lease is handled by branch reconciliation.
        return;
      }
      try {
        await connection.abort().catch(() => undefined);
        abortedActiveSessions += 1;
      } finally {
        await connection.dispose().catch(() => undefined);
      }
    });
    await delay(750);
  }

  const rootRole = input.topology.roles.find((role) => role.parentRoleId === null);
  if (!rootRole) throw new Error("The topology manifest has no root role.");
  const agentByRoleId = new Map(progress.roleAgentPairs.map(({ role, agent }) => [role.id, agent]));
  const roleById = new Map(input.topology.roles.map((role) => [role.id, role]));
  const isAvailable = (roleId: string): boolean => {
    if (roleId === rootRole.id) return true;
    const agent = agentByRoleId.get(roleId);
    return Boolean(
      agent
      && agent.status !== "error"
      && agent.status !== "cancelled"
      && (agent.activeSessionId || agent.status === "done"),
    );
  };
  const isControllerAddressable = (roleId: string): boolean => (
    roleId === rootRole.id || Boolean(agentByRoleId.get(roleId)?.activeSessionId)
  );

  // A resident-worker restart can recover the durable topology registry while
  // losing the live leases for whole nested branches. Merely counting those
  // inactive identities as "observed" leaves the swarm permanently unusable.
  // Select the highest unavailable role below a controller-addressable ancestor
  // and repair that complete logical branch. A healthy passive parent is usable
  // by Prime but cannot be attached by the external controller, so recovery is
  // deliberately lifted to its nearest live ancestor. This is idempotent and
  // also covers roles that never registered before the queue stalled.
  const repairRoots = new Map<string, TopologyRoleManifest>();
  for (const role of input.topology.roles) {
    if (role.id === rootRole.id || isAvailable(role.id)) continue;
    let repairRoot = role;
    let parentRoleId = repairRoot.parentRoleId;
    while (parentRoleId && parentRoleId !== rootRole.id && !isControllerAddressable(parentRoleId)) {
      const parent = roleById.get(parentRoleId);
      if (!parent) break;
      repairRoot = parent;
      parentRoleId = parent.parentRoleId;
    }
    repairRoots.set(repairRoot.id, repairRoot);
  }

  const repairsByParent = new Map<string, TopologyRoleManifest[]>();
  for (const role of repairRoots.values()) {
    if (!role.parentRoleId) continue;
    const siblings = repairsByParent.get(role.parentRoleId) ?? [];
    siblings.push(role);
    repairsByParent.set(role.parentRoleId, siblings);
  }
  const promptedParentRoleIds: string[] = [];
  for (const [parentRoleId, roles] of [...repairsByParent].sort(([left], [right]) => left.localeCompare(right))) {
    let connection: DaemonAgentConnection | undefined;
    let dispose = false;
    if (parentRoleId === rootRole.id) {
      connection = input.rootConnection;
    } else {
      const parent = agentByRoleId.get(parentRoleId);
      if (!parent?.activeSessionId) continue;
      try {
        connection = await attach(input.client, parent.activeSessionId);
      } catch {
        // The next snapshot will lift this group to the nearest still-live
        // ancestor. Recovery must not fail because an admission turn finished.
        continue;
      }
      dispose = true;
    }
    try {
      const prompt = buildTopologyBranchRepairPrompt(
        parentRoleId,
        roles.sort((left, right) => left.id.localeCompare(right.id)),
        input.topology,
        input.batchSize ?? 4,
      );
      if (input.abortCurrentWork) await connection.followUp(prompt);
      else await connection.steer(prompt);
      promptedParentRoleIds.push(parentRoleId);
    } finally {
      if (dispose) await connection.dispose().catch(() => undefined);
    }
  }
  return { progress, promptedParentRoleIds, abortedActiveSessions, messagesPaused: true };
}
