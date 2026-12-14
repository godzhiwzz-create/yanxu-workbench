import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {forkResearch} from '../app/workflow/vault.mjs';
import {registerDirectionTools} from '../app/opencode/direction-tools.mjs';
import {registerJobTools} from '../app/opencode/workbench-jobs.mjs';
import {goalAuthority} from '../app/opencode/goal-authority.mjs';
import {backup,unpack,restoreResearchGoal} from '../app/opencode/backup.mjs';
import {registerExperimentTools} from '../app/opencode/experiment-tools.mjs';
import {directorMessage} from '../app/opencode/role-messages.mjs';
import {createGoalRunner,registerGoalTool} from '../app/opencode/goal-runner.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {recordRequirementReview,directionAtTurn} from '../app/workflow/research-direction.mjs';

const model={base:'http://localhost:8080/v1',model:'fixture',token:'private-test-connection'};
async function until(check){
 for(let n=0;n<150;n++){if(check())return;await delay(25);}
 assert.fail('目标状态没有按时更新');
}
function fixture(process){
 let saved,busy=false,calls=0;
 const project={id:'sample',goal:'研究一个分布',paperBatch:{state:'running',stage:'正在阅读'},papers:[],cp:createWorkflow({experiment:null}).snapshot()};
 const runner=createGoalRunner({getProject:()=>project,getGoal:()=>saved,setGoal:(_,value)=>{saved=value;},
  isBusy:()=>busy,stopCycle(){},runCycle:args=>{calls++;return process(args,calls,project);}});
 return {runner,project,get saved(){return saved;},get calls(){return calls;},set busy(value){busy=value;},
  start:()=>runner.control({id:project.id,action:'start',model}),resume:()=>runner.control({id:project.id,action:'resume',model}),
  state:()=>runner.status(project.id).state,wake:()=>runner.wake(project.id)};
}
const report=(cycle,decision)=>{cycle.report={objective:'研究一个分布',criterion:'给出三个数的实测均值',note:'办理结果已登记',decision};};
test('自动目标只消费新的岗位结果，忙时接续、一次完成、连接仅留内存',async t=>{
 const f=fixture(async({cycle},count)=>{report(cycle,count===1?'wait':'complete');return {};});
 t.after(()=>f.runner.close());f.busy=true;f.start();await delay(120);assert.equal(f.calls,0);
 f.busy=false;f.wake();await until(()=>f.state()==='waiting');
 for(let n=0;n<5;n++)f.wake();await delay(220);assert.equal(f.calls,1);
 f.busy=true;
 f.project.hostJobs=[{id:'j',attempt:1,status:'succeeded'}];f.wake();await delay(150);assert.equal(f.calls,1);
 f.busy=false;f.wake();await until(()=>f.state()==='completed');assert.equal(f.calls,2);
 f.wake();await delay(120);assert.equal(f.calls,2);assert(!JSON.stringify(f.saved).includes(model.token));
});
test('待办与阻塞由外部证据、验收变化分别唤醒，重复保存无效',async t=>{
 const f=fixture(async({cycle},n)=>{report(cycle,n===1?'wait':n===2?'blocked':'complete');return {};});
 t.after(()=>f.runner.close());f.start();await until(()=>f.state()==='waiting');
 f.project.cp.archivedEvidence={'X:external':{kind:'measurement',ref:'X:external',data:{value:1}}};
 f.wake();await until(()=>f.state()==='blocked');f.wake();await delay(200);assert.equal(f.calls,2);
 f.project.cp.requirementReviews=[{projectId:f.project.id,revision:1,item:1,status:'supported',refs:['X:external']}];
 f.wake();await until(()=>f.state()==='completed');assert.equal(f.calls,3);
});
test('等待外部材料时只消费本轮复核，期间交回的岗位结果仍唤醒一次',async t=>{
 const released=Promise.withResolvers();
 const f=fixture(async({cycle,operation},n,project)=>{
  const tools={};
  project.lastRun={op:operation,pendingTurn:{id:'Q'+(n+1)}};
  registerDirectionTools({directorTool(name,_d,_s,fn){tools[name]=fn;},supplied:new Set()},
   {project,question:project.goal,goalCycle:cycle,save:()=>f.wake()});
  if(n<=3)await tools.review_direction_requirement({revision:1,item:n,status:'gap',finding:'缺少原件',gap:'等同一份材料'});
  if(n===2)await released.promise;
  goalTool(cycle,project)({criterion:'三项原件',decision:'blocked',note:'等同一份材料'});
  return {};
 });
 t.after(()=>{released.resolve();return f.runner.close();});
 f.project.cp.researchDirection={revision:1,mode:'proceed',requirements:[{item:1},{item:2},{item:3}]};
 f.start();await until(()=>f.state()==='blocked');
 f.wake();await delay(200);assert.equal(f.calls,1);
 f.resume();await until(()=>f.calls===2);
 f.project.hostJobs=[{id:'return',attempt:1,status:'succeeded'}];
 f.wake();f.wake();released.resolve();
 await until(()=>f.calls===3&&f.state()==='blocked');
 f.wake();await delay(220);
 assert.equal(f.calls,3);assert.equal(f.project.cp.requirementReviews.length,3);
});
test('同项外部复核与本轮复核交错，即使最后恢复原状态也接续一次',async t=>{
 const review=(project,status,sourceTurn,operation)=>recordRequirementReview(project.cp,project.id,
  {revision:1,item:1,status,finding:'核对范围',gap:'等原件',refs:status==='gap'?[]:['X:part']},
  {question:project.goal,sourceTurn,operation});
 const f=fixture(async({cycle,operation},n,project)=>{
  if(n===1){
   review(project,'partial','Q2','external');
   f.wake();
   review(project,'gap','Q3',operation);
  }
  report(cycle,'blocked');return {};
 });
 t.after(()=>f.runner.close());
 f.project.cp.researchDirection={revision:1,mode:'proceed',requirements:[{item:1}]};
 review(f.project,'gap','Q1','initial');
 f.start();await until(()=>f.calls===2&&f.state()==='blocked');
 f.wake();await delay(200);assert.equal(f.calls,2);
});
test('显式继续可消费新增复核，重复相同判断不再推进',async t=>{
 const f=fixture(async({cycle,operation},n,project)=>{
  recordRequirementReview(project.cp,project.id,{revision:1,item:1,status:'gap',gap:'缺材料',finding:'无原件',refs:[]},
   {question:project.goal,sourceTurn:'Q'+n,operation});
  report(cycle,'continue');return {};
 });
 t.after(()=>f.runner.close());
 f.project.cp.researchDirection={revision:1,mode:'proceed',requirements:[{item:1}]};
 f.start();await until(()=>f.state()==='blocked');assert.equal(f.calls,2);
});
test('更换模型后恢复原目标，下一轮使用新连接',async t=>{
 const replacement={...model,model:'second-model',token:'replacement-token'};
 const f=fixture(async({cycle,model:active},n)=>{
  assert.equal(active.token,n===1?model.token:replacement.token);
  assert.equal(active.model,n===1?model.model:replacement.model);
  report(cycle,n===1?'blocked':'complete');return {};
 });
 t.after(()=>f.runner.close());f.start();await until(()=>f.state()==='blocked');
 const originalId=f.saved.id;
 f.runner.control({id:f.project.id,action:'resume',model:replacement});
 await until(()=>f.state()==='completed');assert.equal(f.saved.id,originalId);
 assert(!JSON.stringify(f.saved).includes(replacement.token));
});
test('显式恢复只改变后续连接，在途回合不变，等回报时不额外调用或增加读图权限',async t=>{
 for(const phase of ['active','waiting']){
  const gate=Promise.withResolvers(),calls=[];
  const f=fixture(async({cycle,model:active},n)=>{
   if(n===1)await gate.promise;
   calls.push(active);
   report(cycle,n===1?'wait':'complete');return {};
  });
  t.after(()=>{gate.resolve();return f.runner.close();});
  f.start();await until(()=>f.calls===1);
  if(phase==='waiting'){gate.resolve();await until(()=>f.state()==='waiting');}
  const id=f.project.id,before=structuredClone(f.saved);
  const replacement={...model,base:'https://gateway.invalid/proxy/messages',protocol:'anthropic-messages',token:'replacement-token',
   imageInput:{projectId:id,routing:'auto',session:randomUUID(),reader:{token:'unused'}}};
  assert.equal(f.runner.control({id,action:'resume',model:replacement}).state,phase);
  assert.deepEqual(f.saved,before);
  gate.resolve();await until(()=>f.state()==='waiting');
  f.wake();await delay(180);assert.equal(f.calls,1);
  assert.equal(calls[0].token,model.token);
  // Another tab replaying "start" must not change the selected connection.
  f.start();
  f.project.hostJobs=[{id:'late-return',attempt:1,status:'succeeded'}];f.wake();
  await until(()=>f.state()==='completed');
  assert.equal(calls.length,2);assert.equal(calls[1].token,replacement.token);
  assert.equal(calls[1].base,replacement.base);assert.equal(calls[1].protocol,replacement.protocol);
  assert(!calls[1].imageInput);assert.equal(f.saved.generation,before.generation);
  assert.equal(f.saved.id,before.id);assert(!JSON.stringify(f.saved).includes(replacement.token));
 }
});
test('无效连接或过期方向不能借恢复覆盖已授权目标',async t=>{
 const f=fixture(async({cycle},n)=>{report(cycle,n===1?'wait':'complete');return {};});
 t.after(()=>f.runner.close());f.start();await until(()=>f.state()==='waiting');
 const resume=next=>f.runner.control({id:f.project.id,action:'resume',model:next});
 assert.throws(()=>resume({...model,base:'https://gateway.invalid/messages'}),{code:'invalid_request'});
 f.project.cp.researchDirection={revision:2,mode:'proceed'};
 assert.throws(()=>resume({...model,token:'replacement-token'}),{code:'stale_project'});
 f.wake();await until(()=>f.state()==='paused');assert.equal(f.calls,1);
});
test('工作台保存配对数据和上传文档后，原先受阻的目标各续办一次',async t=>{
 const home=await mkdtemp(join(tmpdir(),'yanxu-goal-inputs-'));
 const library=process.env.YANXU_LIBRARY_DIR;
 process.env.YANXU_LIBRARY_DIR=join(home,'library');
 const store=openProjectStore(home),observed=new Map();
 const runner=createGoalRunner({getProject:store.get,getGoal:store.getGoal,setGoal:store.setGoal,
  isBusy:()=>false,stopCycle(){},async runCycle({project,cycle}){
   const rows=project.cp.experiment?.batches[0].rows;
   observed.get(project.id).push(rows?.[0].candidate??project.papers[0]?.id??null);
   report(cycle,'blocked');
   return {};
  }});
 const unwatch=store.onProjectSaved(runner.wake);
 t.after(async()=>{
  unwatch();await runner.close();store.close();
  if(library===undefined)delete process.env.YANXU_LIBRARY_DIR;else process.env.YANXU_LIBRARY_DIR=library;
  await rm(home,{recursive:true,force:true});
 });
 for(const id of ['csv','document']){
  observed.set(id,[]);
  store.saveClientProject({id,serial:0,goal:'等研究者补充材料',papers:[],cp:createWorkflow({experiment:null}).snapshot()});
  runner.control({id,action:'start',model});
 }
 await until(()=>['csv','document'].every(id=>runner.status(id).state==='blocked'));
 const csv=store.get('csv');
 csv.cp.experiment={type:'paired-values',metric:'score',unit:'',better:'higher',batches:[{id:'batch-1',rows:[{id:'A',baseline:1,candidate:2}]}]};
 store.saveClientProject(csv);
 const summary=directorMessage(csv,'补充了哪些输入？').experimentInput;
 assert.equal(summary.type,'paired-values');
 let readState;
 registerExperimentTools({directorTool(){},sharedTool(name,_description,_schema,read){if(name===summary.detailTool)readState=read;}},{project:csv});
 assert.deepEqual(readState().experimentInput,{type:'paired-values',metric:'score',unit:'',better:'higher',batchCount:1});
 const doc=store.get('document');
 doc.papers.push({id:'DOC-123',title:'实验说明.txt',url:'project/notes',sourceKind:'使用者提供的阅读文本',abstract:'使用相同的输入条件。'});
 store.saveClientProject(doc);
 await delay(250);
 assert.deepEqual(Object.fromEntries(observed),{csv:[null,2],document:[null,'DOC-123']});
 // The researcher corrects one value with the same batch and sample IDs.
 const corrected=store.get('csv');
 corrected.cp.experiment.batches[0].rows[0].candidate=3;
 store.saveClientProject(corrected);
 await until(()=>observed.get('csv').length===3);
 for(const id of observed.keys())store.saveClientProject(store.get(id));
 await delay(220);
 assert.deepEqual(Object.fromEntries(observed),{csv:[null,2,3],document:[null,'DOC-123']});
});
test('自动接续绑定原发言和准备作业，追问、暂停和重送保留原目标',async t=>{
 const f=fixture(async({cycle})=>{
  assert.deepEqual(cycle.preparations,[{id:'probe',attempt:1,currentAttempt:2,status:'succeeded',receiptRef:'receipt-2'}]);
  report(cycle,'complete');return {};
 });
 t.after(()=>f.runner.close());f.busy=true;
 const args={id:f.project.id,model,objective:'交回对照结果'};
 const first={turn:'Q1',operation:'first',question:'请比较两种设置'};
 const second={turn:'Q2',operation:'second',question:'另做一项校准'};
 const probe={id:'probe',attempt:1};
 assert.equal(f.runner.followUp(args,first,probe).scheduled,true);
 f.runner.followUp(args,first,probe);
 const original=structuredClone(f.saved);
 assert.deepEqual(original.preparations,[probe]);
 assert.equal(f.runner.followUp(args,second).reason,'other_goal');
 assert.deepEqual(f.saved,original);
 f.runner.control({id:f.project.id,action:'pause'});
 assert.equal(f.runner.followUp(args,first).scheduled,false);
 assert.equal(f.runner.followUp(args,second).scheduled,false);
 assert.equal(f.saved.id,original.id);
 f.project.hostJobs=[{...probe,attempt:2,status:'succeeded',receiptRef:'receipt-2'}];
 f.busy=false;f.resume();await until(()=>f.state()==='completed');
 assert.equal(f.runner.followUp(args,first,probe).scheduled,false);
 assert.equal(f.calls,1);
});
test('同一研究者发言内先开目标再定首个方向能接续，另一轮改向仍会暂停',async t=>{
 for(const operation of ['first','other']){
  const f=fixture(async({cycle})=>{report(cycle,'complete');return {};});
  t.after(()=>f.runner.close());f.busy=true;
  f.runner.control({id:f.project.id,action:'start',model},{question:'取得原始数据后交回',turn:'Q1',operation:'first'});
  f.project.cp.researchDirection={revision:1,mode:'proceed',sourceTurn:'Q1',operation,limits:'本机'};
  f.busy=false;f.wake();await until(()=>f.state()===(operation==='first'?'completed':'paused'));
  assert.equal(f.calls,operation==='first'?1:0);
 }
});
test('原目标首次取得科学审查结论会续办；重复解释同一回执不会空转',async t=>{
 const entry={kind:'delegation',ref:'original',origin:{execution:'background',role:'experiment'},data:{status:'returned',stage:'approved'}};
 const f=fixture(async({cycle},count)=>{
  if(count===1)entry.data.deliveryReports={'first-result':{finding:'首测结果',receiptRef:'first-result'}};
  else entry.data.outcome={state:'needs_work',receiptRef:'first-result',finding:'仍缺对照 '+count,at:new Date().toISOString()};
  report(cycle,'continue');return {};
 });
 t.after(()=>f.runner.close());
 f.project.cp.archivedEvidence={original:entry};
 f.start();await until(()=>f.state()==='blocked');assert.equal(f.calls,3);
 f.wake();await delay(120);assert.equal(f.calls,3);
});
test('受阻后可恢复，未取得新进展时请求继续不会自循环',async t=>{
 const f=fixture(async({cycle},count)=>{report(cycle,count===1?'continue':'complete');return {};});
 t.after(()=>f.runner.close());f.start();await until(()=>f.state()==='blocked');
 f.wake();await delay(180);assert.equal(f.calls,1);f.resume();await until(()=>f.state()==='completed');
});
test('已受理的目标会收到办理期间交回的结果；暂停或冷启动后须显式恢复',async t=>{
 const gate=Promise.withResolvers();
 const f=fixture(async({cycle},count)=>{if(count===1)await gate.promise;report(cycle,'wait');return {};});
 t.after(()=>f.runner.close());f.start();await until(()=>f.calls===1);
 f.project.hostJobs=[{id:'j',attempt:1,status:'failed'}];f.wake();gate.resolve();
 await until(()=>f.calls===2&&f.state()==='waiting');
 await f.runner.close();assert.equal(f.state(),'paused');f.wake();await delay(110);assert.equal(f.calls,2);
});
test('最后一条有效验收决定和当轮实际回读限制完成判定',()=>{
 const p={id:'p',cp:{researchDirection:{revision:2,requirements:[{item:1}]},requirementReviews:[]}},cycle={objective:'方向'};
 let call;
 registerGoalTool({supplied:new Set(['X:one']),directorTool:(n,d,s,fn)=>{call=fn;}},cycle,p);
 const closed={criterion:'一项',note:'完成',decision:'complete',refs:['X:one']};
 assert.throws(()=>call(closed),/未验收项/);
 p.cp.requirementReviews.push({projectId:'p',revision:2,item:1,status:'supported'});
 assert.throws(()=>call({...closed,refs:['X:other']}),/先回读/);
 assert.equal(call(closed).decision,'complete');
 p.cp.requirementReviews.push({projectId:'p',revision:2,item:1,status:'gap'});
 assert.throws(()=>call(closed),/未验收/);
});

