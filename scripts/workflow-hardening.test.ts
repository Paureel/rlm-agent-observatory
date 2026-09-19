import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runtimeName, runtimePhase, memoryFreePercent, concurrencyLimit, sessionReadyForWork } from '../upstream/prime-agent/packages/coding-agent/src/core/workflow-runtime.js';
import { validateWorkflowSpec, createWorkflow, readWorkflow, mutateWorkflow, dispatchWorkflowTasks, claimWorkflowTask, completeWorkflowTask, type WorkflowSpec } from '../upstream/prime-agent/packages/coding-agent/src/core/native-workflow.js';
import { validateResultContract, type ResultContract } from '../upstream/prime-agent/packages/coding-agent/src/core/workflow-validation.js';
import type { Skill } from '../upstream/prime-agent/packages/coding-agent/src/core/skills.js';
import { buildSystemPrompt } from '../upstream/prime-agent/packages/coding-agent/src/core/system-prompt.js';
import { reconcileSessionLifecycles, normalizeRlmChildUpdate, normalizeConnectionEvent, applyDashboardPayload } from './prime-daemon-contract.js';
import type { DashboardSnapshot } from '../app/lib/prime-telemetry.js';
import type { SessionSummary } from '../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js';
import type { AgentConnectionEvent, AgentConnectionRlmChildAgentSnapshot } from '../upstream/prime-agent/packages/coding-agent/src/modes/agent-connection/types.js';
import { projectNativeWorkflow } from './native-workflow-telemetry.js';
import { opaqueId } from './prime-daemon-contract.js';

const contract: ResultContract = {
  maxAttempts: 2,
  checks: [{ id: 'typed-missingness-invariant', rule: { op: 'truth', value: { source: 'output', path: 'pair.json', pointer: '/invariant_pass' }, rule: { all: [
    { op: 'eq', left: { source: 'input', path: 'input.json', pointer: '/rna_available' }, right: { value: false } },
    { op: 'eq', left: { source: 'output', path: 'pair.json', pointer: '/contrast' }, right: { source: 'input', path: 'input.json', pointer: '/label' } },
  ] } } }], summary: { path: 'pair.json', pointer: '/summary' },
};
async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), 'workflow-hardening-'));
  await writeFile(join(cwd, 'input.json'), JSON.stringify({ rna_available: false, label: 'conditional', text: 'Missing RNA' }));
  const spec: WorkflowSpec = { schema: 'prime-workflow@1', id: 'contract-test', cwd, roles: [{ id: 'root', name: 'root', parent: null, depth: 0 }], tasks: [
    { id: 'pair', role: 'root', dependsOn: [], inputs: ['input.json'], outputs: ['pair.json'], prompt: 'Compare typed facts', replaySafe: true, resultContract: contract },
    { id: 'join', role: 'root', dependsOn: ['pair'], inputs: [], outputs: ['join.json'], prompt: 'Join accepted versions' },
  ], maxConcurrent: 4, taskTimeoutMs: 1000, maxDispatches: 2, bootstrapPrompt: 'test', model: { provider: 'faux', id: 'faux', thinking: 'max' } };
  const path = join(cwd, '.prime-workflow/state.json'); await createWorkflow(path, spec);
  await mutateWorkflow(path, s => { s.bindings.root = { sessionId: 'root', activeSessionId: 'root' }; });
  const complete = async (data: unknown, summary = 'Saved result matches typed inputs') => {
    await dispatchWorkflowTasks(path, new Set(['root'])); const packet = await claimWorkflowTask(path, 'root', 'pair');
    await writeFile(join(cwd, 'pair.json'), JSON.stringify(data));
    return { result: await completeWorkflowTask(path, 'root', 'pair', summary, packet.attemptId), packet };
  };
  return { cwd, path, spec, complete, cleanup: () => rm(cwd, { recursive: true, force: true }) };
}

