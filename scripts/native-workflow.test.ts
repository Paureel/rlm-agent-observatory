import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkflow, readWorkflow, mutateWorkflow, dispatchWorkflowTasks, claimWorkflowTask,
  completeWorkflowTask, admitWorkflowRole, reconcileWorkflowConditions, recoverWorkflowCapability,
  stopWorkflowDiscovery, recordWorkflowEvidence, type WorkflowSpec, type WorkflowTaskSpec,
} from '../upstream/prime-agent/packages/coding-agent/src/core/native-workflow.js';
import { resolveFieldEvidence, type FieldEvidence } from '../upstream/prime-agent/packages/coding-agent/src/core/workflow-evidence.js';
import { opaqueId } from './prime-daemon-contract.js';
import { projectNativeWorkflow } from './native-workflow-telemetry.js';
import { NativeWorkflowMonitor } from './native-workflow-monitor.js';
import { projectDashboardSnapshot } from '../app/lib/telemetry-projection.js';
import { summarizeTimelineSpans } from '../app/lib/timeline-spans.js';
import { mergeDashboardSnapshotHistory } from '../app/lib/prime-telemetry.js';
import { PrimeDaemonBridge } from './prime-daemon-bridge.js';
import type { DashboardSnapshot } from '../app/lib/prime-telemetry.js';

async function fixture(tasks?: WorkflowTaskSpec[]) {
  const cwd = await mkdtemp(join(tmpdir(), 'recursive-workflow-'));
  await mkdir(join(cwd,'results')); await writeFile(join(cwd,'input.json'), '{"synthetic":true}');
  const task = (id: string, dependsOn: string[] = [], extra = {}): WorkflowTaskSpec => ({ id, role:'root', dependsOn, inputs:['input.json'], outputs:[`results/${id}.json`], prompt:id, replaySafe:true, ...extra });
  const spec: WorkflowSpec = { schema:'prime-workflow@1', id:'test', cwd, roles:[{id:'root',name:'root',parent:null,depth:0}], tasks:tasks ?? [task('probe',[],{capability:{key:'expression',maxAttempts:2,retryDelayMs:0}}),task('plan',['probe'],{requiresCapabilities:['expression']}),task('final',['plan'],{joinDescendants:true,allowSkippedDependencies:true,kind:'final'})], maxConcurrent:4, taskTimeoutMs:1000,maxDispatches:2,bootstrapPrompt:'Ready',model:{provider:'faux',id:'faux',thinking:'max'},admissionPolicy:{maxRoles:8,maxDepth:3} };
  const path=join(cwd,'.prime-workflow/state.json'); await createWorkflow(path,spec);
  await mutateWorkflow(path,s=>{s.bindings.root={sessionId:'root',activeSessionId:'root'};});
  const finish = async (id:string,data:unknown, role='root') => { await dispatchWorkflowTasks(path,new Set([role])); const packet=await claimWorkflowTask(path,role,id);await writeFile(join(cwd,`results/${id}.json`),JSON.stringify(data)); return completeWorkflowTask(path,role,id,'Actual test output saved with evidence',packet.attemptId); };
  return {cwd,path,spec,task,finish, cleanup:()=>rm(cwd,{recursive:true,force:true})};
}

test('capability retries preserve failed evidence, block consumers, then release fresh versions',async()=>{
  const f=await fixture(); try {
    const first=await f.finish('probe',{available:false,retryable:true,reason:'Injected transient expression store outage'});
    assert.equal(first.state,'retrying');
    let s=await readWorkflow(f.path);assert.equal(s.tasks[1].state,'pending');assert.equal(s.tasks[0].history?.length,1);
    const old=s.tasks[0].history![0].artifacts[0];
    await f.finish('probe',{available:true,retryable:false,reason:'Expression store recovered',needs_specialist:true});
    await dispatchWorkflowTasks(f.path,new Set(['root']));s=await readWorkflow(f.path);
    assert.equal(s.tasks[1].state,'dispatched');assert.notEqual(s.tasks[1].boundInputs.find(a=>a.producerTaskId==='probe')?.sha256,old.sha256);
    assert.equal(JSON.parse(await readFile(old.path,'utf8')).available,false);
  } finally {await f.cleanup();}
});