test('过期重送明确给出最新复核，只有带新身份和正确版本的改回才能阻止验收',()=>{
 const p={id:'study',goal:'核对范围',cp:{researchDirection:{revision:1,sourceTurn:'Q1',requirements:[{item:1}]}}};
 const origin={sourceTurn:'Q1',operation:'first',question:p.goal};
 const review=(args,source=origin)=>recordRequirementReview(p.cp,p.id,args,source);
 const query=()=>directionAtTurn(p.cp,p.id,'Q1').requirements[0].review;
 const finish=()=>goalTool({objective:p.goal},p,['X:row'])({criterion:'覆盖三站',decision:'complete',note:'完成',refs:['X:row']});
 const partial={revision:1,item:1,status:'partial',finding:'只覆盖两站',gap:'尚缺第三站',refs:['X:row']};
 const supported={...partial,status:'supported',finding:'三站齐备',gap:''};
 const conflict=(args,reason,source)=>assert.throws(()=>review(args,source),error=>{
  assert.equal(error.code,'review_turn_conflict');
  assert.equal(error.recovery.conflict,reason);
  assert.deepEqual(error.recovery.current,query());
  return true;
 });
 review(partial);
 review(supported);
 for(const row of p.cp.requirementReviews)delete row.reviewVersion; // Simulate an older checkpoint.
 assert.equal(query().reviewVersion,2);assert.equal(query().status,'supported');
 conflict(partial,'superseded');
 assert.equal(finish().recorded,true);
 conflict({...partial,requestId:'correct'},'missing_precondition');
 conflict({...partial,expectedReviewVersion:2},'missing_precondition');
 conflict({...partial,requestId:'correct',expectedReviewVersion:1},'version_mismatch');
 assert.equal(p.cp.requirementReviews.length,2);
 const correct={...partial,requestId:'correct',expectedReviewVersion:2};
 const fixed=review(correct);
 assert.equal(fixed.reviewVersion,3);assert.deepEqual(review(correct),fixed);
 assert.equal(p.cp.requirementReviews.length,3);assert.deepEqual(query(),fixed);
 assert.throws(finish,/未验收项 1/);
 conflict({...correct,finding:'不同结论'},'request_reused');
 conflict({...correct,expectedReviewVersion:3},'request_reused');
 conflict(supported,'superseded');
 const next={...origin,sourceTurn:'Q2',operation:'second'};
 assert.equal(review({...supported,requestId:'final',expectedReviewVersion:3},next).reviewVersion,4);
 conflict(correct,'superseded');
 conflict({...partial,requestId:'late',expectedReviewVersion:4},'stale_turn');
 assert.equal(p.cp.requirementReviews.length,4);assert.equal(finish().recorded,true);
});