test('156-role L0–L4 preflight bounds every runtime name and preserves logical identity', async () => {
  const f = await fixture(); try {
    const roles = [f.spec.roles[0]];
    for (let a = 0; a < 5; a++) {
      const id = `regime-${a}`; roles.push({ id, name: `ola156-${id}`, parent: 'root', depth: 1 });
      for (let b = 0; b < 2; b++) {
        const pair = `${id}-pair-${b}`; roles.push({ id: pair, name: pair, parent: id, depth: 2 });
        for (let c = 0; c < 2; c++) {
          const sample = `${pair}-case-${c}`; roles.push({ id: sample, name: sample, parent: pair, depth: 3 });
          for (let d = 0; d < 6; d++) roles.push({ id: `${sample}-specialist-${d}`, name: 'very-long-shared-hierarchical-prefix-'.repeat(5) + `${sample}-${d}`, parent: sample, depth: 4 });
        }
      }
    }
    const validated = validateWorkflowSpec({ ...f.spec, roles });
    assert.equal(validated.roles.length, 156); assert.equal(new Set(validated.roles.map(r => r.name)).size, 156);
    assert(validated.roles.every(r => Array.from(r.name).length <= 64));
    assert.deepEqual(validated.roles.map(r => r.id), roles.map(r => r.id));
    assert.deepEqual(validateWorkflowSpec(validated), validated);
    assert(runtimeName('😀'.repeat(90)).length <= 64); // Prime counts UTF-16 units.
    assert(!runtimeName('😀'.repeat(90)).includes('�'));
    assert.throws(() => runtimeName(' \n '), /Invalid/);
    await createWorkflow(f.path, f.spec); // unchanged manifest resumes safely
  } finally { await f.cleanup(); }
});

test('macOS uses reclaimable-memory pressure; unknown or low pressure reduces admissions', () => {
  assert.equal(memoryFreePercent('darwin', 'System-wide memory free percentage: 76%', 70e6, 32e9), 76);
  assert.equal(concurrencyLimit(24, 76), 24); assert.equal(concurrencyLimit(24, 25), 12);
  assert.equal(concurrencyLimit(24, memoryFreePercent('darwin', 'bad output', 20e9, 32e9)), 1);
  assert.equal(memoryFreePercent('linux', '', 4, 8), 50);
  assert.equal(memoryFreePercent('darwin', 'memory free percentage: 101%', 1, 2), undefined);
});

test('restart retains deadline; save window blocks dispatch without forging completion', async () => {
  const f = await fixture(); try {
    const policy = { maxWorkMs: 1000, drainMs: 1000 };
    assert.equal(runtimePhase('2026-01-01T00:00:00Z', policy, Date.parse('2026-01-01T00:00:01Z')), 'drain');
    assert.equal(runtimePhase('2026-01-01T00:00:00Z', policy, Date.parse('2026-01-01T00:00:02Z')), 'stop');
    await mutateWorkflow(f.path, s => { s.spec.runtimePolicy = policy; s.createdAt = '2026-01-01T00:00:00Z'; });
    assert.deepEqual(await dispatchWorkflowTasks(f.path, new Set(['root'])), []);
    assert.equal((await readWorkflow(f.path)).tasks[0].state, 'pending');
  } finally { await f.cleanup(); }
});