test('runtime role admission reaches L3, is idempotent, bounded, parent-owned and join-aware',async()=>{
  const f=await fixture();try {
    await f.finish('probe',{available:true,retryable:false,reason:'Synthetic assays available',needs_specialist:true});
    await dispatchWorkflowTasks(f.path,new Set(['root']));await claimWorkflowTask(f.path,'root','plan');
    const trigger={taskId:'probe',logicalPath:'results/probe.json',pointer:'/needs_specialist',equals:true};
    let parent='root', parentTask='plan';
    for(let depth=1;depth<=3;depth++){
      const role={id:`L${depth}`,name:`level-${depth}`,parent,depth};
      const task=f.task(`plan${depth}`,['probe',parentTask],{role:role.id,requiresCapabilities:['expression']});
      await admitWorkflowRole(f.path,parent,role,[task],trigger);
      assert.equal((await admitWorkflowRole(f.path,parent,role,[task],trigger)).replay,true);
      await assert.rejects(admitWorkflowRole(f.path,'stranger',role,[task],trigger),/authorized/);
      await writeFile(join(f.cwd,`results/${parentTask}.json`),'{}');
      const p=(await readWorkflow(f.path)).tasks.find(t=>t.id===parentTask)!;
      await completeWorkflowTask(f.path,parent,parentTask,'Finished planning the direct specialist',p.attemptId);
      await mutateWorkflow(f.path,s=>{s.bindings[role.id]={sessionId:role.id,activeSessionId:role.id};});
      await dispatchWorkflowTasks(f.path,new Set(['root',role.id]));
      assert.equal((await readWorkflow(f.path)).tasks.find(t=>t.id==='final')?.state,'pending');
      await claimWorkflowTask(f.path,role.id,task.id); parent=role.id;parentTask=task.id;
    }
    await assert.rejects(admitWorkflowRole(f.path,parent,{id:'L4',name:'level-4',parent,depth:4},[f.task('plan4',['probe',parentTask],{role:'L4'})],trigger),/bound/);
    await writeFile(join(f.cwd,`results/${parentTask}.json`),'{}');await completeWorkflowTask(f.path,parent,parentTask,'Completed deepest specialist output');
    const final=await dispatchWorkflowTasks(f.path,new Set(['root']));assert.equal(final[0].id,'final');assert.equal(final[0].boundInputs.filter(a=>a.producerTaskId?.startsWith('plan')).length,4);
    const resumed=await createWorkflow(f.path,f.spec);assert.equal(resumed.spec.roles.length,4);
  }finally{await f.cleanup();}
});

test('false conditions skip without a session; absent fields fail instead of silently skipping',async()=>{
  const f=await fixture();try{
    await f.finish('probe',{available:true,retryable:false,reason:'No extra assay required',optional:false});
    await mutateWorkflow(f.path,s=>{s.spec.roles.push({id:'unused',name:'unused',parent:'root',depth:1});s.tasks.push({...f.task('unused',['probe'],{role:'unused',when:{taskId:'probe',logicalPath:'results/probe.json',pointer:'/optional',equals:true}}),state:'pending',dispatches:0,boundInputs:[],artifacts:[]});});
    await reconcileWorkflowConditions(f.path);assert.equal((await readWorkflow(f.path)).tasks.at(-1)?.state,'skipped');assert.equal((await readWorkflow(f.path)).bindings.unused,undefined);
    await mutateWorkflow(f.path,s=>{s.tasks.push({...f.task('typo',['probe'],{when:{taskId:'probe',logicalPath:'results/probe.json',pointer:'/missing',equals:false}}),state:'pending',dispatches:0,boundInputs:[],artifacts:[]});});
    await reconcileWorkflowConditions(f.path);assert.equal((await readWorkflow(f.path)).tasks.at(-1)?.state,'failed');
  }finally{await f.cleanup();}
});

test('stop skips discovery and unnecessary consumers but preserves active saves and final review',async()=>{
  const f=await fixture();try{
    await f.finish('probe',{available:true,retryable:false,reason:'Ready for bounded work'});
    await dispatchWorkflowTasks(f.path,new Set(['root']));const p=await claimWorkflowTask(f.path,'root','plan');
    await mutateWorkflow(f.path,s=>{s.tasks.push({...f.task('extra',['plan'],{kind:'discovery'}),state:'pending',dispatches:0,boundInputs:[],artifacts:[]});s.tasks.find(t=>t.id==='final')!.dependsOn.push('extra');});
    await stopWorkflowDiscovery(f.path,'root','root','No further discovery is justified');
    assert.equal((await readWorkflow(f.path)).tasks.find(t=>t.id==='plan')?.state,'running');
    await writeFile(join(f.cwd,'results/plan.json'),'{}');await completeWorkflowTask(f.path,'root','plan','Active save safely completed',p.attemptId);
    assert.equal((await dispatchWorkflowTasks(f.path,new Set(['root'])))[0].id,'final');
    const packet=await claimWorkflowTask(f.path,'root','final');assert.deepEqual((packet.skippedDependencies as Array<{id:string}>).map(x=>x.id),['extra']);
  }finally{await f.cleanup();}
});

