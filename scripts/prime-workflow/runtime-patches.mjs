import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Anchored, idempotent patches for the pinned dependency. Never overwrite a file wholesale.
export function runtimePatches(installRoot) {
  const changes = [];
  const patch = (relative, before, after, marker = after) => {
    const path = resolve(installRoot, relative);
    const prior = changes.find(c => c[0] === path);
    const source = prior?.[1] ?? readFileSync(path, 'utf8');
    if (source.includes(marker)) return;
    if (!source.includes(before) || source.indexOf(before) !== source.lastIndexOf(before)) throw new Error(`Pinned runtime anchor changed: ${relative}`);
    const data = source.replace(before, after);
    if (prior) prior[1] = data; else changes.push([path, data]);
  };
  patch('packages/agent/src/agent-loop.ts',
    'return { result, isError: false };',
    'return { result, isError: "isError" in result && result.isError === true };');
  patch('packages/coding-agent/src/core/system-prompt.ts',
    'import { buildChildAgentDoctrine,',
    'import { existsSync } from "node:fs";\nimport { workflowStatePath } from "./native-workflow.js";\nimport { buildChildAgentDoctrine,', 'import { workflowStatePath } from "./native-workflow.js";');
  patch('packages/coding-agent/src/core/system-prompt.ts',
    'const visibleSkills = skills.filter((skill) => !skill.disableModelInvocation);',
    'const nativeWorkflow = existsSync(workflowStatePath(cwd));\n\tconst visibleSkills = skills.filter((skill) => !skill.disableModelInvocation && (!nativeWorkflow || skill.name !== "agent_message"));', 'const nativeWorkflow = existsSync(workflowStatePath(cwd));');
  patch('packages/coding-agent/src/core/system-prompt.ts',
    'const appendSection = appendSystemPrompt ? `\\n\\n${appendSystemPrompt}` : "";',
    'const workflowDoctrine = existsSync(workflowStatePath(cwd)) ? "\\n\\nNative workflow communication uses immutable artifacts and workflow.complete receipts. Agent messaging is paused: do not call agent_message.send for readiness, replies, or completion. End admission turns with a short final answer. For task turns, inspect the completion receipt; retrying/failed is not success. Quote the accepted saved summary and preserve false, unknown, and conflicting findings." : "";\n\tconst appendSection = (appendSystemPrompt ? `\\n\\n${appendSystemPrompt}` : "") + workflowDoctrine;', 'Native workflow communication uses immutable artifacts');
  return changes;
}
