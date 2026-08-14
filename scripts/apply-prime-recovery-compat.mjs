import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

function applyReplacement(path, marker, original, patched) {
  const source = readFileSync(path, "utf8");
  if (source.includes(marker)) return false;
  if (!source.includes(original)) {
    throw new Error(`Prime compatibility patch could not locate its pinned source block in ${path}`);
  }
  writeFileSync(path, source.replace(original, patched), "utf8");
  return true;
}

export function applyPrimeRecoveryCompatibility(primeRoot) {
  const childProcessPath = resolve(primeRoot, "packages/coding-agent/src/utils/child-process.ts");
  const leasePath = resolve(primeRoot, "packages/coding-agent/src/core/session-lease.ts");
  const agentSessionPath = resolve(primeRoot, "packages/coding-agent/src/core/agent-session.ts");
  let changed = false;
  changed = applyReplacement(
    childProcessPath,
    "execFileSync(\"taskkill.exe\"",
    'import type { ChildProcess } from "node:child_process";',
    'import { execFileSync, type ChildProcess } from "node:child_process";',
  ) || changed;
  changed = applyReplacement(
    childProcessPath,
    "Fall back to Node's single-process signal",
    'export function signalProcessGroupOrProcess(pid: number, signal: NodeJS.Signals): void {\n\ttry {',
    `export function signalProcessGroupOrProcess(pid: number, signal: NodeJS.Signals): void {
\tif (process.platform === "win32") {
\t\ttry {
\t\t\texecFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
\t\t\t\tstdio: "ignore",
\t\t\t\twindowsHide: true,
\t\t\t});
\t\t\treturn;
\t\t} catch {
\t\t\t// Fall back to Node's single-process signal if taskkill cannot inspect
\t\t\t// the process tree or the target already exited.
\t\t}
\t}
\ttry {`,
  ) || changed;

  const originalReclaim = `function reclaimStaleLease(directory: string): boolean {
\tconst stalePath = \`\${directory}.stale-\${process.pid}-\${randomUUID()}\`;
\ttry {
\t\trenameSync(directory, stalePath);
\t} catch (error) {
\t\tif ((error as NodeJS.ErrnoException).code === "ENOENT") {
\t\t\treturn true;
\t\t}
\t\treturn false;
\t}
\trmSync(stalePath, { recursive: true, force: true });
\treturn true;
}`;
  const patchedReclaim = `function reclaimStaleLease(directory: string): boolean {
\tconst stalePath = \`\${directory}.stale-\${process.pid}-\${randomUUID()}\`;
\tfor (let attempt = 0; attempt < 8; attempt++) {
\t\ttry {
\t\t\trenameSync(directory, stalePath);
\t\t\trmSync(stalePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
\t\t\treturn true;
\t\t} catch (error) {
\t\t\tconst code = (error as NodeJS.ErrnoException).code;
\t\t\tif (code === "ENOENT") return true;
\t\t\tconst transientWindowsRename = process.platform === "win32"
\t\t\t\t&& (code === "EPERM" || code === "EACCES" || code === "EBUSY");
\t\t\tif (!transientWindowsRename) return false;
\t\t\tAtomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
\t\t}
\t}
\t// Windows can reject renaming an otherwise stale directory while antivirus
\t// or indexing has a short-lived handle open. The lease guard proves there is
\t// no competing acquirer, and the caller already proved the owner process dead.
\ttry {
\t\trmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
\t\treturn !existsSync(directory);
\t} catch {
\t\treturn false;
\t}
}`;
  changed = applyReplacement(
    leasePath,
    "transientWindowsRename",
    originalReclaim,
    patchedReclaim,
  ) || changed;
  changed = applyReplacement(
    leasePath,
    "windowsDestinationCollision",
    `\t\t\t\tconst code = (error as NodeJS.ErrnoException).code;
\t\t\t\tif (code !== "EEXIST" && code !== "ENOTEMPTY") {`,
    `\t\t\t\tconst code = (error as NodeJS.ErrnoException).code;
\t\t\t\tconst windowsDestinationCollision = process.platform === "win32"
\t\t\t\t\t&& existsSync(directory)
\t\t\t\t\t&& (code === "EPERM" || code === "EACCES" || code === "EBUSY");
\t\t\t\tif (code !== "EEXIST" && code !== "ENOTEMPTY" && !windowsDestinationCollision) {`,
  ) || changed;
  changed = applyReplacement(
    agentSessionPath,
    "controller-managed topology barrier intentionally suppresses",
    `\t\t\t\t} catch {
\t\t\t\t\t// An unattributed notice beats silence, so fall through to the injected path.
\t\t\t\t}`,
    `\t\t\t\t} catch (error) {
\t\t\t\t\tif (error instanceof Error && error.message === "Agent messaging is paused") {
\t\t\t\t\t\t// A controller-managed topology barrier intentionally suppresses
\t\t\t\t\t\t// child completion chatter. Injecting the notice directly would
\t\t\t\t\t\t// bypass that barrier and can flood the parent's action queue.
\t\t\t\t\t\treturn;
\t\t\t\t\t}
\t\t\t\t\t// An unattributed notice beats silence, so fall through to the injected path.
\t\t\t\t}`,
  ) || changed;
  return changed;
}
