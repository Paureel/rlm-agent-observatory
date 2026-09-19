import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyPrimeWorkflow } from "./apply-prime-workflow.mjs";
import { configurePrimeOAuthCompatibility } from "./configure-prime-oauth.mjs";
import { applyPrimeRecoveryCompatibility } from "./apply-prime-recovery-compat.mjs";
import { missingPrimeWorkspaceBuildArtifacts, primeWorkflowBuildIsCurrent, recordPrimeWorkflowBuild } from "./prime-workspace-build.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lockPath = resolve(repositoryRoot, "prime-agent.lock.json");
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
const installRoot = resolve(repositoryRoot, lock.installDirectory);
const args = new Set(process.argv.slice(2));

function fail(message) {
  process.stderr.write(`\nPrime Agent setup failed: ${message}\n`);
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd ?? repositoryRoot,
    env: options.env ?? process.env,
    encoding: options.capture ? "utf8" : undefined,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    shell: false,
  });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0 && !options.allowFailure) {
    const detail = options.capture ? `\n${result.stderr?.trim() || result.stdout?.trim() || ""}` : "";
    fail(`${command} ${commandArgs.join(" ")} exited with ${result.status}.${detail}`);
  }
  return result;
}

function capture(command, commandArgs, cwd = repositoryRoot) {
  return run(command, commandArgs, { cwd, capture: true }).stdout.trim();
}

function normalizedRepository(url) {
  return url
    .trim()
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git\/?$/, "")
    .replace(/\/$/, "")
    .toLowerCase();
}

if (process.env.RECURSOPUS_SKIP_PRIME_SETUP === "1" || process.env.RLM_OBSERVATORY_SKIP_PRIME_SETUP === "1") {
  const variable = process.env.RECURSOPUS_SKIP_PRIME_SETUP === "1"
    ? "RECURSOPUS_SKIP_PRIME_SETUP"
    : "RLM_OBSERVATORY_SKIP_PRIME_SETUP (legacy alias)";
  process.stdout.write(`Prime Agent setup skipped by ${variable}=1.\n`);
  process.exit(0);
}

if (!/^[0-9a-f]{40}$/i.test(lock.revision)) fail("prime-agent.lock.json must contain a full 40-character Git revision.");
if (relative(repositoryRoot, installRoot).replaceAll("\\", "/") !== "upstream/prime-agent") {
  fail("the dependency checkout must remain at the ignored upstream/prime-agent boundary.");
}

run("git", ["--version"]);

if (!existsSync(resolve(installRoot, ".git"))) {
  if (existsSync(installRoot)) fail(`${lock.installDirectory} exists but is not a Git checkout. Move it aside and retry.`);
  mkdirSync(dirname(installRoot), { recursive: true });
  process.stdout.write(`Cloning Prime Agent into ignored dependency directory ${lock.installDirectory}...\n`);
  // Clone with a populated default worktree. A no-checkout clone can report
  // the locked HEAD while leaving every source file absent when the pin happens
  // to match the default branch tip.
  run("git", ["clone", "--filter=blob:none", lock.repository, installRoot]);
}

const actualOrigin = capture("git", ["remote", "get-url", "origin"], installRoot);
if (normalizedRepository(actualOrigin) !== normalizedRepository(lock.repository)) {
  fail(`${lock.installDirectory} points to ${actualOrigin}, not the locked upstream ${lock.repository}.`);
}

const currentRevision = capture("git", ["rev-parse", "HEAD"], installRoot);
if (currentRevision !== lock.revision) {
  const dirty = capture("git", ["status", "--porcelain"], installRoot);
  if (dirty) fail(`${lock.installDirectory} has local changes. Preserve or remove them before switching revisions.`);

  const hasRevision = run("git", ["cat-file", "-e", `${lock.revision}^{commit}`], {
    cwd: installRoot,
    capture: true,
    allowFailure: true,
  }).status === 0;
  if (!hasRevision) run("git", ["fetch", "--depth=1", "origin", lock.revision], { cwd: installRoot });
  run("git", ["checkout", "--detach", lock.revision], { cwd: installRoot });
}

const upstreamPackage = JSON.parse(readFileSync(resolve(installRoot, "package.json"), "utf8"));
if (upstreamPackage.version !== lock.version) {
  fail(`locked revision reports Prime Agent ${upstreamPackage.version}; expected ${lock.version}.`);
}

const runtimeEntry = resolve(installRoot, "node_modules", "tsx", "dist", "cli.mjs");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
if (!existsSync(runtimeEntry) || args.has("--force")) {
  process.stdout.write("Installing the pinned Prime Agent workspace dependencies (lifecycle scripts disabled)...\n");
  run(npmCommand, ["ci", "--include=dev", "--ignore-scripts"], {
    cwd: installRoot,
    env: { ...process.env, HUSKY: "0" },
  });
}

const workflowChanged = applyPrimeWorkflow(installRoot);
const compatibilityChanged = applyPrimeRecoveryCompatibility(installRoot);
if (compatibilityChanged) {
  process.stdout.write("Applied Recursopus Windows worker-recovery compatibility to the pinned Prime checkout.\n");
}

const workflowBuildOutdated = !primeWorkflowBuildIsCurrent(installRoot);
const missingBuildArtifacts = missingPrimeWorkspaceBuildArtifacts(installRoot);
if (args.has("--force") || workflowChanged || workflowBuildOutdated || compatibilityChanged || missingBuildArtifacts.length > 0) {
  const reason = (workflowChanged || workflowBuildOutdated) ? "workflow runtime changed" : compatibilityChanged
    ? "compatibility source changed"
    : missingBuildArtifacts.length > 0
      ? `missing ${missingBuildArtifacts.join(", ")}`
      : "forced setup";
  process.stdout.write(`Building the pinned Prime Agent workspace (${reason})...\n`);
  run(npmCommand, ["run", "build"], {
    cwd: resolve(installRoot, "packages", "tui"),
    env: { ...process.env, HUSKY: "0" },
  });
  // Prime's root build regenerates the model catalog from live third-party
  // APIs. That makes a pinned checkout non-reproducible and can introduce
  // models the pinned TypeScript types do not understand. Compile the pinned
  // catalog snapshot directly instead.
  run(npmCommand, ["exec", "--", "tsgo", "-p", "tsconfig.build.json"], {
    cwd: resolve(installRoot, "packages", "ai"),
    env: { ...process.env, HUSKY: "0" },
  });
  run(npmCommand, ["run", "build"], {
    cwd: resolve(installRoot, "packages", "agent"),
    env: { ...process.env, HUSKY: "0" },
  });
  recordPrimeWorkflowBuild(installRoot);
}

const remainingBuildArtifacts = missingPrimeWorkspaceBuildArtifacts(installRoot);
if (remainingBuildArtifacts.length > 0) {
  fail(`Prime Agent workspace build did not produce ${remainingBuildArtifacts.join(", ")}.`);
}

try {
  configurePrimeOAuthCompatibility();
} catch (error) {
  process.stderr.write(
    `Warning: Prime OAuth compatibility could not be configured: ${error instanceof Error ? error.message : String(error)}\n` +
      "Run `npm run configure:prime-oauth` after correcting ~/.prime/agent/models.json.\n",
  );
}

process.stdout.write(`Prime Agent ${lock.version} ready at ${lock.installDirectory} (${lock.revision.slice(0, 12)}).\n`);