test('manual capability recovery invalidates downstream versions and rejects stale attempts',async()=>{
  const f=await fixture();try{
    await f.finish('probe',{available:true,retryable:false,reason:'Initial valid capability'});await f.finish('plan',{prediction:'old'});await f.finish('final',{review:'old'});
    const s=await readWorkflow(f.path),oldAttempt=s.tasks[1].attemptId;
    await assert.rejects(recoverWorkflowCapability(f.path,'other','probe','Revalidate after recovery'),/root/);
    await recoverWorkflowCapability(f.path,'root','probe','Revalidate capability after service change');
    assert((await readWorkflow(f.path)).tasks.every(t=>t.state==='pending'));
    await f.finish('probe',{available:true,retryable:false,reason:'Recovered capability version'});
    await dispatchWorkflowTasks(f.path,new Set(['root']));await claimWorkflowTask(f.path,'root','plan');
    await assert.rejects(completeWorkflowTask(f.path,'root','plan','Stale result cannot be accepted',oldAttempt),/Stale/);
    assert.equal((await readWorkflow(f.path)).tasks[2].history?.[0].artifacts.length,1);
  }finally{await f.cleanup();}
});

test('field evidence combines modalities, keeps contradictions/unknowns, validates provenance',async()=>{
  const f=await fixture();try{
    await f.finish('probe',{available:true,retryable:false,reason:'Valid synthetic data'});await dispatchWorkflowTasks(f.path,new Set(['root']));const p=await claimWorkflowTask(f.path,'root','plan');
    const artifact=(p.inputs as FieldEvidence['artifact'][])[0];
    const make=(id:string,field:string,value:FieldEvidence['value'],type='mutation'):FieldEvidence=>({id,entity:'S08',field,value,source:{id,type},retrievedAt:'2026-09-18T12:00:00Z',artifact:{logicalPath:artifact.logicalPath,sha256:artifact.sha256,producerTaskId:artifact.producerTaskId}});
    const records=[make('lab1','BRCA2_biallelic',true),make('lab2','BRCA2_biallelic',false),make('rna','BRCA2_expression',-2.3,'expression'),make('missing','RAD51_foci',null,'functional')];
    await recordWorkflowEvidence(f.path,'root','plan',records);assert.equal(resolveFieldEvidence(records,'S08','BRCA2_biallelic').status,'conflict');assert.equal(resolveFieldEvidence(records,'S08','RAD51_foci').status,'unknown');assert.equal(resolveFieldEvidence(records,'S08','BRCA2_expression',['expression']).value,-2.3);
    await assert.rejects(recordWorkflowEvidence(f.path,'root','plan',[{...records[0],id:'forged',artifact:{...artifact,sha256:'f'.repeat(64)}}]),/provenance/);
    assert.equal(resolveFieldEvidence(records,'S08','BRCA2_expression',['mutation']).status,'unknown');
  }finally{await f.cleanup();}
});

test('native dashboard overrides bootstrap completion and reports missing roles without fake nodes',async()=>{
  const f=await fixture();try{
    const snapshot:DashboardSnapshot={rootAgentId:'root-node',agents:[{id:'root-node',sessionId:opaqueId('session','root'),activeSessionId:opaqueId('active','root'),kind:'root',label:'Prime',depth:0,lifecycle:'live'}],statuses:[{agentId:'root-node',mode:'completed',since:new Date().toISOString(),evidence:{source:'daemon',confidence:'exact',signals:[]}}],messages:[],tools:[],tasks:[],usage:[]};
    const projected=projectNativeWorkflow(snapshot,await readWorkflow(f.path));assert.equal(projected.statuses[0].mode,'waiting_for_input');assert.equal(projected.workflow?.completedTasks,0);assert.equal(projected.agents[0].role,'root');
    await f.finish('probe',{available:true,retryable:false,reason:'Ready'});await f.finish('plan',{});await f.finish('final',{});
    const done=projectNativeWorkflow(snapshot,await readWorkflow(f.path));assert.equal(done.workflow?.status,'complete');assert.equal(done.statuses[0].mode,'completed');
  }finally{await f.cleanup();}
});

