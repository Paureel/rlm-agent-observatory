import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const prime = resolve(root, 'upstream/prime-agent');
function run(stall, adapter = false, deepStop = false) {
  const dir = mkdtempSync(join(tmpdir(), 'native-runner-test-'));
  const roles = Array.from({length: deepStop ? 3 : stall || adapter ? 1 : 5}, (_, i) => ({id:`level${i}`,name:i ? 'deeply-nested-role-'.repeat(5)+i : 'director',parent:i ? `level${i-1}` : null,depth:i}));
  const tasks = roles.map((r,i) => ({id:`task${i}`,role:r.id,dependsOn:i ? [`task${i-1}`] : [],inputs:[],outputs:[`result${i}.json`],prompt:'Save the small local result',replaySafe:true}));
  const spec = {schema:'prime-workflow@1',id:'runner-regression',cwd:dir,roles,tasks,maxConcurrent:2,taskTimeoutMs:1000,maxDispatches:2,bootstrapPrompt:'Initialize fixture',model:{provider:'faux',id:'faux',thinking:'max'},runtimePolicy:{adaptiveConcurrency:false,maxResident:8,maxBoots:1,maxWorkMs:deepStop ? 12000 : stall ? 200 : 30000,drainMs:stall ? 200 : 1000}};
  if(adapter) spec.taskTransport={kind:'adapter',instructions:'Use SAMPLE JSON read/submit; the adapter claims and completes native tasks.'};
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(spec));
  const moduleURL = path => pathToFileURL(resolve(prime,path)).href;
  const mock = `
import {readFile,writeFile,appendFile} from 'node:fs/promises';
import {DaemonClient} from ${JSON.stringify(moduleURL('packages/coding-agent/src/modes/daemon/daemon-client.ts'))};
import {readWorkflow,claimWorkflowTask,completeWorkflowTask} from ${JSON.stringify(moduleURL('packages/coding-agent/src/core/native-workflow.ts'))};
const dir=${JSON.stringify(dir)},path=dir+'/.prime-workflow/state.json';
const roster=[{sessionId:'unrelated',activeSessionId:'unrelated',sessionName:'unrelated'}];
let count=0;
DaemonClient.prototype.connect=async function(){};
DaemonClient.prototype.close=function(){};
DaemonClient.prototype.request=async function(command){
 await appendFile(dir+'/commands.jsonl',JSON.stringify(command)+'\\n');
 const s=await readWorkflow(path);
 let data={};
 if(command.type==='list') data={sessions:structuredClone(roster)};
 if(command.type==='create') {
  data={sessionId:'root',activeSessionId:'root',sessionName:command.name,model:{provider:'faux',id:'faux'},thinkingLevel:'max',rlmDepth:0,sessionFile:dir+'/root.jsonl'};await writeFile(data.sessionFile,'original root log');roster.push(data);
 }
 if(command.type==='kill') { const i=roster.findIndex(r=>r.activeSessionId===command.activeSessionId);if(i>=0)roster.splice(i,1); }
 if(command.type==='prompt') {
  const task=/\\[Native workflow task: (.*?)\\]/.exec(command.message);
  if(task) {
   const t=s.tasks.find(t=>t.id===task[1]);const packet=await claimWorkflowTask(path,s.bindings[t.role].sessionId,t.id);
   if(${stall} && (!${deepStop} || t.id === 'task2')) roster.find(r=>r.activeSessionId===command.activeSessionId).isStreaming=true;
   else { await writeFile(dir+'/'+t.outputs[0],JSON.stringify({local:true}));await completeWorkflowTask(path,s.bindings[t.role].sessionId,t.id,'Local runner fixture delivered',packet.attemptId); }
  } else if(command.message.includes('await rlm.run')) {
   const name=JSON.parse(/name=("[^"\\n]*")/.exec(command.message)[1]);assertName(name);
   const role=s.spec.roles.find(r=>r.name===name);const parent=roster.find(r=>r.activeSessionId===command.activeSessionId);
   roster.push({sessionId:'child'+(++count),activeSessionId:'child'+count,sessionName:name,model:{provider:'faux',id:'faux'},thinkingLevel:'max',rlmDepth:role.depth,parentSessionId:parent.sessionId,parentSessionPath:parent.sessionFile,sessionFile:dir+'/child'+count+'.jsonl'});await writeFile(dir+'/child'+count+'.jsonl','original child log');
  }
 }
 return {success:true,data};
};
function assertName(name){if(name.length>64)throw Error('Backend name limit');}
`;
  writeFileSync(join(dir,'mock.mjs'),mock);
  const result = spawnSync(process.execPath,['--import',resolve(prime,'node_modules/tsx/dist/loader.mjs'),'--import',join(dir,'mock.mjs'),resolve(prime,'packages/coding-agent/src/native-workflow-cli.ts'),join(dir,'manifest.json'),'/unused-faux-socket'],{encoding:'utf8',timeout:25000});
  return {dir,result,state:JSON.parse(readFileSync(join(dir,'.prime-workflow/state.json'),'utf8')),commands:readFileSync(join(dir,'commands.jsonl'),'utf8').trim().split('\n').map(JSON.parse),cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}

test('native runner executes dependency-gated tasks through L4 with bounded long runtime names using a faux daemon', () => {
  const f=run(false);try {
    assert.equal(f.result.status,0,f.result.stderr); assert.equal(f.state.tasks.filter(t=>t.state==='complete').length,5);
    assert.equal(Object.keys(f.state.bindings).length,5);assert(f.state.spec.roles.every(r=>r.name.length<=64));
    assert.equal(f.commands.filter(c=>c.type==='create').length,1);assert.equal(f.commands.filter(c=>c.type==='prompt'&&c.message.includes('await rlm.run')).length,4);
  }finally{f.cleanup();}
});

test('native runner hard deadline stops owned streaming session and preserves partial state and unrelated sessions', () => {
  const f=run(true);try {
    assert.equal(f.result.status,0,f.result.stderr);assert.deepEqual(f.commands.filter(c=>c.type==='kill').map(c=>c.activeSessionId),['root']);
    assert(f.state.events.some(e=>e.type==='runtime_deadline'));assert(f.state.tasks.every(t=>t.state!=='complete'));
  }finally{f.cleanup();}
});

test('deadline shutdown is child-first and archives original logs before losing live identities', () => {
  const f=run(true,false,true);try {
    assert.equal(f.result.status,0,f.result.stderr);
    assert.deepEqual(f.commands.filter(c=>c.type==='kill').map(c=>c.activeSessionId),['child2','child1','root']);
    assert.equal(readFileSync(join(f.dir,'.prime-workflow/archive/level0.session.jsonl'),'utf8'),'original root log');
    assert.equal(readFileSync(join(f.dir,'.prime-workflow/archive/level2.session.jsonl'),'utf8'),'original child log');
    assert.equal(f.state.tasks[2].state,'running');
  }finally{f.cleanup();}
});


test('adapter tasks execute without contradictory raw native API instructions', () => {
  const f=run(false,true);try {
    assert.equal(f.result.status,0,f.result.stderr);
    assert.equal(f.state.tasks.filter(t=>t.state==='complete').length,1);
    const messages=f.commands.filter(c=>c.type==='prompt'&&c.message.includes('[Native workflow task:'));
    assert.equal(messages.length,1);assert.match(messages[0].message,/Use SAMPLE JSON read\/submit/);
    assert.doesNotMatch(messages[0].message,/workflow\.(claim|complete|admit)\(/);
    assert.match(messages[0].message,/never change evidence just to pass/);
    assert.match(messages[0].message,/retrying or failed receipt/);
  }finally{f.cleanup();}
});
