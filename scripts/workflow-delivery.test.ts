import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm, chmod } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { createWorkflow, readWorkflow, mutateWorkflow, dispatchWorkflowTasks, claimWorkflowTask, completeWorkflowTask, finalizeWorkflowDeliveries, validateWorkflowSpec, type WorkflowSpec } from '../upstream/prime-agent/packages/coding-agent/src/core/native-workflow.js';
import { checkResults, type ResultContract } from '../upstream/prime-agent/packages/coding-agent/src/core/workflow-validation.js';
import { compactDashboardSnapshot, compactStatusObservations, PRIME_TELEMETRY_RETENTION, type DashboardSnapshot, type DashboardStatus } from '../app/lib/prime-telemetry.js';

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), 'workflow-delivery-'));
  const spec: WorkflowSpec = { schema:'prime-workflow@1',id:'same-project',cwd,
    roles:[{id:'root',name:'common-root',parent:null,depth:0}],
    tasks:[{id:'research',role:'root',dependsOn:[],inputs:[],outputs:['research.json'],prompt:'Read evidence'},
      {id:'receipt',role:'root',dependsOn:['research'],inputs:[],outputs:['delivery/receipt.json'],prompt:'',kind:'final',delivery:{summary:'Verified dependency receipts are ready'}}],
    maxConcurrent:2,taskTimeoutMs:1000,maxDispatches:2,bootstrapPrompt:'Fixture',model:{provider:'faux',id:'faux',thinking:'max'},
    runtimePolicy:{maxWorkMs:10000,drainMs:10000} };
  const path=join(cwd,'.prime-workflow/state.json');await createWorkflow(path,spec);
  await mutateWorkflow(path,s=>{s.bindings.root={sessionId:'root',activeSessionId:'root'};});
  const complete=async()=>{
    const dispatched=await dispatchWorkflowTasks(path,new Set(['root']));assert.deepEqual(dispatched.map(t=>t.id),['research']);
    const packet=await claimWorkflowTask(path,'root','research');
    assert.equal(packet.cwd,cwd);
    assert.deepEqual(packet.outputs,['research.json']);
    const output=(packet.outputPaths as Array<{logicalPath:string;path:string}>)[0];assert(isAbsolute(output.path));
    await writeFile(output.path,JSON.stringify({score:.37,unknown:true}));
    await completeWorkflowTask(path,'root','research','Saved original scientific judgment',packet.attemptId);
  };
  return {cwd,path,spec,complete,cleanup:()=>rm(cwd,{recursive:true,force:true})};
}

test('new runs namespace identical names; resume preserves names, identities and original manifest digest',async()=>{
  const a=await fixture(),b=await fixture();try{
    const sa=await readWorkflow(a.path),sb=await readWorkflow(b.path);
    assert.notEqual(sa.spec.roles[0].name,sb.spec.roles[0].name);assert(sa.spec.roles[0].name.length<=64);
    const resumed=await createWorkflow(a.path,a.spec);assert.deepEqual(resumed,sa);
    // Old persisted workflows have no namespace: do not rename them on resume.
    await mutateWorkflow(a.path,s=>{delete s.runtimeNamespace;s.spec.roles[0].name=a.spec.roles[0].name;});
    const old=await createWorkflow(a.path,a.spec);assert.equal(old.spec.roles[0].name,'common-root');
  }finally{await a.cleanup();await b.cleanup();}
});

test('receipt delivery finishes during drain without a model session, changes to answers, or invented scientific completion',async()=>{
  const f=await fixture();try{
    await f.complete();const scientific=await readFile(join(f.cwd,'research.json'),'utf8');
    await mutateWorkflow(f.path,s=>{s.createdAt=new Date(Date.now()-11000).toISOString();s.bindings={};});
    assert.deepEqual(await dispatchWorkflowTasks(f.path,new Set(['root'])),[]);
    assert.deepEqual(await finalizeWorkflowDeliveries(f.path),['receipt']);
    const s=await readWorkflow(f.path);assert.equal(s.tasks[1].state,'complete');assert.equal(s.tasks[1].sessionId,undefined);
    const receipt=JSON.parse(await readFile(s.tasks[1].artifacts[0].path,'utf8'));
    assert.equal(receipt.execution,'native_delivery');assert.deepEqual(receipt.dependencies,[{id:'research',state:'complete'}]);
    assert.equal(receipt.score,undefined);assert.equal(await readFile(join(f.cwd,'research.json'),'utf8'),scientific);
    assert.deepEqual(await finalizeWorkflowDeliveries(f.path),[]);
  }finally{await f.cleanup();}
});