test('capability exhaustion remains blocked and never invents a successful task',async()=>{
  const f=await fixture();try{
    await f.finish('probe',{available:false,retryable:true,reason:'Persistent fixture outage'});
    await f.finish('probe',{available:false,retryable:true,reason:'Persistent fixture outage'});
    assert.deepEqual(await dispatchWorkflowTasks(f.path,new Set(['root'])),[]);
    const s=await readWorkflow(f.path);assert.equal(s.capabilities?.expression.retryable,false);assert.equal(s.tasks[1].state,'pending');assert.equal(s.tasks[2].state,'pending');
  }finally{await f.cleanup();}
});

test('recovery revalidates dynamic admission against the new trigger before dispatch',async()=>{
  const f=await fixture();try{
    await f.finish('probe',{available:true,retryable:false,reason:'Initial probe',needs_specialist:true});
    await dispatchWorkflowTasks(f.path,new Set(['root']));await claimWorkflowTask(f.path,'root','plan');
    const role={id:'child',name:'child',parent:'root',depth:1};
    await admitWorkflowRole(f.path,'root',role,[f.task('child',['probe','plan'],{role:'child'})],{taskId:'probe',logicalPath:'results/probe.json',pointer:'/needs_specialist',equals:true});
    await writeFile(join(f.cwd,'results/plan.json'),'{}');await completeWorkflowTask(f.path,'root','plan','Initial planning task completed');
    await recoverWorkflowCapability(f.path,'root','probe','Recheck changed synthetic capability');
    await f.finish('probe',{available:true,retryable:false,reason:'New probe version',needs_specialist:false});
    await reconcileWorkflowConditions(f.path);const s=await readWorkflow(f.path);
    assert.equal(s.tasks.find(t=>t.id==='child')?.state,'skipped');assert.equal(s.admissions?.child.active,false);assert.equal(s.admissions?.child.history?.length,1);
  }finally{await f.cleanup();}
});

test('bridge state monitor waits quietly, recovers from corruption and loss, and accepts a replacement run', async () => {
  const f = await fixture();
  try {
    const path = join(f.cwd, 'delayed.json');
    const monitor = new NativeWorkflowMonitor();
    assert.equal((await monitor.refresh(path)).diagnostic, undefined);
    assert.equal(monitor.source?.status, 'waiting_for_state');
    assert.equal((await monitor.refresh(path)).changed, false);
    const state = await readWorkflow(f.path);
    await writeFile(path, JSON.stringify(state));
    assert.equal((await monitor.refresh(path)).changed, true);
    assert.equal(monitor.source?.status, 'ready');
    const goodAt = monitor.source?.lastGoodAt;
    await writeFile(path, '{incomplete');
    assert.ok((await monitor.refresh(path)).diagnostic);
    assert.equal(monitor.source?.status, 'unavailable');
    assert.equal(monitor.source?.lastGoodAt, goodAt);
    assert.equal(monitor.state?.spec.id, state.spec.id);
    assert.equal((await monitor.refresh(path)).diagnostic, undefined);
    await writeFile(path, JSON.stringify({ ...state, bindings: { root: {} } }));
    assert.equal((await monitor.refresh(path)).changed, false);
    assert.equal(monitor.source?.status, 'unavailable');
    await writeFile(path, JSON.stringify(state));
    assert.equal((await monitor.refresh(path)).changed, true);
    assert.equal(monitor.source?.status, 'ready');
    await rm(path);
    assert.ok((await monitor.refresh(path)).diagnostic);
    assert.equal(monitor.source?.status, 'unavailable');
    await writeFile(path, JSON.stringify({ ...state, spec: { ...state.spec, id: 'replacement' } }));
    assert.equal((await monitor.refresh(path)).changed, true);
    assert.equal(monitor.state?.spec.id, 'replacement');
    assert.equal(monitor.source?.status, 'ready');
  } finally { await f.cleanup(); }
});

