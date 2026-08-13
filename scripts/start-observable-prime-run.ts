import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import { defaultDaemonSocketPath } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-socket.js";

const promptPath = resolve(
  process.argv[2] ?? "docs/live-prime-validation-prompt.txt",
);
const runName = process.argv[3] ?? "observability-validation";
const runCwd = resolve(process.argv[4] ?? "upstream/prime-agent");
const maxDepth = Number.parseInt(process.argv[5] ?? "3", 10);
const provider = process.argv[6] ?? "openai-codex";
const model = process.argv[7] ?? "gpt-5.6-luna";
const serviceTier = process.argv[8] ?? "default";
const socketPath = process.argv[9] ?? defaultDaemonSocketPath();
if (!Number.isInteger(maxDepth) || maxDepth < 0) {
  throw new Error("Recursion depth must be a non-negative integer.");
}
if (serviceTier !== "default" && serviceTier !== "flex") {
  throw new Error("Service tier must be either default or flex.");
}
const prompt = await readFile(promptPath, "utf8");
const client = new DaemonClient(socketPath);

await client.connect();
try {
  const created = await client.request({
    type: "create",
    lifecycle: "resident",
    name: runName,
    config: {
      cwd: runCwd,
      provider,
      model,
      thinking: "max",
      executionMode: "print",
      noContextFiles: false,
      telemetryDisabled: true,
    },
  });
  if (!created.success) throw new Error(created.error);
  const summary = created.data as { activeSessionId?: string } | undefined;
  if (!summary?.activeSessionId) {
    throw new Error("Prime daemon did not return an active session ID.");
  }

  const connection = await DaemonAgentConnection.attach(
    client,
    summary.activeSessionId,
    {
      closeClientOnDispose: false,
      sendClientEnv: false,
      supportsExtensionUi: false,
      ownedSession: false,
    },
  );
  try {
    await connection.setServiceTier(serviceTier);
    await connection.setRlmMaxDepth(maxDepth);
    await connection.prompt(prompt);
    process.stdout.write(`${summary.activeSessionId}\n`);
  } finally {
    await connection.dispose();
  }
} finally {
  client.close();
}
