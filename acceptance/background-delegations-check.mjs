import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {forkResearch} from '../app/workflow/vault.mjs';
import {createBackgroundDelegations,reviewMandateOutcome} from '../app/opencode/background-delegations.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';

function saveProject(store,id){
 const cp=createWorkflow({experiment:null}).snapshot();
 cp.researchDirection={revision:1,direction:'比较原始样本',mode:'prepare'};
 const project={id,goal:'研究比较条件',papers:[],cp,lastRun:{op:'original',action:'talk',state:'running',pendingTurn:{id:'Q1',question:'查对材料与设备。'}}};
 return store.save(project);
}

async function until(predicate){
 for(let n=0;n<240;n++){
  const value=predicate();
  if(value)return value;
  await delay(5);
 }
 throw Error('等待岗位阶段超时');
}

if(process.argv[2]==='--lose-service'){
 const store=openProjectStore(process.argv[3]);
 const project=saveProject(store,'crashed');
 const service=createBackgroundDelegations({store,execute:()=>new Promise(()=>{})});
 const [active,queued]=service.submit({project,assignments:[{role:'experiment',goal:'慢调查'},{role:'experiment',goal:'候补调查'}]});
 await until(()=>store.delegations.get(project.id,active.ref)?.data.status==='running');
 process.stdout.write(JSON.stringify([active.ref,queued.ref]));
 process.exit(0); // No service.close(): SQLite retains the two last observed states.
}