function goalTool(cycle,project={id:'sample',cp:{}},refs=[]){
 let update;
 registerGoalTool({supplied:new Set(refs),directorTool:(name,description,schema,fn)=>{update=fn;}},cycle,project);
 return update;
}
test('整体验收不可用旁证略过本目标委托，分项判断只追溯选中的依据',()=>{
 const receipt='X:host-job/study/job/1',paper='X:paper/public',goal={id:'mine'};
 const order={ref:'root',origin:{workType:'scientific_draft',goalSource:goal,mandate:{owner:'experiment'}},data:{jobId:'job'}};
 const project={id:'study',cp:{archivedEvidence:{root:order,row:{origin:{sourceRef:receipt}}},
  researchDirection:{revision:1,requirements:[{item:1},{item:2}]},
  requirementReviews:[{item:1,projectId:'study',revision:1,status:'supported',refs:['row']},
   {item:2,projectId:'study',revision:1,status:'supported',refs:[paper]}]}};
 const complete=(items,source=goal)=>goalTool({source,objective:'研究目标'},project,[paper])({
  criterion:'交付指定内容',decision:'complete',refs:[paper],requirementItems:items,note:'交付结论'}).decision;
 assert.throws(()=>complete(undefined),/原单验收/);
 assert.throws(()=>complete([1]),/原单验收/);
 assert.equal(complete([2]),'complete');
 assert.equal(complete([]),'complete');
 assert.equal(complete(undefined,{id:'another'}),'complete');
 project.cp.archivedEvidence.derived={kind:'measurement',data:{left:{evidenceRef:paper},right:{evidenceRef:'row'}}};
 project.cp.requirementReviews[0].refs=['derived'];
 assert.throws(()=>complete([1]),/原单验收/);
 project.cp.requirementReviews[0].refs=[paper];
 assert.throws(()=>complete(undefined),/原单验收/);
 order.origin.directionRevision=1;
 project.cp.researchDirection.revision=2;
 for(const review of project.cp.requirementReviews)review.revision=2;
 assert.equal(complete(undefined),'complete','新版不依赖旧稿时无需再补旧单');
 project.cp.requirementReviews[0].refs=['row'];
 assert.throws(()=>complete(undefined),/原单验收/,'新版引用旧观测仍须核对其来源');
 order.data.outcome={sourceRef:'root',state:'accepted',receiptRef:receipt};
 assert.equal(complete(undefined),'complete');
});
test('暂停再恢复仍能读到上一轮的具体缺口，操作提示不替代判断',async t=>{
 const f=fixture(async({cycle},n)=>{
  if(n===2)assert.equal(cycle.note,'仍需核对按景分组的差值');
  report(cycle,n===1?'blocked':'complete');
  cycle.report.note='仍需核对按景分组的差值';return {};
 });
 t.after(()=>f.runner.close());f.start();await until(()=>f.state()==='blocked');
 f.runner.control({id:f.project.id,action:'pause'});f.resume();
 assert.equal(restoreResearchGoal(f.saved).lastDecision,'仍需核对按景分组的差值');
 assert.throws(()=>restoreResearchGoal({...f.saved,lastDecision:7}),/目标/);
 await until(()=>f.state()==='completed');assert.equal(f.calls,2);
});
test('引用本目标直接委托的作业结项时核对原主单；其他目标可独立交付',()=>{
 const receipt='X:host-job/study/job/1',artifact=receipt+'/file',independent='X:paper/1';
 const order={ref:'root',origin:{workType:'scientific_draft'},data:{jobId:'job'}};
 const project={id:'study',cp:{discussionLog:[{id:'Q1',followUp:'pursue_goal',dispatchRef:'root'}],
  archivedEvidence:{root:order,artifact:{origin:{sourceRef:artifact}}}}};
 const update=goalTool({source:{id:'goal',turn:'Q1'},objective:'比较两组实测',criterion:'交付结果'},project,[receipt,independent,'artifact','root']);
 const complete=refs=>({decision:'complete',refs,note:'交回已核查结果'});
 assert.throws(()=>update(complete([receipt])),/原单验收/);
 assert.throws(()=>update(complete(['root'])),/原单验收/);
 assert.equal(update(complete([independent])).decision,'complete');
 order.data.outcome={state:'accepted',receiptRef:receipt};
 assert.equal(update(complete(['artifact'])).decision,'complete');
 order.data.outcome.receiptRef='X:host-job/study/second/1';
 assert.equal(update(complete([receipt,'root'])).decision,'complete');
});
test('同一作业分次授权，补测开始后旧验收不能结项，其他目标的重试独立',()=>{
 const a='X:host-job/study/job/1',b='X:host-job/study/job/2';
 const order=(ref,goal,mandateRef,jobId)=>({ref,origin:{workType:'scientific_draft',goalSource:{id:goal},mandateRef},data:{jobId}});
 const root=order('root','a',null,'job'),other=order('other','b',null,'job');
 const evidence={root,other};
 const project={id:'study',cp:{archivedEvidence:evidence}};
 const bindings=new Map([['root',1],['other',2]]);
 const jobs={receiptForDraft:(_id,ref)=>{
  const attempt=bindings.get(ref);
  return attempt?{id:'job',attempt,status:'succeeded',receiptRef:attempt===1?a:b}:null;
 }};
 const complete=(goal,ref)=>{
  let invoke;
  registerGoalTool({supplied:new Set([ref]),directorTool:(_name,_help,_schema,fn)=>{invoke=fn;}},
   {source:{id:goal},objective:'对照分析',criterion:'实测交付'},project,null,null,jobs);
  return invoke({decision:'complete',note:'对照完成',refs:[ref]}).decision;
 };
 assert.throws(()=>complete('a',a),/原单验收/);
 assert.equal(complete('a',b),'complete','独立重试不继承首问的待验收');
 root.data.outcome={state:'accepted',sourceRef:root.ref,receiptRef:a};
 assert.equal(complete('a',a),'complete');
 evidence.supplement=order('supplement','a',root.ref);
 assert.throws(()=>complete('a',a),/原单验收/,'补充步骤尚未冻结');
 evidence.supplement.data.jobId='job';bindings.set('supplement',1);
 assert.throws(()=>complete('a',a),/原单验收/,'同一回执不等于同一交付');
 root.data.outcome.sourceRef='supplement';
 assert.equal(complete('a',a),'complete');
 assert.throws(()=>complete('b',b),/原单验收/);
});
test('阶段目标可先交已读五篇，证据、条目范围和方向版本跨回合与备份保持',async()=>{
 const direction={revision:2,requirements:[{item:1,text:'已读五篇进行阶段汇报'},{item:2,text:'最终齐十篇'}]};
 const p={id:'reading',papers:[],cp:{researchDirection:direction,requirementReviews:[]}};
 const refs=Array.from({length:5},(_,i)=>'X:paper/'+(i+1));
 const complete={decision:'complete',note:'交付已读五篇综述',refs};
 const snapshot={objective:'整理已读的五篇'};
 const stage=goalTool(snapshot,p,refs);
 assert.throws(()=>stage({...complete,criterion:'交付阶段综述',requirementItems:[3]}),/不在当前方向/);
 assert.equal(snapshot.criterion,undefined);
 assert.throws(()=>stage({...complete,criterion:'交付阶段综述',requirementItems:[],refs:[]}),/需要本轮已回读/);
 assert.equal(stage(complete).decision,'complete');assert.deepEqual(p.cp.requirementReviews,[]);
 const selected={objective:'逐项核实阅读成果'};
 const accept=goalTool(selected,p,refs);
 assert.throws(()=>accept({...complete,criterion:'汇报已支持的第一项',requirementItems:[1]}),/未验收项 1/);
 assert.throws(()=>accept({...complete,requirementItems:[]}),/沿用原约定/);
 p.cp.requirementReviews=[{projectId:p.id,revision:2,item:1,status:'supported'}];
 assert.equal(accept(complete).decision,'complete');
 assert.throws(()=>goalTool({objective:'全部',criterion:'齐十篇'},p,refs)(complete),/未验收项 2/);
 for(const goal of [selected,snapshot]){
  const copy=await unpack('',await backup('',p,{...goal,state:'waiting',note:'进展已保存'}),()=>{});
  const restored=restoreResearchGoal(copy.researchGoal);
  assert.deepEqual(restored.requirementItems,goal.requirementItems);assert.equal(restored.requirementRevision,goal.requirementRevision);
  assert.throws(()=>goalTool(restored,p,refs)({...complete,requirementItems:[2]}),/沿用原约定/);
 }
 direction.revision++;
 assert.throws(()=>goalTool(selected,p,refs)(complete),/另一版本/);
});
test('已登记的目标、验收条件和产物类型在同轮和后续办理中均固定，完成需要本轮依据',()=>{
 const stored={objective:'检查本机时钟',criterion:'取得实测回执',completionMode:'evidence'};
 const cycle={objective:stored.objective};
 const initial=goalTool(cycle);
 initial({...stored,note:'已派单',decision:'wait'});
 for(const update of [initial,goalTool({...stored}),goalTool({...stored,completionMode:undefined})]){
  for(const change of [{objective:'写一段建议'},{criterion:'给出建议'},{completionMode:'text'}]){
   assert.throws(()=>update({...change,note:'已完成',decision:'complete'}),/沿用原约定/);
  }
  assert.throws(()=>update({decision:'complete',note:'已完成',refs:[]}),/需要本轮已回读/);
 }
 assert.equal(cycle.report.decision,'wait');
 const verified=goalTool({...stored},undefined,['X:measurement']);
 assert.equal(verified({decision:'complete',note:'核过原始测量',refs:['X:measurement']}).decision,'complete');
 const first=goalTool({objective:stored.objective});
 assert.throws(()=>first({...stored,decision:'complete',note:'还没有回读结果'}),/需要本轮已回读/);
 assert.throws(()=>first({decision:'complete',completionMode:'text',note:'改成交文字即可'}),/沿用原约定/);
});
test('负责人登记标准后研究者插话，接续时沿用中断前的约定',async t=>{
 const interrupt=Promise.withResolvers();
 const f=fixture(async({cycle},count,project)=>{
  const update=goalTool(cycle,project,['X:clock']);
  if(count===1){
   update({criterion:'读回时钟计量记录',requirementItems:[],decision:'continue',note:'开始核对'});
   await interrupt.promise;throw Error('让出本轮');
  }
  assert.equal(cycle.criterion,'读回时钟计量记录');
  assert.deepEqual(cycle.requirementItems,[]);
  assert.throws(()=>update({criterion:'写下时钟的用途',decision:'complete',note:'改交概念说明'}),/沿用原约定/);
  update({decision:'complete',refs:['X:clock'],note:'已核实测量'});return {};
 });
 t.after(()=>f.runner.close());f.start();await until(()=>f.saved?.criterion==='读回时钟计量记录');
 f.runner.preempt(f.project.id);interrupt.resolve();await until(()=>f.state()==='completed');assert.equal(f.calls,2);
});
test('文字目标跨轮保留交付方式，实际交回正文才完成',async t=>{
 const f=fixture(async({cycle},count,project)=>{
  const update=goalTool(cycle,project);
  if(count===1){
   update({criterion:'说明计时边界',completionMode:'text',decision:'wait',note:'等待输入'});
   return {};
  }
  assert.equal(cycle.completionMode,'text');
  update({decision:'complete',note:'解释端到端墙钟与核函数耗时的计量边界'});
  return count===2?{dispatched:true}:{deliveredText:true};
 });
 t.after(()=>f.runner.close());f.start();await until(()=>f.state()==='waiting');
 f.project.hostJobs=[{id:'j',attempt:1,status:'succeeded'}];f.wake();await until(()=>f.state()==='blocked');
 assert.match(f.saved.note,/尚未交付文字/);f.resume();await until(()=>f.state()==='completed');
 assert.deepEqual(f.saved.evidenceRefs,[]);assert.equal(f.saved.completionMode,'text');
});
test('登记完成后又派发委托，等本次交回后再结项',async t=>{
 const f=fixture(async({cycle},count)=>{report(cycle,'complete');return {dispatched:count===1};});
 t.after(()=>f.runner.close());f.start();await until(()=>f.state()==='waiting');
 assert.match(f.saved.lastDecision,/等候岗位/);
 f.project.hostJobs=[{id:'j',attempt:1,status:'succeeded'}];f.wake();
 await until(()=>f.state()==='completed');assert.equal(f.calls,2);
});
test('登记完成后主动改回缺口，收尾受阻且不会自启，恢复并核实后可结项',async t=>{
 const edition='a'.repeat(64),ref='X:library/'+edition+'/method';
 const f=fixture(async({cycle,operation},count,project)=>{
  const tools={},server={supplied:new Set([ref]),directorTool(name,_d,_s,fn){tools[name]=fn;}};
  project.lastRun={op:operation,pendingTurn:{id:'Q'+count}};
  registerDirectionTools(server,{project,question:project.goal,goalCycle:cycle,save:()=>f.wake()});
  registerGoalTool(server,cycle,project);
  const review=tools.review_direction_requirement;
  const supported={item:1,revision:1,status:'supported',refs:[ref],finding:'方法已核对'};
  const partial={...supported,status:'partial',gap:'另一组尚未复核'};
  if(count===1)await review(partial);
  const accepted=await review(supported);
  if(count===1)await assert.rejects(review(partial),e=>e.recovery?.current?.reviewVersion===accepted.reviewVersion&&e.recovery.conflict==='superseded');
  tools.update_research_goal({criterion:'核对两组方法',decision:'complete',refs:[ref],note:'通过'});
  if(count===1)await review({...partial,requestId:'correct',expectedReviewVersion:accepted.reviewVersion});
  return {};
 });
 t.after(()=>f.runner.close());f.project.paperBatch=null;
 f.project.cp.archivedEvidence={[ref]:{kind:'scope',ref,origin:{id:'p',edition,scope:'method'},data:{body:'两组方法原文'}}};
 f.project.cp.researchDirection={revision:1,mode:'proceed',requirements:[{item:1,kind:'literature'}]};
 f.start();await until(()=>f.state()==='blocked');
 assert.match(f.saved.note,/未验收项/);
 await delay(200);assert.equal(f.calls,1);
 f.resume();await until(()=>f.state()==='completed');assert.equal(f.calls,2);
});

