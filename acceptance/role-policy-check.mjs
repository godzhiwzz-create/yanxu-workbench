import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {callRole} from '../app/workflow/model.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {createStore} from '../app/workflow/store.mjs';
import {openDesk} from '../app/workflow/desks.mjs';

const policyRoot=new URL('../app/workflow/roles/',import.meta.url);
const shared=await readFile(new URL('AGENTS.md',policyRoot),'utf8');
const policies={};
for(const role of ['director','knowledge','experiment','resources']){
 policies[role]=await readFile(new URL(role+'/AGENTS.md',policyRoot),'utf8');
}
const digest=text=>createHash('sha256').update(text).digest('hex');
const originalFetch=globalThis.fetch;
try{
 for(const [role,policy] of Object.entries(policies)){
  globalThis.fetch=async(_url,req)=>{
   const messages=JSON.parse(req.body).messages;
   assert(messages[0].content.includes(shared)&&messages[0].content.includes(policy));
   for(const other of Object.keys(policies).filter(x=>x!==role))assert(!messages[0].content.includes(policies[other]));
   return Response.json({choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]});
  };
  const response=await callRole({role,task:'岗位加载自检',input:{}},{token:'test',base:'https://fixture.invalid',model:'local-check'});
  assert.deepEqual(response.policy,{role,commonSha256:digest(shared),roleSha256:digest(policy),...(role==='knowledge'?{readingGuideSha256:digest(await readFile(new URL('knowledge/paper-reading-workflow.md',policyRoot),'utf8'))}:{})});
 }
 await assert.rejects(()=>callRole({role:'../director',task:'test',input:{}},{}),/未知岗位/);
}finally{globalThis.fetch=originalFetch;}

const db=createStore(),director=openDesk('director',db),knowledge=openDesk('knowledge',db);
assert.equal(director.register,undefined);assert.equal(knowledge.archive,undefined);
const notes=[{id:'A',claim:'摘要已读',limit:'无正文'},{id:'B',claim:'摘要已读',limit:'无附录'}];
const papers=notes.map(({id})=>({id,title:id,url:'https://example.org/'+id,abstract:'公开摘要',coverage:'仅摘要'}));
const calls=[];
async function fixture({role,input}){
 calls.push(role);
 let data;
 if(role==='director')data={notes,select:['A','B'],synthesis:'仅就摘要讨论'};
 else if(!input.resolution)data={outcome:'blocked',reason:'所需的原件缺失',evidence:['K1'],nextOwner:'director',nextAction:'明确可交付范围'};
 else {assert.equal(input.handoff.role,'knowledge');data={entries:input.notes.map(n=>({id:n.id,...sampleKnowledge(n),kind:'方法',tags:['摘要']}))};}
 return {data,model:'fixture',usage:{}};
}
const flow=createWorkflow({invoke:fixture});
assert.equal(await flow.step({papers}),'catalog');
assert.equal(await flow.step(),'role_hold');
const hold=flow.snapshot();
assert.equal(hold.database.orders[0].status,'taken');
assert.equal(hold.database.knowledge.length,0);
const resumed=createWorkflow({checkpoint:JSON.parse(JSON.stringify(hold)),invoke:fixture});
await assert.rejects(()=>resumed.step(),/等待/);
assert.equal(await resumed.step({resolution:'仅交付现有摘要索引，范围继续保留'}),'propose');
assert.equal(resumed.snapshot().database.orders[0].status,'accepted');
assert.equal(resumed.snapshot().database.events.filter(e=>e.type==='order.taken').length,1);
assert.deepEqual(calls,['director','knowledge','knowledge']);

const fivePapers=Array.from({length:5},(_,i)=>({
 id:'P'+(i+1),title:'材料 '+(i+1),url:'https://example.org/p'+(i+1),
 coverage:'公开摘要',abstract:'只交初读的第 '+(i+1)+' 篇摘要'
}));
function reading(materials,select){
 return {notes:materials.map(p=>({id:p.id,claim:'作者报告的现象 '+p.id,limit:p.coverage})),select,synthesis:'按摘要覆盖取证'};
}
const reply=data=>({data,model:'fixture',usage:{}});
for(const count of [1,5]){
 const selected=fivePapers.slice(0,count).map(p=>p.id);
 let proposalEvidence;
 const intake=createWorkflow({invoke:async({input})=>{
  if(input.materials)return reply(reading(input.materials,selected));
  if(input.notes)return reply({entries:input.notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'方法',tags:['定位']}))});
  proposalEvidence=input.evidence;
  return reply({question:'比较定位',rationale:'检查实际覆盖',expectations:input.requirements.map(({key})=>({key,expect:'观察差异'})),support:'有变化',oppose:'反向变化',uncertain:'未能区分'});
 }});
 assert.equal(await intake.step({papers:fivePapers}),'catalog');
 assert.equal(await intake.step(),'propose');
 assert.equal(await intake.step(),'awaiting_approval');
 assert.deepEqual(proposalEvidence,fivePapers.slice(0,count).map((p,index)=>({
  id:p.id,revision:1,title:p.title,source:p.url,coverage:p.coverage,claim:'作者报告的现象 '+p.id,limit:p.coverage,
  numericReview:{interpretation:'unverified',comparisons:[]},scope:'reading_note',sourceRef:'K1#/notes/'+index,sourceKind:'科研负责人阅读笔记',unread:['论文原文']
 })));
}

