import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BASE_RESTART_DELAY_MS = 500;
const MAX_RESTART_DELAY_MS = 30_000;
const STABLE_PROCESS_MS = 5 * 60_000;
const DEFAULT_BRIDGE_HEAP_MB = 8 * 1024;

export function bridgeNodeOptions(existing = "", configuredHeap?: string): string {
  const parsed = Number(configuredHeap ?? DEFAULT_BRIDGE_HEAP_MB);
  const heapMb = Number.isInteger(parsed) && parsed >= 1_024 && parsed <= 65_536
    ? parsed
    : DEFAULT_BRIDGE_HEAP_MB;
  const withoutHeap = existing
    .replace(/(?:^|\s)--max-old-space-size(?:=|\s+)\d+(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${withoutHeap}${withoutHeap ? " " : ""}--max-old-space-size=${heapMb}`;
}

export function bridgeChildEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...environment,
    NODE_OPTIONS: bridgeNodeOptions(
      environment.NODE_OPTIONS,
      environment.RECURSOPUS_BRIDGE_HEAP_MB,
    ),
  };
}

export function bridgeRestartDelay(consecutiveFailures: number): number {
  return Math.min(
    MAX_RESTART_DELAY_MS,
    BASE_RESTART_DELAY_MS * (2 ** Math.max(0, Math.min(6, consecutiveFailures - 1))),
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function supervise(command: string, args: readonly string[]): Promise<number> {
  let stopping = false;
  let child: ChildProcess | undefined;
  let consecutiveFailures = 0;

  const stop = (): void => {
    stopping = true;
    child?.kill();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.once("SIGHUP", stop);

  while (!stopping) {
    const startedAt = Date.now();
    child = spawn(command, [...args], {
      cwd: process.cwd(),
      env: bridgeChildEnvironment(),
      windowsHide: true,
      stdio: ["ignore", "inherit", "inherit"],
    });
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolveExit) => {
      let settled = false;
      const finish = (value: { code: number | null; signal: NodeJS.Signals | null; error?: Error }): void => {
        if (settled) return;
        settled = true;
        resolveExit(value);
      };
      child!.once("error", (error) => finish({ code: null, signal: null, error }));
      child!.once("exit", (code, signal) => finish({ code, signal }));
    });
    child = undefined;
    if (stopping) break;

    const lifetime = Date.now() - startedAt;
    consecutiveFailures = lifetime >= STABLE_PROCESS_MS ? 1 : consecutiveFailures + 1;
    const waitMs = bridgeRestartDelay(consecutiveFailures);
    const detail = result.error?.message
      ?? `code=${result.code ?? "null"}${result.signal ? ` signal=${result.signal}` : ""}`;
    process.stderr.write(
      `[recursopus] telemetry bridge exited (${detail}); restarting in ${waitMs}ms `
      + `(attempt ${consecutiveFailures}).\n`,
    );
    await delay(waitMs);
  }
  return 0;
}

async function main(): Promise<void> {
  const separator = process.argv.indexOf("--");
  const command = separator >= 0 ? process.argv[separator + 1] : undefined;
  const args = separator >= 0 ? process.argv.slice(separator + 2) : [];
  if (!command) throw new Error("Usage: bridge-supervisor -- <command> [args...]");
  process.exitCode = await supervise(command, args);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
