import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(resolve(root, "prime-agent.lock.json"), "utf8"));
const checkout = resolve(root, lock.installDirectory);
const results = [];

function check(label, ok, detail) {
  results.push({ label, ok, detail });
}

const nodeMajorMinor = process.versions.node.split(".").slice(0, 2).map(Number);
check("Node.js", nodeMajorMinor[0] > 22 || (nodeMajorMinor[0] === 22 && nodeMajorMinor[1] >= 13), process.versions.node);

const gitVersion = spawnSync("git", ["--version"], { cwd: root, encoding: "utf8" });
check("Git", gitVersion.status === 0, gitVersion.stdout.trim() || gitVersion.stderr.trim() || "not found");

const boundary = spawnSync(process.execPath, [resolve(root, "scripts/check-upstream-boundary.mjs")], { cwd: root, encoding: "utf8" });
check("Repository boundary", boundary.status === 0, (boundary.stdout || boundary.stderr).trim());

check("Prime Agent checkout", existsSync(resolve(checkout, ".git")), lock.installDirectory);
if (existsSync(resolve(checkout, ".git"))) {
  const revision = spawnSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" });
  const actual = revision.stdout.trim();
  check("Pinned revision", actual === lock.revision, actual || "unreadable");
  check("Prime runtime", existsSync(resolve(checkout, "node_modules/tsx/dist/cli.mjs")), "tsx CLI");
}

for (const result of results) {
  process.stdout.write(`${result.ok ? "PASS" : "FAIL"}  ${result.label.padEnd(22)} ${result.detail}\n`);
}

if (results.some((result) => !result.ok)) {
  process.stderr.write("\nRun `npm run setup:prime` to repair the dependency checkout, then run the doctor again.\n");
  process.exit(1);
}

process.stdout.write("\nRLM Agent Observatory is ready. Use `npm run dev`, or `npm run build` followed by `npm start` for production.\n");