// Reopen the prior catalog format through the same proposal entry point.
const oldCatalog=resumed.snapshot();
for(const node of oldCatalog.database.knowledge)delete node.scopes;
const oldProposal=createWorkflow({checkpoint:oldCatalog,invoke:async({input})=>{
 assert.deepEqual(input.evidence.map(n=>n.claim),notes.map(n=>n.claim));
 assert(input.evidence.every(n=>n.sourceKind==='旧版摘要级目录'&&!n.scope&&n.unread.includes('论文原文')));
 return reply({outcome:'decision',reason:'核对比较边界',evidence:['A'],nextOwner:'director',nextAction:'决定比较条件'});
}});
assert.equal(await oldProposal.step(),'role_hold');
for(const select of [['P1','P1'],['unknown']]){
 const intake=createWorkflow({invoke:async()=>reply(reading(fivePapers,select))});
 await assert.rejects(()=>intake.step({papers:fivePapers}),/无效的取证引用/);
 assert.equal(intake.phase,'intake');
}
const gap={outcome:'blocked',reason:'材料仅列目标类别，未提供定位或排序证据。',evidence:['P1'],nextOwner:'director',nextAction:'核对 P1 中与研究问题有关的摘要依据。'};
for(const evidence of [[],['P9'],['P1','P1']]){
 const intake=createWorkflow({invoke:async()=>reply({...gap,evidence})});
 await assert.rejects(()=>intake.step({papers:fivePapers}),/受阻须引用实际材料/);
}
const empty=createWorkflow({invoke:async()=>reply({...reading(fivePapers,[]),synthesis:gap.reason})});
assert.equal(await empty.step({papers:fivePapers}),'role_hold');
assert.equal(empty.snapshot().handoff.outcome,'blocked');
assert.equal(empty.snapshot().handoff.reason,gap.reason);
assert.deepEqual(empty.snapshot().handoff.evidence,fivePapers.map(p=>p.id));
assert.deepEqual(empty.snapshot().database.orders,[]);

