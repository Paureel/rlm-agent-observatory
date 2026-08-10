import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(resolve(repositoryRoot, "prime-agent.lock.json"), "utf8"));

function git(args) {
  return spawnSync("git", args, { cwd: repositoryRoot, encoding: "utf8" });
}

const tracked = git(["ls-files", "--", "upstream/prime-agent"]);
if (tracked.status !== 0) throw new Error(tracked.stderr.trim() || "Unable to inspect tracked files.");
if (tracked.stdout.trim()) {
  process.stderr.write("Repository boundary violation: Prime Agent files are tracked by the observatory repository:\n");
  process.stderr.write(tracked.stdout);
  process.exit(1);
}

const ignored = git(["check-ignore", "--no-index", "--quiet", `${lock.installDirectory}/package.json`]);
if (ignored.status !== 0) {
  process.stderr.write(`Repository boundary violation: ${lock.installDirectory} is not ignored.\n`);
  process.exit(1);
}

if (lock.installDirectory !== "upstream/prime-agent" || !/^[0-9a-f]{40}$/i.test(lock.revision)) {
  process.stderr.write("Repository boundary violation: the Prime Agent lock is not pinned to the approved ignored path and full revision.\n");
  process.exit(1);
}

process.stdout.write("Boundary check passed: the pinned Prime Agent checkout is ignored and untracked.\n");
