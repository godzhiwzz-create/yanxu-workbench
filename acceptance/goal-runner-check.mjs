import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {forkResearch} from '../app/workflow/vault.mjs';
import {registerDirectionTools} from '../app/opencode/direction-tools.mjs';
import {registerJobTools} from '../app/opencode/workbench-jobs.mjs';
import {goalAuthority} from '../app/opencode/goal-authority.mjs';
import {backup,unpack,restoreResearchGoal} from '../app/opencode/backup.mjs';
import {registerExperimentTools} from '../app/opencode/experiment-tools.mjs';
import {createGoalRunner,registerGoalTool} from '../app/opencode/goal-runner.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';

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

function goalTool(cycle,project={id:'sample',cp:{}},refs=[]){
 let update;
 registerGoalTool({supplied:new Set(refs),directorTool:(name,description,schema,fn)=>{update=fn;}},cycle,project);
 return update;
}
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
