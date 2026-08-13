import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import stripJsonComments from "strip-json-comments";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(resolve(repositoryRoot, "prime-agent.lock.json"), "utf8"));

function parseVersion(value) {
  const match = String(value ?? "").match(/\b(\d+\.\d+\.\d+)\b/);
  return match?.[1];
}

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

export function resolveCodexProtocolVersion() {
  const minimum = parseVersion(lock.openaiCodexProtocolVersion);
  if (!minimum) {
    throw new Error("prime-agent.lock.json must contain openaiCodexProtocolVersion as x.y.z.");
  }

  const command = process.platform === "win32" ? "codex.cmd" : "codex";
  const installed = spawnSync(command, ["--version"], { encoding: "utf8", shell: false });
  const installedVersion = installed.status === 0 ? parseVersion(installed.stdout) : undefined;
  return installedVersion && compareVersions(installedVersion, minimum) > 0 ? installedVersion : minimum;
}

export function mergePrimeOAuthCompatibility(config, protocolVersion) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("models.json must contain a JSON object.");
  }
  if (config.providers !== undefined && (!config.providers || typeof config.providers !== "object" || Array.isArray(config.providers))) {
    throw new Error('models.json field "providers" must contain a JSON object.');
  }

  const providers = config.providers ?? {};
  const provider = providers["openai-codex"];
  if (provider !== undefined && (!provider || typeof provider !== "object" || Array.isArray(provider))) {
    throw new Error('models.json provider "openai-codex" must contain a JSON object.');
  }
  if (provider?.headers !== undefined && (!provider.headers || typeof provider.headers !== "object" || Array.isArray(provider.headers))) {
    throw new Error('models.json field "openai-codex.headers" must contain a JSON object.');
  }

  const currentVersion = provider?.headers?.version;
  if (currentVersion === protocolVersion) return { config, changed: false };

  return {
    changed: true,
    config: {
      ...config,
      providers: {
        ...providers,
        "openai-codex": {
          ...provider,
          headers: {
            ...provider?.headers,
            version: protocolVersion,
          },
        },
      },
    },
  };
}

export function configurePrimeOAuthCompatibility({
  agentDir = process.env.PRIME_AGENT_CODING_AGENT_DIR || join(homedir(), ".prime", "agent"),
  protocolVersion = resolveCodexProtocolVersion(),
  output = process.stdout,
} = {}) {
  const modelsPath = resolve(agentDir, "models.json");
  const source = existsSync(modelsPath) ? readFileSync(modelsPath, "utf8") : undefined;
  const parsed = source === undefined ? { providers: {} } : JSON.parse(stripJsonComments(source));
  const merged = mergePrimeOAuthCompatibility(parsed, protocolVersion);

  if (!merged.changed) {
    output.write(`Prime OAuth compatibility already configured (${protocolVersion}).\n`);
    return { changed: false, modelsPath, protocolVersion };
  }

  mkdirSync(dirname(modelsPath), { recursive: true });
  const tempPath = `${modelsPath}.recursopus-${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(merged.config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });

  let backupPath;
  if (source !== undefined) {
    backupPath = `${modelsPath}.recursopus-backup-${Date.now()}`;
    renameSync(modelsPath, backupPath);
  }

  try {
    renameSync(tempPath, modelsPath);
  } catch (error) {
    if (backupPath && !existsSync(modelsPath)) renameSync(backupPath, modelsPath);
    throw error;
  }

  output.write(`Configured Prime openai-codex OAuth compatibility (${protocolVersion}) in ${modelsPath}.\n`);
  if (backupPath) output.write(`Preserved the previous configuration at ${backupPath}.\n`);
  return { changed: true, modelsPath, backupPath, protocolVersion };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  configurePrimeOAuthCompatibility();
}
