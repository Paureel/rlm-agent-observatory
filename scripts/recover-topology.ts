import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import type { AgentConnectionSnapshot } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js";
import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import {
  isTransientDaemonWorkerError,
  topologyAdmissionProgress,
  type RecursopusRunState,
} from "./run-controller-contract.js";
import { reconcileTopologyAdmission } from "./topology-reconciler.js";

const TOPOLOGY_CONTINUATION =
  "The external controller verified all declared persistent agent identities and resumed agent messaging. "
  + "Continue the interrupted workflow from the topology gate without recreating any sessions. "
  + "Send one consolidated structured result per assigned unit only. Do not send heartbeats, availability notices, "
  + "acknowledgement loops, or repeated status messages; use persisted reports and pull-based parent requests for backpressure.";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function initialSnapshotWithRetry(connection: DaemonAgentConnection) {
  const deadline = Date.now() + 5 * 60_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await connection.getInitialSnapshot();
    } catch (error) {
      lastError = error;
      if (!isTransientDaemonWorkerError(error)) throw error;
      await delay(1_000);
    }
  }
  throw new Error("Timed out waiting for a recoverable Prime snapshot.", { cause: lastError });
}

async function waitForCompactionBarrier(
  connection: DaemonAgentConnection,
  initialSnapshot: AgentConnectionSnapshot,
  deadline: number,
  recovery: { attempts: number },
): Promise<AgentConnectionSnapshot> {
  let snapshot = initialSnapshot;
  let lastProgressAt = Date.now();
  let lastMessageCount = snapshot.state.messageCount;
  let announced = false;
  while (snapshot.state.isCompacting && Date.now() < deadline) {
    if (!announced) {
      process.stdout.write("Root compaction is active; topology retries are suspended until it settles.\n");
      announced = true;
    }
    if (snapshot.state.messageCount !== lastMessageCount) {
      lastMessageCount = snapshot.state.messageCount;
      lastProgressAt = Date.now();
    }
    if (Date.now() - lastProgressAt >= 2 * 60_000) {
      if (recovery.attempts >= 1) {
        throw new Error("Root compaction stalled again after its single bounded recovery.");
      }
      await connection.abortCompaction();
      await connection.steer(
        "Continue the already queued topology repair from the last durable checkpoint. "
        + "Do not recreate completed work or resend status chatter.",
      );
      recovery.attempts += 1;
      lastProgressAt = Date.now();
      process.stdout.write("Recovered one stalled compaction without resubmitting the topology prompt.\n");
    }
    await delay(10_000);
    snapshot = await initialSnapshotWithRetry(connection);
  }
  if (snapshot.state.isCompacting) {
    throw new Error("Topology recovery deadline expired while root compaction was still active.");
  }
  return snapshot;
}