test('自动回合不能将目标开关、研究资料或自己的发言当作真实执行授权',async()=>{
 const cp=createWorkflow({experiment:null}).snapshot(),source={id:'Q1',operation:'user-op',answer:'已记录。',question:'先整理素材，准备好等我决定。'};
 cp.discussionLog=[source];cp.phase='awaiting_approval';cp.round=1;cp.outputs.plan={round:1,revision:1,protocol:{},question:'比较两种方法'};
 const p={id:'demo',cp,papers:[],lastRun:{op:'auto-op',action:'talk',goalSource:{id:'g',generation:1,turn:'Q1'},pendingTurn:{id:'Q2',question:'整理素材'}}};
 const tools={};
 registerExperimentTools({directorTool:(name,_description,_schema,call)=>{tools[name]=call;},sharedTool(){}},
  {project:p,question:'整理素材',save(){assert.fail('禁止的派单不能写入计划');}},null);
 await assert.rejects(tools.dispatch_plan({planRef:'P1@1',scope:'execute'}),/真实研究者/);
 assert.equal(cp.planAuthorization,undefined);assert.deepEqual(cp.database.orders,[]);
 assert.equal(goalAuthority(p,'prepare').sourceTurn,'Q1');
 assert.throws(()=>goalAuthority(p,'prepare',{requiresRun:true}),/真实研究者/);
 source.question='允许按当前方向在本机做小实验。';
 const hash=createHash('sha256').update(source.question).digest('hex');
 cp.researchDirection={projectId:p.id,revision:1,mode:'proceed',sourceTurn:'Q1',operation:source.operation,sourceHash:hash};
 assert.equal(goalAuthority(p,'execute').sourceTurn,'Q1');assert.equal(goalAuthority(p,'execute').sourceHash,hash);
 assert.throws(()=>goalAuthority(p,'execute',{goalSource:{...p.lastRun.goalSource,directionOperation:'different-grant'}}),/授权的来源已变化/);
 cp.researchDirection.mode='prepare';assert.throws(()=>goalAuthority(p,'execute'),/仅做准备/);
 cp.researchDirection.mode='proceed';source.actor='system';assert.throws(()=>goalAuthority(p,'execute'),/真实研究者/);
 delete source.actor;source.question='篡改旧上下文';assert.throws(()=>goalAuthority(p,'execute'),/真实研究者/);
});