test('completed native workflow closes historical status spans at receipts, even with later idle observations', async () => {
  const f = await fixture();
  try {
    await f.finish('probe', { available: true, retryable: false, reason: 'Ready' });
    await f.finish('plan', {}); await f.finish('final', {});
    const state = await readWorkflow(f.path);
    const completedAt = state.tasks.at(-1)!.completedAt!;
    const early = new Date(Date.parse(completedAt) - 5000).toISOString();
    const late = new Date(Date.parse(completedAt) + 5000).toISOString();
    const status = (mode: 'completed' | 'idle' | 'executing', since: string) => ({ agentId:'root-node', mode, since, evidence:{source:'daemon' as const,confidence:'exact' as const,signals:[]} });
    const snapshot: DashboardSnapshot = {rootAgentId:'root-node',agents:[{id:'root-node',activeSessionId:opaqueId('active','root'),kind:'root',label:'Prime',depth:0,lifecycle:'live'}],statuses:[status('completed',early)],statusHistory:[status('executing',early),status('idle',late)],messages:[],tools:[],tasks:[],usage:[]};
    const projected = projectNativeWorkflow(snapshot,state);
    const merged = mergeDashboardSnapshotHistory(snapshot,projected);
    assert.equal(merged.statuses[0].since,completedAt);
    const timeline = projectDashboardSnapshot(merged).timelineSpans;
    assert.equal(timeline.filter((s) => s.end.knowledge==='open').length,0);
    assert.equal(timeline.at(-1)?.state,'completed');
    assert.equal(timeline.at(-1)?.durationMs,0);
    assert.ok(timeline.every((s) => s.end.epochMs! <= Date.parse(completedAt)));
    assert.ok(merged.statusHistory?.some((s) => s.since === late), 'original idle evidence retained');
  } finally { await f.cleanup(); }
});

test('native parent waits for descendants and does not count bootstrap verdicts as task delivery', async () => {
  const f = await fixture();
  try {
    await mutateWorkflow(f.path,s=>{
      s.spec.roles.push({id:'child',name:'actual-child',parent:'root',depth:1});
      s.bindings.child={sessionId:'child',activeSessionId:'child'};
      s.tasks.forEach(t=>{t.state='complete';});
      s.tasks.push({...f.task('child-task',[],{role:'child'}),state:'running',dispatches:1,boundInputs:[],artifacts:[]});
    });
    const snapshot: DashboardSnapshot = {rootAgentId:'root-node',agents:[
      {id:'root-node',activeSessionId:opaqueId('active','root'),kind:'root',label:'Prime',depth:0,lifecycle:'live'},
      {id:'child-node',activeSessionId:opaqueId('active','child'),parentAgentId:'root-node',kind:'subagent',label:'Child',depth:1,lifecycle:'live'},
    ],statuses:[],messages:[],tools:[],tasks:[{id:'bootstrap',agentId:'root-node',kind:'turn_verdict',state:'completed',label:'Bootstrap complete'}],usage:[]};
    const p=projectNativeWorkflow(snapshot,await readWorkflow(f.path));
    assert.equal(p.statuses.find(s=>s.agentId==='root-node')?.mode,'waiting_for_input');
    assert.equal(p.statuses.find(s=>s.agentId==='child-node')?.mode,'executing');
    assert.equal(p.workflow?.status,'running');
    assert.equal(p.tasks.some(t=>t.id==='bootstrap'),false);
    assert.equal(p.workflow?.completedTasks,3);
  } finally { await f.cleanup(); }
});

test('timeline summary reduces repeated status noise while preserving tools, failures, gaps and evidence', () => {
  const start = Date.parse('2026-09-18T12:00:00Z');
  const statuses = Array.from({length:1000},(_,i)=>({agentId:'root',mode:'idle' as const,since:new Date(start+i*10).toISOString(),evidence:{source:'daemon' as const,confidence:'exact' as const,signals:[`observation-${i}`]}}));
  const snapshot:DashboardSnapshot={rootAgentId:'root',agents:[{id:'root',kind:'root',label:'Root',depth:0,lifecycle:'live'}],statuses:[statuses.at(-1)!],statusHistory:statuses,messages:[],tools:[{id:'tool',agentId:'root',name:'read',phase:'succeeded',semanticKind:'read',evidence:{source:'daemon',confidence:'exact',signals:[]},startedAt:new Date(start+20).toISOString(),endedAt:new Date(start+30).toISOString()}],tasks:[],usage:[]};
  const raw=projectDashboardSnapshot(snapshot).timelineSpans;
  const original=JSON.stringify(raw);
  const compact=summarizeTimelineSpans(raw);
  assert.equal(compact.length,2);
  assert.equal(compact.find(s=>s.kind==='status')?.observationCount,1000);
  assert.equal(compact.find(s=>s.kind==='status')?.end.knowledge,'open');
  assert.equal(compact.find(s=>s.kind==='tool')?.sourceId,'tool');
  assert.equal(JSON.stringify(raw),original,'summary never mutates original evidence');
  const observations=raw.filter(s=>s.kind==='status');
  assert.equal(compact.find(s=>s.kind==='status')?.evidenceKeys.length,new Set(observations.flatMap(s=>s.evidenceKeys)).size);
  const distinct=[observations[0],{...observations[1],state:'failed' as const},{...observations[2],statusDetail:'different-call'},observations[4]];
  assert.equal(summarizeTimelineSpans(distinct).length,4);
});