test('wrong invariant flag is rejected, downstream blocked, original evidence kept and bounded correction admitted', async () => {
  const f = await fixture(); try {
    const wrong = { invariant_pass: 'missing RNA'.includes('missing rna'), contrast: 'conditional', summary: 'Saved result matches typed inputs' };
    const first = await f.complete(wrong); assert.equal(first.result.state, 'retrying');
    const rejected = (await readWorkflow(f.path)).tasks[0].history![0].artifacts[0];
    assert.deepEqual(JSON.parse(await readFile(rejected.path, 'utf8')), wrong);
    assert.equal((await readWorkflow(f.path)).tasks[1].state, 'pending');
    const second = await f.complete({ ...wrong, invariant_pass: true }); assert.equal(second.result.state, 'complete');
    assert((second.packet.validationFailures as string[])[0].includes('typed-missingness'));
    await assert.rejects(completeWorkflowTask(f.path, 'root', 'pair', wrong.summary, first.packet.attemptId), /Stale/);
    const next = await dispatchWorkflowTasks(f.path, new Set(['root'])); assert.equal(next[0].id, 'join');
    assert.notEqual(next[0].boundInputs[0].sha256, rejected.sha256);
    assert.equal(JSON.parse(await readFile(rejected.path, 'utf8')).invariant_pass, false);
  } finally { await f.cleanup(); }
});

test('summary contradictions exhaust correction budget; false and missing stay distinguishable', async () => {
  const f = await fixture(); try {
    const data = { invariant_pass: true, contrast: 'conditional', summary: 'The stored summary says this' };
    assert.equal((await f.complete(data, 'A different public success claim')).result.state, 'retrying');
    assert.equal((await f.complete(data, 'A different public success claim')).result.state, 'failed');
    const state = await readWorkflow(f.path); assert.equal(state.tasks[0].history?.length, 2);
    assert.equal(state.tasks[1].state, 'pending'); assert.deepEqual(await dispatchWorkflowTasks(f.path, new Set(['root'])), []);
  } finally { await f.cleanup(); }
});

test('legitimate false results pass typed contracts; missing fields cannot be silently false', async () => {
  const f = await fixture(); try {
    const data = { invariant_pass: false, contrast: 'different', summary: 'Preserved mismatch in the result' };
    assert.equal((await f.complete(data, data.summary)).result.state, 'complete');
  } finally { await f.cleanup(); }
  const g = await fixture(); try {
    const data = { invariant_pass: false, summary: 'Preserved mismatch in the result' };
    const result = await g.complete(data, data.summary); assert.equal(result.result.state, 'retrying');
    assert.match((result.result.failures as string[]).join(), /Missing field/);
  } finally { await g.cleanup(); }
  assert.throws(() => validateResultContract({ checks: [{ id: 'bad', rule: { op: 'eq', left: { source: 'input', path: 'undeclared', pointer: '/x' }, right: { value: true } } }] }, [], ['out']), /undeclared/);
});

