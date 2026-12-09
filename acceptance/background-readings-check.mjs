import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createBackgroundReadings} from '../app/opencode/background-readings.mjs';
import {openHostJobs} from '../app/opencode/host-jobs.mjs';

const home=await mkdtemp(join(tmpdir(),'yanxu-background-reviews-'));
const releases=new Map(),projects=new Map(),read=[];
const hostJobs=openHostJobs({home,adapters:[{id:'test.measure',title:'观测',owner:'experiment',requesters:['experiment'],normalize:x=>x,
 async execute({manifest}){await releases.get(manifest.title).promise;return {result:{n:7}};}
}]});
const model={base:'http://localhost',model:'local-test',token:'only-for-this-check'};
const blocked=new Map();
const service=createBackgroundReadings({hostJobs,getProject:id=>projects.get(id),
 async interpret({receipt,signal}){
  read.push(receipt.id);
  if(blocked.has(receipt.id)){
   blocked.get(receipt.id).resolve();
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  }
  return '该次观测为 7。';
 }
});
function project(id){
 if(!projects.has(id))projects.set(id,{id,cp:{discussionLog:[]}});
 return projects.get(id);
}
function prepare(id,op,label){
 const p=project(id),turn={id:'Q'+(p.cp.discussionLog.length+1),operation:op,finishedAt:new Date().toISOString(),cited:[]};
 p.cp.discussionLog.push(turn);
 releases.set(label,Promise.withResolvers());
 const job=hostJobs.request({projectId:id,capability:'test.measure',role:'experiment',manifest:{title:label}});
 hostJobs.approveWithDependencies({projectId:id,id:job.id,fingerprint:job.fingerprint,expectedAttempt:0,dependencies:[]},
  {actor:'director',sourceTurn:turn.id,decidedInTurn:turn.id,at:new Date().toISOString(),reason:'核对研究观测',operation:op});
 return {projectId:id,id:job.id,attempt:1,operation:op};
}
async function completion(ticket){
 for(let i=0;i<200;i++){
  const item=hostJobs.conversationReceipts(ticket.projectId,ticket.id,ticket.attempt)[0];
  if(item&&item.reviewState!=='reading')return item;
  await delay(5);
 }
 throw Error('等待回执超时');
}
try{
 const a=prepare('project-one','turn-original','first'), other=prepare('project-two','turn-original','other-project');
 service.authorize({id:a.projectId,operation:a.operation,model});
 releases.get('other-project').resolve();assert.equal((await completion(other)).reviewState,undefined);
 releases.get('first').resolve();
 assert.equal((await completion(a)).interpretation,'该次观测为 7。');
 await hostJobs.reviewConversationReceipt(a,()=>{throw Error('重复解读');});assert.deepEqual(read,[a.id]);
 const sameProject=prepare(a.projectId,'later-turn','different-question');
 releases.get('different-question').resolve();assert.equal((await completion(sameProject)).reviewState,undefined);
 const stopped=prepare(a.projectId,'manual-stop','stopped');
 service.authorize({id:a.projectId,operation:stopped.operation,model});service.revoke(a.projectId,stopped.operation);
 releases.get('stopped').resolve();assert.equal((await completion(stopped)).reviewState,undefined);
 const paused=prepare('project-two','pause','paused');
 service.authorize({id:paused.projectId,operation:paused.operation,model});project(paused.projectId).cp.researchDirection={mode:'paused'};
 releases.get('paused').resolve();assert.equal((await completion(paused)).reviewState,undefined);
 const expired=prepare(a.projectId,'expiry','expired');
 const short=createBackgroundReadings({hostJobs,getProject:id=>projects.get(id),lifetimeMs:10,interpret(){throw Error('授权已过期');}});
 short.authorize({id:a.projectId,operation:expired.operation,model});await delay(22);
 releases.get('expired').resolve();assert.equal((await completion(expired)).reviewState,undefined);short.close();
 const mid=prepare(a.projectId,'during-review','busy');blocked.set(mid.id,Promise.withResolvers());
 service.authorize({id:a.projectId,operation:mid.operation,model});releases.get('busy').resolve();
 await blocked.get(mid.id).promise;
 const foreground=await hostJobs.reviewConversationReceipt(mid,()=>{throw Error('前后台并发重复读取');});
 assert.equal(foreground.reviewState,'reading');
 service.revoke(a.projectId,mid.operation);
 assert.equal((await completion(mid)).interpretation,undefined);assert.deepEqual(read,[a.id,mid.id]);
 // Consent can precede an asynchronous code draft. It only follows the exact returned draft.
 const projectId='late-science',operation='turn-late',ref='X:delegation/example';
 const turn={id:'Q1',operation,finishedAt:new Date().toISOString(),cited:[],delivery:'background_dispatch',dispatchRef:ref};
 project(projectId).cp.discussionLog.push(turn);
 const entry={origin:{workType:'scientific_draft',task:{operation}},data:{status:'running',stage:'drafting'}};
 let notify;
 const drafts={get:(id,key)=>id===projectId&&key===ref?entry:null,onChange(cb){notify=cb;return ()=>{};}};
 const afterDraft=createBackgroundReadings({hostJobs,getProject:id=>projects.get(id),delegations:drafts,interpret:()=> '交回 7。'});
 try{
  afterDraft.authorize({id:projectId,operation,model});
  const create=label=>{
   releases.set(label,Promise.withResolvers());
   const job=hostJobs.request({projectId,capability:'test.measure',role:'experiment',manifest:{title:label}});
   hostJobs.approveWithDependencies({projectId,id:job.id,fingerprint:job.fingerprint,expectedAttempt:0,dependencies:[]},
    {actor:'director',sourceTurn:turn.id,decidedInTurn:turn.id,operation,reason:'已核对科研问题',at:new Date().toISOString()});
   return {projectId,id:job.id,attempt:1,operation};
  };
  const elsewhere=create('换单'),owned=create('本单');
  Object.assign(entry.data,{stage:'approved',jobId:owned.id});notify(projectId);
  releases.get('换单').resolve();releases.get('本单').resolve();
  assert.equal((await completion(elsewhere)).reviewState,undefined);
  assert.equal((await completion(owned)).interpretation,'交回 7。');
 }finally{afterDraft.close();}
 const last=prepare(a.projectId,'service-close','last');
 releases.get('last').resolve();await completion(last);blocked.set(last.id,Promise.withResolvers());
 const visibleReading=service.review(last,model);
 await blocked.get(last.id).promise;service.close();
 const retained=await visibleReading;
 assert.equal(retained.status,'succeeded');assert.equal(retained.interpretation,undefined);
 assert.equal(retained.values[0].value,7);
 console.log('通过 · 关闭网页后的实验解读绑定本轮真实实验尝试；跨项目、后续回合、暂停、停止、到期与并发均经核对。');
}finally{
 service.close();for(const r of releases.values())r.resolve();await hostJobs.close();await rm(home,{recursive:true,force:true});
}