test('actual bridge startup and recovery exposes source freshness and clears only its own error', async () => {
  const f=await fixture();
  try {
    const path=join(f.cwd,'later.json');
    const bridge=new PrimeDaemonBridge({socketPath:join(f.cwd,'unused.sock'),port:0,token:'test-only',stateDir:f.cwd,workflowStatePath:path,
      retention:{maxJournalBytes:1048576,maxRunBytes:2097152,maxTotalBytes:4194304,minimumFreeBytes:0,snapshotEveryEvents:100,snapshotEveryMs:1000}});
    const errors:string[]=[];bridge.recordError=(message)=>{errors.push(message);bridge.lastError=message;};
    const snapshot:DashboardSnapshot={rootAgentId:'root-node',agents:[{id:'root-node',activeSessionId:opaqueId('active','root'),kind:'root',label:'Prime',depth:0,lifecycle:'live'}],statuses:[],messages:[],tools:[],tasks:[],usage:[]};
    await bridge.refreshRunControl();
    assert.equal(bridge.enrichProjection(snapshot).workflowSource?.status,'waiting_for_state');
    assert.equal(bridge.lastError,undefined);
    await writeFile(path,await readFile(f.path,'utf8'));await bridge.refreshRunControl();
    assert.equal(bridge.enrichProjection(snapshot).workflowSource?.status,'ready');
    await writeFile(path,'{}');await bridge.refreshRunControl();await bridge.refreshRunControl();
    const stale=bridge.enrichProjection(snapshot);
    assert.equal(stale.workflowSource?.status,'unavailable');
    assert.equal(stale.workflow?.id,'test');assert.equal(errors.length,1);
    await writeFile(path,await readFile(f.path,'utf8'));await bridge.refreshRunControl();
    assert.equal(bridge.lastError,undefined);
    await rm(path);await bridge.refreshRunControl();bridge.lastError='Independent transport problem';
    await writeFile(path,await readFile(f.path,'utf8'));await bridge.refreshRunControl();
    assert.equal(bridge.lastError,'Independent transport problem');
  } finally {await f.cleanup();}
});

test('native task timeline preserves failed probe attempts and closes execution from lifecycle receipts',async()=>{
  const f=await fixture();
  try {
    await f.finish('probe',{available:false,retryable:true,reason:'Transient outage'});
    await f.finish('probe',{available:true,retryable:false,reason:'Recovered'});
    await f.finish('plan',{});await f.finish('final',{});
    const state=await readWorkflow(f.path);
    const snapshot:DashboardSnapshot={rootAgentId:'root-node',agents:[{id:'root-node',activeSessionId:opaqueId('active','root'),kind:'root',label:'Prime',depth:0,lifecycle:'live'}],statuses:[],messages:[],tools:[],tasks:[],usage:[]};
    const p=projectNativeWorkflow(snapshot,state);
    assert.equal(p.workflow?.timeline?.length,8); // Four dispatch/claim pairs, including the failed probe.
    const retry=p.workflow!.timeline!.find(t=>t.outcome==='capability_retry')!;
    assert.equal(retry.state,'failed');
    assert.equal(retry.endedAt,state.events.find(e=>e.type==='capability_retry')?.at);
    assert.ok(p.workflow!.timeline!.every(t=>t.endedAt));
    const spans=projectDashboardSnapshot(p).timelineSpans.filter(s=>s.kind==='task');
    assert.equal(spans.length,8);assert.equal(spans.filter(s=>s.state==='failed').length,1);
    assert.ok(spans.every(s=>s.end.knowledge==='exact'));
  }finally{await f.cleanup();}
});