test('native workflow doctrine selects artifacts for ordinary and custom prompts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'native-doctrine-')); try {
    const skills = [{ name: 'agent_message', description: 'Messaging', filePath: join(dir,'SKILL.md'), baseDir: dir, sourceInfo: { kind: 'user' }, disableModelInvocation: false, kind: 'python', python: { importName: 'agent_message', packagePath: dir, pyprojectPath: join(dir,'pyproject.toml') } }] as Skill[];
    const before = buildSystemPrompt({ cwd: dir, rlmDepth: 2, skills }); assert(before.includes('reply explicitly with `await agent_message.send')); assert(!before.includes('Agent messaging is paused:'));
    await mkdir(join(dir, '.prime-workflow')); await writeFile(join(dir, '.prime-workflow/state.json'), '{}');
    for (const customPrompt of [undefined, 'Custom task']) {
      const prompt = buildSystemPrompt({ cwd: dir, rlmDepth: 2, customPrompt, skills });
      assert(prompt.includes('Agent messaging is paused: do not call agent_message.send'));
      assert(!prompt.includes('reply explicitly with `await agent_message.send'));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('completed-turn child remains resident across repeated tasks, archived only after authoritative removal', () => {
  const child = { id: 'child', activeSessionId: 'child-active', status: 'done', sessionName: 'worker', label: 'Worker task' } as AgentConnectionRlmChildAgentSnapshot;
  let snapshot: DashboardSnapshot = { rootAgentId: 'root', agents: [], statuses: [], messages: [], tools: [], tasks: [], usage: [] };
  snapshot = normalizeRlmChildUpdate('run', 'root', snapshot, child, '2026-01-01T00:00:00Z').reduce(applyDashboardPayload, snapshot);
  assert.equal(snapshot.agents[0].lifecycle, 'unknown');
  const roster = [{ activeSessionId: 'child-active', sessionId: 'session', lifecycle: 'live', isStreaming: true }] as SessionSummary[];
  snapshot = reconcileSessionLifecycles(snapshot, roster, '2026-01-01T00:00:01Z'); assert.equal(snapshot.agents[0].lifecycle, 'live');
  snapshot = normalizeRlmChildUpdate('run', 'root', snapshot, child, '2026-01-01T00:00:02Z').reduce(applyDashboardPayload, snapshot);
  assert.equal(snapshot.agents[0].lifecycle, 'live');
  assert.equal(snapshot.agents[0].activeSessionId, opaqueId('active', 'child-active'));
  assert.equal(reconcileSessionLifecycles(snapshot, [], '2026-01-01T00:00:03Z').agents[0].lifecycle, 'archived');
});

test('legacy Python structured errors override false transport flags without prose guessing', () => {
  const payloads = normalizeConnectionEvent('run', 'root', { type: 'session_event', event: { type: 'tool_execution_end', toolCallId: 'call', toolName: 'ipython', isError: false, result: { details: { status: 'error', error: { ename: 'RuntimeError' } }, content: [] } } } as unknown as AgentConnectionEvent, '2026-01-01T00:00:00Z');
  assert(payloads.some(p => p.type === 'tool.upsert' && p.tool.phase === 'failed'));
});


test('deadline interruption is needs-attention in the dashboard, never phantom ongoing work', async () => {
  const f = await fixture(); try {
    await dispatchWorkflowTasks(f.path, new Set(['root'])); await claimWorkflowTask(f.path,'root','pair');
    await mutateWorkflow(f.path,s => { s.events.push({at:new Date().toISOString(),taskId:'',type:'runtime_deadline',detail:'Stopped owned sessions'}); });
    const state = await readWorkflow(f.path);
    const snapshot: DashboardSnapshot = {rootAgentId:'node',agents:[{id:'node',sessionId:'root',activeSessionId:'root',depth:0,kind:'root',label:'Director',lifecycle:'archived'}],statuses:[],messages:[],tools:[],tasks:[],usage:[]};
    const result = projectNativeWorkflow(snapshot,state);
    assert.equal(result.workflow?.status,'needs_attention');assert.equal(result.statuses[0].mode,'failed');
    assert.equal(result.workflow?.completedTasks,0);assert(result.workflow?.timeline?.every(t=>t.endedAt));
    assert.equal(state.tasks[0].state,'running'); // Original incomplete claim retained for diagnosis.
  } finally { await f.cleanup(); }
});


test('starting/recovering workers reserve capacity and cannot receive scientific tasks', () => {
  assert.equal(sessionReadyForWork({workerState:'starting'}),false);
  assert.equal(sessionReadyForWork({workerState:'recovering'}),false);
  assert.equal(sessionReadyForWork({workerState:'failed'}),false);
  assert.equal(sessionReadyForWork({workerState:'ready',isRunningTools:true}),false);
  assert.equal(sessionReadyForWork({workerState:'ready'}),true);
});


test('adapter transport configuration validates before workflow creation', async () => {
  const f=await fixture();try {
    for(const taskTransport of [null,{}, {kind:'shell',instructions:'run'}, {kind:'adapter',instructions:' '}, {kind:'adapter',instructions:'x'.repeat(16001)}])
      assert.throws(()=>validateWorkflowSpec({...f.spec,taskTransport}), /task transport/);
    const taskTransport={kind:'adapter',instructions:'Use bounded JSON evidence commands'};
    assert.deepEqual(validateWorkflowSpec({...f.spec,taskTransport}).taskTransport,taskTransport);
  }finally {await f.cleanup();}
});