const home=await mkdtemp(join(tmpdir(),'yanxu-long-delegations-'));
process.env.YANXU_LIBRARY_DIR=join(home,'library');
let store,service;
try{
 store=openProjectStore(home);
 const a=saveProject(store,'project-a'), b=saveProject(store,'project-b');
 const entered=[],gates=new Map(),stopRelease=Promise.withResolvers();
 const sourceRef='X:library/'+'f'.repeat(64)+'/reading_note';
 const source={ref:sourceRef,kind:'scope',data:{body:'实际查过的材料'}};
 const evidence={ [sourceRef]:source };
 const model={token:'test-private-key'};
 function gate(name){const v=Promise.withResolvers();gates.set(name,v);return v;}
 const first=gate('慢调查'), second=gate('快调查');
 service=createBackgroundDelegations({store,execute:async({project,assignment,signal,attempt})=>{
  const name=assignment.goal;
  entered.push({id:project.id,name,attempt,revision:project.cp.researchDirection.revision,question:project.lastRun.pendingTurn.question});
  if(name==='取消调查'){await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));await stopRelease.promise;}
  else if(name.startsWith('退出时'))await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  else if(gates.has(name))await gates.get(name).promise;
  if(name==='故障调查')throw Error('test-private-key 已断开');
  return {summary:name+'已完成',evidenceRefs:[sourceRef],evidence,sessionId:'session-'+name};
 }});
 // Several implementations or recovery attempts belong to a single, scoped research mandate.
 const project=saveProject(store,'scientific-mandate');
 const assign=(request,p=project)=>service.submit({project:p,model,assignments:[{role:'experiment',kind:'scientific_draft',goal:request.purpose,request}]})[0];
 const root=assign({purpose:'研究样本的稳健性',plan:'配对复算',deliverable:'实测差值'});
 const supplement={purpose:'另一组样本',mandateRef:root.ref};
 const later=assign(supplement);
 assert.equal(assign({...supplement,mandateRef:later.ref}).ref,later.ref,'接续任一子步骤定位同一根目标');
 assert.throws(()=>assign(supplement,b),{code:'not_found'});
 const ledger=store.delegations;await until(()=>ledger.get(project.id,later.ref).data.status==='returned');
 let status='failed';
 const hostJobs={receiptForDraft:(_id,ref)=>ref===later.ref?{id:'J1',attempt:2,status,receiptRef:'fixed-receipt'}:null};
 const check=args=>reviewMandateOutcome({project,ledger,hostJobs,op:'review',token:model.token},
  {mandateRef:root.ref,receiptRef:'fixed-receipt',state:'accepted',finding:'机制初步可观察',...args});
 assert.throws(()=>check({receiptRef:'prior-or-resource-only'}),/最近一次/);
 assert.throws(()=>check({}),/成功实测/);
 assert.equal(check({state:'needs_work'}).state,'needs_work');
 status='succeeded';assert.throws(()=>check({}),/放行/);
 ledger.change(project.id,later.ref,['returned'],entry=>entry.data.stage='approved');
 project.lastRun.goalSource={id:'goal',generation:1};
 assert.throws(()=>check({}),/实验主管/);
 ledger.change(project.id,root.ref,['returned'],entry=>entry.data.deliveryReports={'fixed-receipt':{jobId:'J1',attempt:2}});
 assert.equal(check({}).state,'accepted');assert.deepEqual(check({}),ledger.get(project.id,root.ref).data.outcome);
 assert.equal(ledger.get(project.id,root.ref).data.outcomeHistory.length,2);
 assert.equal(assign(supplement).ref,later.ref,'跨重送可回查已完成步骤');
 assert.throws(()=>assign({...supplement,purpose:'全新测量'}),/已验收/);
 const unfinished=assign({purpose:'补测恢复',plan:'同一对照'});
 const requestAgain={purpose:'冻结前发生中断',mandateRef:unfinished.ref};
 const original=assign(requestAgain);
 await until(()=>ledger.get(project.id,original.ref).data.status==='returned');
 ledger.change(project.id,original.ref,['returned'],entry=>Object.assign(entry.data,{status:'interrupted',stage:'drafting'}));
 assert.equal(assign(requestAgain).ref,original.ref);
 const retry=()=>service.submit({project,model,assignments:[{role:'experiment',kind:'scientific_draft',goal:requestAgain.purpose,request:requestAgain,attemptKey:'retry-1'}]})[0];
 const renewed=retry();assert.notEqual(renewed.ref,original.ref);
 assert.equal(renewed.mandateRef,unfinished.ref);assert.equal(renewed.attempt,2);assert.equal(retry().ref,renewed.ref);
 await until(()=>ledger.get(project.id,renewed.ref).data.status==='returned');
 entered.length=0;
 const assignments=[{role:'experiment',goal:'慢调查'},{role:'resources',goal:'快调查'},{role:'experiment',goal:'同岗下一件'}];
 const [slow,fast,following]=service.submit({project:a,assignments,model});
 assert.equal(slow.status,'queued');assert.equal(following.status,'queued');
 const replay=service.submit({project:a,assignments,model});
 assert.deepEqual(replay.map(row=>row.ref),[slow.ref,fast.ref,following.ref]);
 assert.deepEqual(entered,[]);
 await until(()=>entered.length===2);
 assert(!entered.some(x=>x.name==='同岗下一件'));
 assert.equal(store.delegations.get(a.id,slow.ref).data.status,'running');
 second.resolve();
 await until(()=>store.delegations.get(a.id,fast.ref).data.status==='returned');
 assert.equal(store.delegations.get(a.id,slow.ref).data.status,'running');
 assert.deepEqual(store.get(a.id).cp.archivedEvidence[sourceRef],source);
 const foreground=structuredClone(a);
 foreground.cp.localNote='前台尚未保存的研究决定';
 store.refreshBackgroundDelegations(foreground);
 assert.equal(foreground.cp.archivedEvidence[fast.ref].data.status,'returned');
 assert.equal(foreground.cp.localNote,'前台尚未保存的研究决定');
 const attachment=structuredClone(a);
 attachment.papers.push({id:'new-material',title:'补交的阅读材料',abstract:'观察'});
 attachment.cp.archivedEvidence[slow.ref].data.status='interrupted';
 attachment.cp.archivedEvidence[sourceRef]={...source,data:{body:'浏览器提供的旧草稿'}};
 const attached=store.saveClientProject(attachment);
 assert.equal(attached.cp.archivedEvidence[slow.ref].data.status,'running');
 assert.equal(attached.cp.archivedEvidence[fast.ref].data.status,'returned');
 assert.deepEqual(attached.cp.archivedEvidence[sourceRef],source);
 Object.assign(a,attached);
 assert(!store.get(b.id).cp.archivedEvidence?.[fast.ref]);
 assert.throws(()=>service.stopTask(b.id,slow.ref),e=>e.code==='not_found');

 // An original foreground snapshot can be saved after worker transitions. Another foreground write is still rejected.
 a.cp.researchDirection={revision:2,direction:'改用新样本',mode:'prepare'};
 a.lastRun={action:'talk',op:'later',state:'running',pendingTurn:{id:'Q2',question:'按新方向继续。'}};
 store.save(a);
 assert.throws(()=>service.submit({project:foreground,assignments:[{role:'experiment',goal:'过期的新调查'}],model}),e=>e.code==='stale_project');
 assert.equal(service.submit({project:foreground,assignments:[assignments[0]],model})[0].ref,slow.ref);
 const staleForeground=structuredClone(a);
 store.save(a);
 assert.throws(()=>store.save(staleForeground),e=>e.code==='stale_project');
 const copy=store.get(a.id);
 store.persistProject({id:'restored',goal:a.goal,papers:[],cp:forkResearch(copy.cp,'restored')});
 assert.equal(store.get('restored').cp.archivedEvidence[slow.ref].data.status,'interrupted');
 assert.equal(store.get('restored').cp.archivedEvidence[slow.ref].origin.projectId,a.id);
 assert.equal(store.get('restored').cp.archivedEvidence[fast.ref].data.status,'returned');
 assert.throws(()=>service.stopTask('restored',slow.ref),e=>e.code==='not_found');
 assert.equal(store.delegations.get(a.id,slow.ref).data.status,'running');

 first.resolve();
 await until(()=>store.delegations.get(a.id,following.ref).data.status==='returned');
 const settled=store.get(a.id);
 assert.equal(settled.cp.researchDirection.revision,2);
 for(const row of [slow,fast,following]){
  const entry=settled.cp.archivedEvidence[row.ref];
  assert.equal(entry.origin.directionRevision,1);assert.equal(entry.origin.task.turn,'Q1');
  assert.equal(entry.origin.task.operation,'original');assert.equal(entry.data.status,'returned');
 }
 assert.deepEqual(entered.map(x=>x.revision),[1,1,1]);
 assert.deepEqual(entered.map(x=>x.question),Array(3).fill('查对材料与设备。'));
 const untrusted=structuredClone(settled);untrusted.cp.archivedEvidence[fast.ref].data.summary='旧页面覆盖回执';
 assert.equal(store.saveClientProject(untrusted).cp.archivedEvidence[fast.ref].data.summary,'快调查已完成');
 const [repeat]=service.submit({project:b,assignments:[{role:'resources',goal:'快调查',attemptKey:'复核'}],model});
 await until(()=>store.delegations.get(b.id,repeat.ref).data.status==='returned');
 assert.notEqual(repeat.ref,fast.ref);
 const request={project:b,assignments:[{role:'resources',goal:'快调查',attemptKey:'改用第二次调查'}],model};
 const [next]=service.submit(request);
 assert.notEqual(next.ref,repeat.ref);assert.equal(next.attempt,2);
 assert.equal(service.submit(request)[0].ref,next.ref);
 await until(()=>store.delegations.get(b.id,next.ref).data.status==='returned');
 assert.deepEqual(entered.filter(x=>x.name==='快调查'&&x.id===b.id).map(x=>x.attempt),[1,2]);
 const [cancelled,neverStarted,failure]=service.submit({project:b,assignments:[
  {role:'experiment',goal:'取消调查'},{role:'experiment',goal:'取消未启动的调查'},{role:'resources',goal:'故障调查'}
 ],model});
 await until(()=>entered.some(x=>x.name==='取消调查'));
 assert.equal(service.stopTask(b.id,cancelled.ref).status,'stopping');
 assert.equal(service.stopTask(b.id,neverStarted.ref).status,'stopped');
 assert.equal(store.delegations.get(b.id,neverStarted.ref).data.startedAt,undefined);
 stopRelease.resolve();
 await until(()=>store.delegations.get(b.id,cancelled.ref).data.status==='stopped');
 const failed=await until(()=>{const e=store.delegations.get(b.id,failure.ref);return e.data.status==='failed'&&e;});
 assert(!failed.data.summary.includes(model.token));assert(!entered.some(x=>x.name==='取消未启动的调查'));
 const persist=store.delegations.change;
 for(const faults of [1,2]){
  const goal='交付时存储故障 '+faults;
  let remaining=faults;
  store.delegations.change=(id,ref,from,update,evidence)=>persist(id,ref,from,entry=>{
   update(entry);
   if(entry.data.status==='returned'&&remaining-->0)throw Error('模拟提交失败');
  },evidence);
  const [ticket]=service.submit({project:b,assignments:[{role:'experiment',goal}],model});
  const expected=faults===1?'returned':'unconfirmed';
  await until(()=>store.delegations.get(b.id,ticket.ref).data.status===expected);
  assert.equal(entered.filter(x=>x.name===goal).length,1);
  store.delegations.change=persist;
 }
 const [lostOnClose,closed]=service.submit({project:b,assignments:[{role:'experiment',goal:'退出时无法保存'},{role:'resources',goal:'退出时正常保存'}],model});
 await until(()=>entered.filter(e=>e.name.startsWith('退出时')).length===2);
 store.delegations.change=(id,ref,...args)=>{if(ref===lostOnClose.ref)throw Error('暂时无法写入');return persist(id,ref,...args);};
 await assert.rejects(service.close(),AggregateError);
 assert.equal(store.delegations.get(b.id,closed.ref).data.status,'interrupted');
 service=undefined;store.close();store=undefined;
 const crash=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--lose-service',home],{encoding:'utf8',timeout:10000});
 assert.equal(crash.status,0,crash.stderr);
 const [activeRef,queuedRef]=JSON.parse(crash.stdout);
 store=openProjectStore(home);
 const crashed=store.get('crashed');
 assert.equal(store.get(b.id).cp.archivedEvidence[lostOnClose.ref].data.status,'interrupted');
 const active=crashed.cp.archivedEvidence[activeRef],queued=crashed.cp.archivedEvidence[queuedRef];
 assert.equal(active.data.status,'interrupted');assert(active.data.startedAt);
 assert.equal(queued.data.status,'interrupted');assert.equal(queued.data.startedAt,undefined);
 assert.equal(store.get(a.id).cp.archivedEvidence[fast.ref].data.status,'returned');
 assert(!JSON.stringify(store.list(false)).includes(model.token));
 console.log('通过 · 后台岗位先受理、跨岗并行与同岗有序、原提问和方向绑定、前台保存与迟到回执并存、停止与中断、恢复副本及真实进程重启。');
}finally{
 await service?.close();store?.close();await rm(home,{recursive:true,force:true});
}
