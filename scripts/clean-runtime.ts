import { cleanRuntimeDirectory, resolveRuntimeDirectory } from "./run-state-store.js";

const DEFAULT_MAXIMUM_AGE_DAYS = 30;

function parseMaximumAgeDays(argv: readonly string[]): number {
  const index = argv.indexOf("--days");
  if (index === -1) return DEFAULT_MAXIMUM_AGE_DAYS;
  const value = Number(argv[index + 1]);
  if (!Number.isFinite(value) || value < 1 || value > 3_650) {
    throw new Error("--days must be a number from 1 to 3650.");
  }
  return value;
}

async function main(): Promise<void> {
  const maximumAgeDays = parseMaximumAgeDays(process.argv.slice(2));
  const runtime = resolveRuntimeDirectory();
  const removed = await cleanRuntimeDirectory(runtime, maximumAgeDays * 24 * 60 * 60 * 1_000);
  process.stdout.write(
    `Removed ${removed} finalized run director${removed === 1 ? "y" : "ies"} older than ${maximumAgeDays} days from ${runtime}.\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
