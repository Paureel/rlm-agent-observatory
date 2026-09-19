import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DaemonClient } from '../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-client.js';
import type { SessionSummary } from '../upstream/prime-agent/packages/coding-agent/src/modes/daemon/daemon-session-list.js';
import type { WorkflowState } from '../upstream/prime-agent/packages/coding-agent/src/core/native-workflow.js';
const [statePath,socket,output]=process.argv.slice(2);
const state=JSON.parse(await readFile(resolve(statePath),'utf8')) as WorkflowState;
const client=new DaemonClient(socket);
try{
 await client.connect();const response=await client.request({type:'list'});if(!response.success)throw Error(response.error);
 const roles=new Map(state.spec.roles.map(r=>[r.name,r]));
 const roster=(response.data as {sessions:SessionSummary[]}).sessions.filter(s=>roles.has(s.sessionName ?? '')).map(s=>({role:roles.get(s.sessionName!)!.id,name:s.sessionName,sessionId:s.sessionId,activeSessionId:s.activeSessionId,parentSessionId:s.parentSessionId,depth:s.rlmDepth,model:s.model?.id,provider:s.model?.provider,thinking:s.thinkingLevel,streaming:s.isStreaming,tools:s.isRunningTools,compacting:s.isCompacting,workerState:s.workerState}));
 const result={at:new Date().toISOString(),roster,tasks:state.tasks.map(t=>({id:t.id,state:t.state,error:t.error})),admissions:state.admissionDispatches};
 if(output){await mkdir(resolve(output),{recursive:true});await writeFile(resolve(output,'roster.json'),JSON.stringify(result,null,2));}
 console.log(JSON.stringify(result));
}finally{client.close();}
