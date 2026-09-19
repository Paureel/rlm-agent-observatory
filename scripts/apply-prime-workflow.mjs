/** Install the versioned Recursopus workflow extension into the pinned, ignored Prime source. */
import { runtimePatches } from './prime-workflow/runtime-patches.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const digest = (value) => createHash('sha256').update(value).digest('hex');
export function applyPrimeWorkflow(installRoot = resolve(root, 'upstream/prime-agent')) {
  const source = resolve(root, 'scripts/prime-workflow');
  const stampPath = resolve(installRoot, '.recursopus-workflow-install.json');
  const stamp = existsSync(stampPath) ? JSON.parse(readFileSync(stampPath, 'utf8')) : {};
  const prototype = JSON.parse(readFileSync(resolve(source, 'prototype-hashes.json'), 'utf8'));
  const changes = runtimePatches(installRoot);
  for (const [name, target] of Object.entries({
    'native-workflow.ts': 'packages/coding-agent/src/core/native-workflow.ts',
    'workflow-runtime.ts': 'packages/coding-agent/src/core/workflow-runtime.ts',
    'workflow-validation.ts': 'packages/coding-agent/src/core/workflow-validation.ts',
    'workflow-evidence.ts': 'packages/coding-agent/src/core/workflow-evidence.ts',
    'native-workflow-cli.ts': 'packages/coding-agent/src/native-workflow-cli.ts',
  })) {
    const data = readFileSync(resolve(source, name), 'utf8');
    const path = resolve(installRoot, target);
    if (existsSync(path)) {
      const old = readFileSync(path, 'utf8');
      if (old === data) { stamp[target] = digest(data); continue; }
      if (![stamp[target], prototype[name]].includes(digest(old))) throw new Error(`Preserve unrecognized local changes before installing workflow extension: ${target}`);
    }
    changes.push([path, data]); stamp[target] = digest(data);
  }
  const ipython = resolve(installRoot, 'packages/coding-agent/src/core/tools/ipython.ts');
  let code = readFileSync(ipython, 'utf8');
  const original = code;
  const anchor = 'import type { PythonSkillRuntimeInfo } from "../skills.js";';
  if (!code.includes('import { createWorkflowHostHandlers }')) {
    if (!code.includes(anchor)) throw new Error('Pinned IPython import anchor changed');
    code = code.replace(anchor, 'import { createWorkflowHostHandlers } from "../native-workflow.js";\n' + anchor);
  }
  const bootstrap = readFileSync(resolve(source, 'bootstrap.py'), 'utf8').trimEnd();
  if (code.includes('class _PrimeNativeWorkflow:')) code = code.replace(/class _PrimeNativeWorkflow:[\s\S]*?workflow = _PrimeNativeWorkflow\(\)/, bootstrap);
  else {
    const marker = '    rlm = _PrimeAgentMissingRlm()';
    if (!code.includes(marker)) throw new Error('Pinned IPython bootstrap anchor changed');
    code = code.replace(marker, marker + '\n\n' + bootstrap);
  }
  if (!code.includes('...createWorkflowHostHandlers(this.cwd, this.options?.sessionId)')) {
    const marker = 'hostHandlers: this.options?.hostHandlers,';
    if (!code.includes(marker)) throw new Error('Pinned IPython host handler anchor changed');
    code = code.replace(marker, 'hostHandlers: { ...this.options?.hostHandlers, ...createWorkflowHostHandlers(this.cwd, this.options?.sessionId) },');
  }
  if (original !== code) changes.push([ipython, code]);
  const sessionPath = resolve(installRoot, 'packages/coding-agent/src/core/agent-session.ts');
  if (existsSync(sessionPath)) {
    const session = readFileSync(sessionPath, 'utf8');
    if (!session.includes('error instanceof Error && error.message === "Agent messaging is paused"')) {
      const anchor = '\t\t\t\t} catch {\n\t\t\t\t\t// An unattributed notice beats silence, so fall through to the injected path.';
      if (!session.includes(anchor)) throw new Error('Pinned child completion notification anchor changed');
      const replacement = '\t\t\t\t} catch (error) {\n\t\t\t\t\tif (error instanceof Error && error.message === "Agent messaging is paused") return;\n\t\t\t\t\t// An unattributed notice beats silence, so fall through to the injected path.';
      changes.push([sessionPath, session.replace(anchor, replacement)]);
    }
  }
  for (const [path, data] of changes) writeFileSync(path, data);
  writeFileSync(stampPath, JSON.stringify(stamp, null, 2) + '\n');
  return changes.length;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(`Installed workflow extension (${applyPrimeWorkflow()} changed files).`);