test('delivery refuses pending dependencies, hard-cutoff work and changed immutable evidence',async()=>{
  const f=await fixture();try{
    assert.deepEqual(await finalizeWorkflowDeliveries(f.path),[]);
    await f.complete();
    await mutateWorkflow(f.path,s=>{s.createdAt=new Date(Date.now()-21000).toISOString();});
    assert.deepEqual(await finalizeWorkflowDeliveries(f.path),[]);assert.equal((await readWorkflow(f.path)).tasks[1].state,'pending');
    await mutateWorkflow(f.path,s=>{s.createdAt=new Date().toISOString();});
    const artifact=(await readWorkflow(f.path)).tasks[0].artifacts[0];await chmod(artifact.path,0o644);await writeFile(artifact.path,'changed');
    assert.deepEqual(await finalizeWorkflowDeliveries(f.path),[]);assert.equal((await readWorkflow(f.path)).tasks[1].state,'failed');
  }finally{await f.cleanup();}
});

test('delivery cannot be declared as arbitrary model work or a custom score operation',async()=>{
  const f=await fixture();try{
    for(const change of [{kind:'work'}, {delivery:{summary:'Calculate scores',formula:'average'}}, {dependsOn:[]}])
      assert.throws(()=>validateWorkflowSpec({...f.spec,tasks:[f.spec.tasks[0],{...f.spec.tasks[1],...change}]}),/Delivery/);
  }finally{await f.cleanup();}
});

test('numeric result predicates reject median/quartile confusion, nulls and numeric strings',async()=>{
  const f=await fixture();try{
    const input=join(f.cwd,'bounds.json'),output=join(f.cwd,'claim.json');
    const c:ResultContract={checks:[{id:'low-quartile',rule:{op:'truth',value:{source:'output',path:'claim.json',pointer:'/low'},rule:{op:'lte',left:{source:'input',path:'bounds.json',pointer:'/value'},right:{source:'input',path:'bounds.json',pointer:'/q25'}}}}]};
    const check=()=>checkResults(c,[{logicalPath:'bounds.json',path:input}],[{logicalPath:'claim.json',path:output}],'unused');
    await writeFile(input,JSON.stringify({value:-.4,q25:-1,median:0}));await writeFile(output,JSON.stringify({low:true}));
    assert.equal((await check()).length,1);await writeFile(output,JSON.stringify({low:false}));assert.deepEqual(await check(),[]);
    for(const value of [null,'-.4',false]){await writeFile(input,JSON.stringify({value,q25:-1}));assert.match((await check())[0],/finite numbers/);}
  }finally{await f.cleanup();}
});

test('live history collapses repeated heartbeats, retains transitions/tool IDs and leaves source history intact',()=>{
  const make=(i:number,agentId='a',mode:DashboardStatus['mode']='idle',toolCallId?:string):DashboardStatus=>({agentId,mode,since:new Date(i*1000).toISOString(),toolCallId,evidence:{source:'daemon',confidence:'exact',signals:['tick']}});
  const history=Array.from({length:30000},(_,i)=>make(i,i%2?'b':'a'));
  history.push(make(30001,'a','executing','tool1'),make(30002,'a','executing','tool2'),make(30003,'a','idle'));
  const compacted=compactStatusObservations(history);assert.equal(compacted.length,7);assert.equal(history.length,30003);
  assert.deepEqual(compacted.filter(s=>s.toolCallId).map(s=>s.toolCallId),['tool1','tool2']);
  const changes=Array.from({length:10000},(_,i)=>make(i,'a',i%2?'idle':'writing'));
  const snapshot:DashboardSnapshot={rootAgentId:'a',agents:[],statuses:[changes.at(-1)!],statusHistory:changes,messages:[],tools:[],tasks:[],usage:[]};
  const bounded=compactDashboardSnapshot(snapshot);assert(bounded.statusHistory!.length<=PRIME_TELEMETRY_RETENTION.statusObservations);assert.equal(bounded.statusHistory!.at(-1)?.since,changes.at(-1)?.since);
});
