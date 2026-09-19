import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('bounded evidence transport preserves every JSON field and rejects invalid pages', () => {
  const script=fileURLToPath(new URL('./prime-workflow/test_evidence_transport.py',import.meta.url));
  const result=spawnSync(process.env.PRIME_AGENT_KERNEL_PYTHON || 'python3',[script],{encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr || String(result.error));
});

test('adapter contracts reject ambiguous predicates and report every invalid row', () => {
  const script=fileURLToPath(new URL('./prime-workflow/test_evidence_contract.py',import.meta.url));
  const result=spawnSync(process.env.PRIME_AGENT_KERNEL_PYTHON || 'python3',[script],{encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr || String(result.error));
});
