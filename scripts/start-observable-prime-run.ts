import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import { defaultDaemonSocketPath } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-socket.js";

const promptPath = resolve(
  process.argv[2] ?? "docs/live-prime-validation-prompt.txt",
);
const runName = process.argv[3] ?? "observability-validation";
const prompt = await readFile(promptPath, "utf8");
const client = new DaemonClient(defaultDaemonSocketPath());

await client.connect();
try {
  const created = await client.request({
    type: "create",
    lifecycle: "resident",
    name: runName,
    config: {
      cwd: resolve("upstream/prime-agent"),
      provider: "openai-codex",
      model: "gpt-5.6-luna",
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
    await connection.prompt(prompt);
    process.stdout.write(`${summary.activeSessionId}\n`);
  } finally {
    await connection.dispose();
  }
} finally {
  client.close();
}
