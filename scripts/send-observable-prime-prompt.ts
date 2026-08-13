import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { DaemonAgentConnection } from "../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/daemon-agent-connection.js";
import { DaemonClient } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js";
import { defaultDaemonSocketPath } from "../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-socket.js";

const promptPath = resolve(process.argv[2] ?? "");
const activeSessionId = process.argv[3];
const socketPath = process.argv[4] ?? defaultDaemonSocketPath();
const delivery = process.argv[5] ?? "prompt";

if (!process.argv[2] || !activeSessionId) {
  throw new Error(
    "Usage: send-observable-prime-prompt <prompt-file> <active-session-id> [socket]",
  );
}
if (delivery !== "prompt" && delivery !== "steer" && delivery !== "abort" && delivery !== "abort-compaction") {
  throw new Error("Delivery must be prompt, steer, abort, or abort-compaction.");
}

const prompt = await readFile(promptPath, "utf8");
const client = new DaemonClient(socketPath);

await client.connect();
try {
  const connection = await DaemonAgentConnection.attach(client, activeSessionId, {
    closeClientOnDispose: false,
    sendClientEnv: false,
    supportsExtensionUi: false,
    ownedSession: false,
  });
  try {
    if (delivery === "abort-compaction") {
      await connection.abortCompaction();
    } else if (delivery === "abort") {
      await connection.abort();
    } else if (delivery === "steer") {
      await connection.steer(prompt);
    } else {
      await connection.prompt(prompt);
    }
    process.stdout.write(`${activeSessionId}\n`);
  } finally {
    await connection.dispose();
  }
} finally {
  client.close();
}