test('自主轮在真实作业工具中绑定研究者授权，不替停止作业恢复或升级范围',async()=>{
 const cp=createWorkflow({experiment:null}).snapshot(),question='授权本机核对三次观测';
 cp.discussionLog=[{id:'Q1',operation:'real-op',question,answer:'开始检查'}];
 const p={id:'p',cp,hostSessions:{},papers:[],lastRun:{op:'auto-op',goalSource:{id:'g',generation:1,turn:'Q1'},pendingTurn:{id:'Q2',question}}};
 const job={id:'j',status:'awaiting_approval',attempt:0,capability:'python.experiment',directionScope:'execute',dependencies:[]};
 let approval;
 const jobs={get:()=>job,approveWithDependencies:(ticket,decision)=>{approval=decision;return job;}};
 const callbacks={};const directorTool=(name,_description,_schema,handler)=>{callbacks[name]=handler;};
 const server={directorTool,materialReads:new Set()},worker={sharedTool(){},supplied:new Set(),materialReads:new Set()};
 registerJobTools(server,{experimentServer:worker,resourceServer:worker},{hostJobs:jobs,project:p,question},new Set());
 const run=()=>callbacks.run_host_job({id:job.id,reason:'回读冻结清单'});
 await assert.rejects(run(),/真实研究者/);assert.equal(approval,undefined);
 cp.researchDirection={projectId:p.id,revision:1,mode:'proceed',sourceTurn:'Q1',operation:'real-op',sourceHash:createHash('sha256').update(question).digest('hex')};
 await run();assert.equal(approval.sourceTurn,'Q1');assert.equal(approval.decidedInTurn,'Q2');assert.equal(approval.operation,'auto-op');
 await assert.rejects(callbacks.run_host_job({id:job.id,reason:'重启',resume:true,expectedAttempt:0}),/停止/);
 cp.researchDirection.mode='prepare';await assert.rejects(run(),/仅做准备/);
});

