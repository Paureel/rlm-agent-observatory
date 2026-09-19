import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyPrimeWorkflow } from './apply-prime-workflow.mjs';

test('workflow installer supports a clean pinned bootstrap and is idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(),'workflow-install-'));
  try {
    const core=join(dir,'packages/coding-agent/src/core'); mkdirSync(join(core,'tools'),{recursive:true});
    const agent=join(dir,'packages/agent/src'); mkdirSync(agent,{recursive:true});
    writeFileSync(join(agent,'agent-loop.ts'),'return { result, isError: false };');
    writeFileSync(join(core,'system-prompt.ts'), 'import { buildChildAgentDoctrine,\nconst visibleSkills = skills.filter((skill) => !skill.disableModelInvocation);\n' + 'const appendSection = appendSystemPrompt ? `\\n\\n${appendSystemPrompt}` : "";');
    const path=join(core,'tools/ipython.ts');
    writeFileSync(path, 'import type { PythonSkillRuntimeInfo } from "../skills.js";\n    rlm = _PrimeAgentMissingRlm()\n\thostHandlers: this.options?.hostHandlers,\n');
    writeFileSync(join(core,'agent-session.ts'), '\t\t\t\t} catch {\n\t\t\t\t\t// An unattributed notice beats silence, so fall through to the injected path.');
    assert.equal(applyPrimeWorkflow(dir),9);
    assert.match(readFileSync(join(core,'agent-session.ts'),'utf8'), /Agent messaging is paused/);
    const code=readFileSync(path,'utf8');assert.match(code,/workflow.admit/);assert.match(code,/workflow.record_evidence/);assert.match(code,/createWorkflowHostHandlers/);
    assert.equal(applyPrimeWorkflow(dir),0);
    writeFileSync(join(core,'native-workflow.ts'),'user-owned edits');
    assert.throws(()=>applyPrimeWorkflow(dir),/unrecognized local changes/);
    assert.equal(readFileSync(join(core,'native-workflow.ts'),'utf8'),'user-owned edits');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