async function main(): Promise<void> {
  const statePath = option("--state");
  if (!statePath) throw new Error("Usage: recover-topology --state <run-state.json> [--timeout-minutes 30]");
  const timeoutMinutes = Number(option("--timeout-minutes") ?? 30);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0 || timeoutMinutes > 360) {
    throw new Error("--timeout-minutes must be greater than 0 and no more than 360.");
  }
  const state = JSON.parse(await readFile(resolve(statePath), "utf8")) as RecursopusRunState;
  if (!state.activeSessionId || !state.topology) throw new Error("Run state has no active root or declared topology.");

  const client = new DaemonClient(state.socketPath);
  await client.connect();
  if (process.argv.includes("--retry-worker")) {
    const retried = await client.request({ type: "retry_worker", activeSessionId: state.activeSessionId }, 5 * 60_000);
    if (!retried.success) throw new Error(retried.error);
    process.stdout.write("Prime resident worker recovered from its durable journal.\n");
  }
  const root = await DaemonAgentConnection.attach(client, state.activeSessionId, {
    closeClientOnDispose: false,
    sendClientEnv: false,
    supportsExtensionUi: false,
    ownedSession: false,
  });
  const deadline = Date.now() + timeoutMinutes * 60_000;
  let lastProgressAt = Date.now();
  let availableCount = 0;
  let recoveryRound = 0;
  const compactionRecovery = { attempts: 0 };
  try {
    // Pause is a daemon-owned emergency control. It atomically blocks new agent
    // chatter and clears queued agent-message actions across every resident
    // session, so it must run before a root snapshot when that queue is the lock.
    await root.pauseAgentMessages();
    let snapshot = await initialSnapshotWithRetry(root);
    snapshot = await waitForCompactionBarrier(root, snapshot, deadline, compactionRecovery);
    let progress = topologyAdmissionProgress(snapshot.children ?? [], state.topology);
    process.stdout.write(
      `Topology recovery start: ${progress.observedCount}/${progress.expectedCount} roles observed; `
      + `${progress.availableCount}/${progress.expectedCount} ready (live or retained passive).\n`,
    );
    availableCount = progress.availableCount;
    if (progress.missingRoleIds.length === 0 && progress.unavailableRoleIds.length === 0) {
      await root.clearAgentMessages();
      await root.resumeAgentMessages();
      await root.followUp(TOPOLOGY_CONTINUATION);
      process.stdout.write("Topology is already complete; agent messaging and the preserved workflow are resumed.\n");
      return;
    }

    const first = await reconcileTopologyAdmission({
      client,
      rootConnection: root,
      topology: state.topology,
      children: snapshot.children ?? [],
      abortCurrentWork: true,
      abortAllChildren: true,
    });
    recoveryRound += 1;
    process.stdout.write(
      `Recovery ${recoveryRound}: cleared message queues, aborted ${first.abortedActiveSessions} stalled turns, `
      + `and prompted ${first.promptedParentRoleIds.length} logical parents.\n`,
    );

    while (Date.now() < deadline) {
      await delay(10_000);
      snapshot = await initialSnapshotWithRetry(root);
      snapshot = await waitForCompactionBarrier(root, snapshot, deadline, compactionRecovery);
      progress = topologyAdmissionProgress(snapshot.children ?? [], state.topology);
      if (progress.availableCount > availableCount) {
        availableCount = progress.availableCount;
        lastProgressAt = Date.now();
        process.stdout.write(
          `Topology progress: ${progress.observedCount}/${progress.expectedCount} observed, `
          + `${progress.availableCount}/${progress.expectedCount} ready; `
          + `${progress.missingRoleIds.length} missing and ${progress.unavailableRoleIds.length} inactive.\n`,
        );
      }
      if (progress.missingRoleIds.length === 0 && progress.unavailableRoleIds.length === 0) {
        await root.clearAgentMessages();
        await root.resumeAgentMessages();
        await root.followUp(TOPOLOGY_CONTINUATION);
        process.stdout.write("Topology recovery complete; messaging resumed and the root continuation was admitted.\n");
        return;
      }
      if (Date.now() - lastProgressAt >= 2 * 60_000) {
        const retry = await reconcileTopologyAdmission({
          client,
          rootConnection: root,
          topology: state.topology,
          children: snapshot.children ?? [],
          abortCurrentWork: true,
          abortAllChildren: false,
        });
        recoveryRound += 1;
        lastProgressAt = Date.now();
        process.stdout.write(
          `Recovery ${recoveryRound}: prompted ${retry.promptedParentRoleIds.length} parents for `
          + `${retry.progress.missingRoleIds.length} missing and `
          + `${retry.progress.unavailableRoleIds.length} inactive roles.\n`,
        );
      }
    }
    throw new Error(
      `Topology recovery timed out with ${progress.missingRoleIds.length} roles missing and `
      + `${progress.unavailableRoleIds.length} inactive.`,
    );
  } finally {
    await root.dispose().catch(() => undefined);
    client.close();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