test('恢复到新项目的研究记录不能沿用旧运行权限，重新确认可用原方向',()=>{
 const cp=createWorkflow({experiment:null}).snapshot();
 function authorize(project,question,turn,operation){
  project.lastRun={op:operation,pendingTurn:{id:turn}};
  const registry={};registerDirectionTools({directorTool(name,_d,_s,fn){registry[name]=fn;}},{project,question,save(){}});
  registry.record_direction({direction:'核对三次计时',mode:'proceed'});
  project.cp.discussionLog=[...(project.cp.discussionLog||[]),{id:turn,question,operation,answer:'已记录方向。'}];
 }
 const old={id:'old',cp},goalSource={id:'g',generation:1,turn:'Q1'};
 authorize(old,'在本机跑一次计时','Q1','old-direction');
 const copy={id:'copy',cp:forkResearch(structuredClone(cp),'copy')};
 assert.equal(goalAuthority(old,'execute',{goalSource}).sourceTurn,'Q1');
 assert.throws(()=>goalAuthority(copy,'execute',{goalSource}),/真实研究者/);
 // Older backups have no project-bound grant either.
 delete copy.cp.researchDirection.projectId;
 assert.throws(()=>goalAuthority(copy,'execute',{goalSource}),/真实研究者/);
 authorize(copy,'这台机器可以按该方案执行。','Q2','new-direction');
 assert.equal(goalAuthority(copy,'execute',{goalSource}).sourceTurn,'Q2');
 assert.equal(copy.cp.directionHistory.at(-1).sourceTurn,'Q1');
});