const blocked=createWorkflow({invoke:async()=>reply(gap)});
assert.equal(await blocked.step({papers:fivePapers}),'role_hold');
const saved=JSON.parse(JSON.stringify(blocked.snapshot()));
assert.equal(saved.handoff.reason,gap.reason);
assert.equal(saved.outputs.plan,undefined);
const resolution='核对 P1 摘要中的定位现象，限定为探索。';
for(const mode of ['saved','saved-with-other-papers','legacy']){
 const checkpoint=structuredClone(saved);
 if(mode==='legacy')delete checkpoint.intakeMaterials;
 const reopened=createWorkflow({checkpoint,invoke:async({input})=>{
  assert.deepEqual(input.materials,fivePapers);
  assert.equal(input.resolution,resolution);
  assert.equal(input.handoff.resumePhase,'intake');
  return reply(reading(input.materials,['P1']));
 }});
 await assert.rejects(()=>reopened.step(),/等待/);
 if(mode==='legacy')await assert.rejects(()=>reopened.step({resolution}),/缺少公开阅读材料/);
 const supplied=mode==='legacy'?fivePapers:mode==='saved-with-other-papers'?papers:undefined;
 assert.equal(await reopened.step({resolution,papers:supplied}),'catalog');
 const next=reopened.snapshot();
 assert.equal(next.database.orders.length,1);
 assert.equal(next.intakeMaterials,undefined);
 assert.deepEqual(next.outputs.read.select,['P1']);
}
const {loadPapers}=await import('../bin/reading-inputs.mjs');
const richPapers=await loadPapers();
const wanted=richPapers.find(p=>p.id==='TIDE');
let seenProposal=false;
const scoped=createWorkflow({invoke:async({role,input})=>{
 if(input.materials){
  assert(input.materials.every(p=>p.availableScopes.includes('method')&&!Object.hasOwn(p,'paperReading')));
  return reply({...reading(input.materials,['TIDE']),scopeRequests:[{id:'TIDE',scopes:['evaluation']}]});
 }
 if(role==='knowledge')return reply({entries:input.notes.map(n=>({id:n.id,...sampleKnowledge(n),kind:'论文',tags:['摘要']}))});
 assert.deepEqual(input.evidence.map(x=>x.id),['TIDE']);
 assert.deepEqual(Object.keys(input.evidence[0].scopes),['evaluation']);
 assert.equal(input.evidence[0].scopes.evaluation.body,wanted.paperReading.scopes.evaluation.body);
 seenProposal=true;
 return reply({outcome:'decision',reason:'核对本次比较口径',evidence:['TIDE'],nextOwner:'director',nextAction:'给出判断'});
}});
await scoped.step({papers:richPapers});
await scoped.step();
const receipts=scoped.snapshot().database.orders[0].report.materials;
assert.equal(receipts.length,10);
assert(receipts.every(x=>x.scopes.includes('method')&&x.scopes.includes('evaluation')));
assert.equal(await scoped.step(),'role_hold');
assert(seenProposal);
const invalidScope=createWorkflow({invoke:async({input})=>reply({...reading(input.materials,['TIDE']),scopeRequests:[{id:'TIDE',scopes:['unavailable']}]})});
await assert.rejects(()=>invalidScope.step({papers:richPapers}),/无效的正文取证范围/);
console.log('四岗、按题取证、十篇论文定向入库、范围隔离及受阻恢复通过；使用模拟传输。');

const queuedResources=createStore();
queuedResources.issue({id:'R1',from:'experiment',to:'resources',goal:'核对冻结的本机配对评测',
 checks:['固定样本与终点'],protocol:{executor:'local-paired-v1',batch:1,iouMin:0.5,falsePositiveBudget:1}});
const pendingResources={format:'research-flow/1',phase:'preflight',database:queuedResources.snapshot(),audit:[],outputs:{}};
const granted={ready:true,reason:'样本与冻结条件匹配',retain:['逐对象原表','执行回执']};
const refused={ready:false,reason:'所需的指定输入还不可用',retain:[]};
const malformed={ready:'true',reason:'样本与冻结条件匹配',retain:{raw:'逐对象原表'}};
function resourceCheck(...responses){
 const calls=[];
 const flow=createWorkflow({checkpoint:pendingResources,invoke:async({role,input})=>{
  assert.equal(role,'resources');
  calls.push(input);
  assert(responses.length,'不应重复请求已完成的资源核对');
  return reply(responses.shift());
 }});
 return {calls,flow};
}
const fixed=resourceCheck(malformed,granted);
assert.equal(await fixed.flow.step(),'execute');
assert.equal(fixed.calls.length,2);
const {formatCorrection,...repeated}=fixed.calls[1];
assert.deepEqual(repeated,fixed.calls[0]);
assert.deepEqual(formatCorrection.previous,malformed);
assert.match(formatCorrection.issues.join(' '),/ready.*retain/);
assert.equal(fixed.flow.snapshot().database.orders[0].report,undefined);
assert.equal(await fixed.flow.step(),'report');
assert.equal(fixed.flow.snapshot().database.events.filter(e=>e.type==='order.delivered'&&e.entityRef==='R1').length,1);
const declined=resourceCheck(refused);
assert.equal(await declined.flow.step(),'resource_hold');
assert.equal(declined.calls.length,1);
for (const pair of [
 [{ready:false,reason:'不就绪'},granted,/格式纠错不能把不就绪改为许可执行/],
 [malformed,{ready:'true',reason:'',retain:[3]},/重答后格式仍无效.*ready.*reason.*retain/]
]){
 const invalid=resourceCheck(pair[0],pair[1]);
 await assert.rejects(()=>invalid.flow.step(),pair[2]);
 assert.deepEqual(invalid.flow.snapshot(),pendingResources);
 assert.equal(invalid.calls.length,2);
}
const stopped=resourceCheck({outcome:'blocked',reason:'输入有缺项',evidence:['R1'],nextOwner:'experiment',nextAction:'补齐原始输入'});
assert.equal(await stopped.flow.step(),'role_hold');
assert.equal(stopped.calls.length,1);
console.log('资源核对通过格式纠正、阻塞原样交接、拒绝执行保留及不重复运行。');
