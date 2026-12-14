import assert from 'node:assert/strict';
import {collectPanelItems,panelBucket,panelPlacement} from '../web/widgets/work-panel.mjs';
import {tablePreview} from '../web/widgets/table-preview.mjs';
import {historyStatus,livePaperLabel,paperQueueStatus,taskWidgets,turnHistory} from '../web/widgets/tasks.mjs';
import {environmentApproval,environmentCard,environmentWidgets} from '../web/widgets/environment.mjs';
import {environmentBoardOrder} from '../app/workflow/experiment-board.mjs';
import {applyWidgetChange} from '../app/workflow/widgets.mjs';

const project={id:'project-a',cp:{outputs:{},paperQueue:[{title:'First',status:'pending'}]}};
const errors=(id,error)=>{throw new Error(id,{cause:error});};
const context={project,hosted:true,openSection(){}};
const first=[...collectPanelItems([taskWidgets],context,errors).values()][0];
project.cp.paperQueue.push({title:'Second',status:'pending'});
const more=[...collectPanelItems([taskWidgets],context,errors).values()][0];
assert.equal(more.key,first.key);
project.cp.paperQueue.forEach(p=>p.status='full');
const done=[...collectPanelItems([taskWidgets],context,errors).values()][0];
assert.equal(done.key,first.key);
assert.equal(panelBucket(done.item,null,false),'archive');
assert.equal(panelBucket(done.item,'pinned',false),'current');
assert.equal(panelBucket(done.item,'hidden',true),'hidden');
assert.equal(panelBucket(done.item,null,true),'current');
assert.deepEqual([done.stage,done.kind],['explore','papers']);
const pinned=panelPlacement(null,'pin');
assert.equal(panelPlacement(panelPlacement(pinned,'hide'),'restore'),pinned);
assert.equal(panelPlacement(panelPlacement(null,'hide'),'restore'),null);
assert.equal(panelPlacement(pinned,'pin'),null);
const put={op:'put',id:'readme',title:'论述依据',stage:'write',state:'done'};
const cards=applyWidgetChange([],put);
assert.deepEqual([cards[0].stage,cards[0].state],['write','done']);
assert.equal(applyWidgetChange(cards,{op:'put',id:'readme',title:'论述依据'}),cards);
assert.throws(()=>applyWidgetChange(cards,{...put,state:'unknown'}));
const unrelated=collectPanelItems([{id:'new-module',select:()=>[{id:'raw',title:'其他来源'}]}],context,errors);
assert.equal([...unrelated.values()][0].kind,'other');
console.log('通过 · 工作面板按岗位来源分类、论文清单稳定身份、固定/隐藏/完成与负责人维护接口。');

{
 const session={id:'A',cp:{}},run={hostId:'A',op:'in-flight'};
 const paperBatch={operation:run.op,state:'running',step:'queued',requestIds:Array.from({length:17},(_,i)=>'paper:'+i)};
 const update={op:run.op,paperBatch};
 assert.equal(livePaperLabel(session,run,update),'排队中 · 17 篇');
 paperBatch.step='reader';
 assert.equal(livePaperLabel(session,run,update),'精读中 · 17 篇');
 assert.equal(livePaperLabel({id:'B',cp:{}},run,update),'');
 assert.equal(livePaperLabel(session,run,{...update,op:'another'}),'');
 assert.equal(livePaperLabel(session,run,{op:run.op}),'');
 for(const change of [{operation:'prior'},{state:'finished'},{requestIds:[]}]){
  assert.equal(livePaperLabel(session,run,{...update,paperBatch:{...paperBatch,...change}}),'');
 }
 session.cp.paperQueue=[{status:'full',title:'已有原文'}];
 session.paperBatch=paperBatch;
 assert.equal(livePaperLabel(session,run,update),'','已有持久化进度，不能退回只显示提交数');
 console.log('通过 · 首次回复前仅显示本轮精读提交数，切换会话、批次结束或已有入库进度时清除。');
}

{
 // A submission is visible before any paper has been registered.
 const papers=Array.from({length:18},(_,i)=>({requestId:'paper:p'+i,title:'论文 '+(i+1),status:'pending'}));
 const batch={operation:'ask',requestIds:papers.map(row=>row.requestId),state:'running',step:'queued',stage:'已加入精读队列'};
 const session={id:'reading',cp:{paperQueue:papers},papers:[],paperBatch:batch};
 const status=()=>paperQueueStatus(session);
 const queued=status();
 assert.equal(queued.state,'running');
 assert.match(queued.title,/排队精读.*0 \/ 18 篇已入库/);
 assert.equal(queued.pending,18);
 assert(queued.rows.every(row=>row.queued&&!row.active));
 assert.equal(taskWidgets.select({project:session,hosted:true})[0].title,queued.title);
 assert.equal(paperQueueStatus(null),null);
 assert.equal(paperQueueStatus({id:'another',cp:{paperQueue:[]}}),null);

 Object.assign(batch,{step:'reader',stage:'正在精读论文 4',activeId:papers[3].requestId});
 papers[0].status='full';
 Object.assign(papers[1],{status:'abstract',error:'仅有摘要'});
 papers[2].error='无法取得原文';
 papers[3].error='上轮超时';
 const reading=status();
 assert.deepEqual([reading.full,reading.abstract,reading.pending,reading.issues],[1,1,16,1]);
 assert.match(reading.title,/正在精读.*2 \/ 18 篇已入库.*仅摘要 1 篇.*1 篇待补/);
 assert.equal(reading.detail,batch.stage);
 assert.deepEqual(reading.rows.filter(row=>row.active).map(row=>row.title),['论文 4']);
 assert.equal(reading.rows[2].error,papers[2].error);
 batch.step='knowledge';assert.match(status().title,/正在入库/);
 for(const [state,stopRequested,label] of [['interrupted',true,/已停止/],['interrupted',false,/已中断/],['failed',false,/受阻/],['finished',false,/16 篇未入库/]]){
  Object.assign(batch,{state,stopRequested,stage:''});
  const inactive=status();
  assert.equal(inactive.state,state);
  assert.match(inactive.title,label);
  assert(!inactive.rows.some(row=>row.active||row.queued));
 }
 for(const row of papers){row.status='full';delete row.error;}
 Object.assign(batch,{state:'running',step:'summarize_papers'});
 assert.match(status().title,/正在汇总.*18 \/ 18/);
 batch.state='finished';
 assert.match(status().title,/入库完成.*18 \/ 18/);
 console.log('通过 · 空库可见 18 篇精读排队，区分全文、仅摘要、重试、受阻、主动停止、中断和完成。');
}

{
 // Title-only requests and explicit candidates can have identical titles.
 const prior={operation:'one',paperRequest:['title:同名论文']},next={operation:'two',paperRequest:['paper:second']};
 const queue=[{title:'同名论文',status:'full'},{title:'同名论文',requestId:'paper:second',status:'pending'},{title:'另批论文',status:'pending'}];
 const session={id:'A',cp:{paperQueue:queue},paperBatch:{state:'running',operation:next.operation,step:'reader',stage:'精读第二篇',
  requestIds:next.paperRequest,activeId:'paper:second'}};
 const all=paperQueueStatus(session),first=paperQueueStatus(session,prior),second=paperQueueStatus(session,next);
 assert.equal(all.total,3);
 assert.deepEqual(all.rows.map(row=>row.queued),[false,true,false]);
 assert.deepEqual([first.state,first.total,first.full,first.detail],['finished',1,1,'']);
 assert.deepEqual([second.state,second.total,second.pending,second.detail],['running',1,1,'精读第二篇']);
 assert.equal(second.rows[0].active,true);
 const repeated={operation:'repeated',paperRequest:next.paperRequest};
 assert.deepEqual(paperQueueStatus(session,repeated).rows.map(r=>[r.active,r.queued]),[[false,false]]);
 session.paperBatch.waiting=[repeated];
 const waiting=paperQueueStatus(session,repeated);
 assert.match(waiting.title,/已排队精读/);
 assert.deepEqual(waiting.rows.map(r=>[r.active,r.queued]),[[false,true]]);
 assert.equal(paperQueueStatus(session,{operation:'old',paperRequest:['paper:missing']}),null);
 const other=paperQueueStatus({id:'B',cp:{paperQueue:[queue[1]]}});
 assert.deepEqual([other.state,other.total,other.detail,other.rows[0].active],['pending',1,'',false]);
 console.log('通过 · 同名论文按提交身份分批显示，切换会话后不沿用旧进度。');
}

{
 const citation={stage:'citation_review_failed'},diagnostic={diagnostic:{tool:'verify_citations'}},failed={stage:'tool_failed'};
 assert.equal(historyStatus([]),'');
 assert.equal(historyStatus([citation]),'答复引用待核');
 assert.equal(historyStatus([diagnostic]),'答复引用待核');
 assert.equal(historyStatus([failed]),'1 次工具异常');
 assert.equal(historyStatus([citation,failed,diagnostic]),'1 次工具异常 · 答复引用待核');
 console.log('通过 · 引用待核独立显示，工具异常只统计工具失败。');
}

{
 // Queue updates must not block lazy diagnostics or add them a second time.
 const saved=globalThis.document;
 class Element extends EventTarget{
  constructor(tag){super();this.tag=tag;this.dataset={};this.children=[];}
  append(...nodes){this.children.push(...nodes);}
 }
 try{
  globalThis.document={createElement:tag=>new Element(tag)};
  const progress=new Element('button');
  progress.textContent='排队中 · 18 篇';
  const options={run:'reading',elapsed:'6 秒',progress,populate(history){
   const info=new Element('section');info.textContent=historyStatus([{stage:'tool_failed'},{stage:'citation_review_failed'}]);
   history.append(info);
  }};
  const history=turnHistory(options),[summary]=history.children;
  assert.equal(summary.textContent,'研究过程');
  assert.deepEqual(summary.children.map(el=>el.textContent),['用时 6 秒']);
  assert.deepEqual(history.children,[summary,progress]);
  progress.textContent='精读中 2/18';
  summary.dispatchEvent(new Event('click'));
  for(const open of [true,false,true]){history.open=open;history.ontoggle();}
  assert.equal(history.children.length,3);
  assert.equal(history.children[1].textContent,'精读中 2/18');
  assert.equal(history.children[2].textContent,'1 次工具异常 · 答复引用待核');
  const restored=turnHistory({...options,open:true});
  assert(restored.open);
  assert.equal(restored.children.length,3);
  assert.equal(restored.children[0].children.length,1);
  const diagnosticOnly=turnHistory({...options,elapsed:'',progress:null});
  assert.equal(diagnosticOnly.children.length,1);
  diagnosticOnly.open=true;diagnosticOnly.ontoggle();
  assert.equal(diagnosticOnly.children[1].tag,'section');
 }finally{if(saved===undefined)delete globalThis.document;else globalThis.document=saved;}
 console.log('通过 · 折叠研究过程仅标用时，展开和刷新保留实时精读、工具与引用诊断。');
}

{
 const held={id:'held',cp:{phase:'role_hold',outputs:{},paperQueue:[{status:'pending'}]}};
 const calls=[];
 const items=busy=>[...collectPanelItems([taskWidgets],{
  project:held,hosted:true,busy,resolveHold:()=>calls.push('resolve'),openSection:section=>calls.push(section)
 },errors).values()].map(entry=>entry.item);
 const [papers,waiting]=items(true);
 assert.equal(waiting.open,undefined);
 assert.match(waiting.detail,/任务结束后/);
 papers.open();
 const [,ready]=items(false);
 assert.equal(ready.id,waiting.id);
 ready.open();
 assert.deepEqual(calls,['library','resolve']);
 console.log('通过 · 正在办理时可查看论文，待补件卡先提示等待，任务结束后同一张卡恢复提交。');
}

{
 // Polling the board can observe a failure while the chat still shows a running job.
 const running={id:'ENV1',hostJobId:'job-a',hostFingerprint:'spec-a',hostAttempt:2,
  hostStatus:'running',status:'running',authorization:{},fingerprint:'env-a',spec:{packages:[],torchChannel:'pypi'}};
 const cached={id:'session-a',serial:5,environmentOrders:[running]};
 const failed=environmentBoardOrder({...running,status:'blocked',hostStatus:'failed'});
 const buttons=[],calls=[];
 const saved=globalThis.document;
 try{
  globalThis.document={createElement(tag){
   const el={dataset:{},childElementCount:0,append(...nodes){this.childElementCount+=nodes.length;}};
   if(tag==='button')buttons.push(el);
   return el;
  }};
  environmentCard(failed,{busy:false,approve:order=>calls.push(environmentApproval(order,cached))});
  const retry=buttons.find(b=>b.textContent==='按原范围重试');
  assert.equal(retry.disabled,false);
  retry.onclick();
 }finally{if(saved===undefined)delete globalThis.document;else globalThis.document=saved;}
 const body={projectId:cached.id,id:'job-a',fingerprint:'spec-a'};
 assert.deepEqual(calls,[{route:'jobs/retry',body:{...body,expectedAttempt:2}}]);
 assert.equal(cached.environmentOrders[0].status,'running');
 const stopped={...failed,hostAttempt:0,status:'interrupted',hostStatus:'stopped',authorization:undefined};
 assert.deepEqual(environmentApproval(stopped,cached),{route:'jobs/retry',body:{...body,expectedAttempt:0}});
 const pending={...stopped,status:'awaiting_approval',hostStatus:'awaiting_approval'};
 assert.deepEqual(environmentApproval(pending,cached),{route:'jobs/approve',body});
 const legacy=environmentApproval({id:'ENV2',fingerprint:'env-b'},cached);
 assert.equal(legacy.route,'run');
 assert.equal(legacy.body.action,'provision_environment');
 assert.equal(legacy.body.serial,cached.serial);
 assert.deepEqual(legacy.body.first,{ref:'ENV2',fingerprint:'env-b'});
 const version=order=>environmentWidgets.select({project:{...cached,environmentOrders:[order]},hosted:true})[0].panel.version;
 assert.notEqual(version(failed),version({...failed,hostAttempt:3}));
 console.log('通过 · 看板首次重试沿用展示的失败尝试，未启动即停止、首次批准和旧环境单分别走原有接口。');
}

assert.deepEqual(tablePreview('id,note\r\na,"a,b"\r\nb,"a""c\nsecond"\r\n',',').rows,[['id','note'],['a','a,b'],['b','a"c\nsecond']]);
assert.equal(tablePreview('a,b\n1,2,3',','),null);
assert.equal(tablePreview('a\tb\n'+Array(52).fill('1\t2').join('\n'),'\t').more,true);

const {directionWidgets}=await import('../web/widgets/direction.mjs');
const early={revision:1,direction:'比较多个种子',mode:'proceed',requirements:[{item:1,text:'跨种子误差'}]};
const current={revision:2,direction:'先验单次尝试',mode:'proceed',requirements:[{item:1,text:'单次观测'}]};
const selected={id:'A',cp:{researchDirection:current,directionHistory:[early],requirementReviews:[
 {projectId:'A',revision:2,item:1,status:'supported',finding:'单次观测已回读',refs:['ref']},
 {projectId:'B',revision:1,item:1,status:'supported',finding:'其他项目的证据',refs:[]}
]}};
const list=directionWidgets.select({project:selected,panelReview:true});
assert.equal(list[0].detail,'验收依据已齐 1 / 1 项');
assert.equal(list[1].detail,'验收依据已齐 0 / 1 项');
assert.equal(list[1].panel.state,'done');
assert.deepEqual(directionWidgets.select({project:selected,panelReview:false}),[]);

const {backgroundReports,delegationContext,experimentBoard}=await import('../app/workflow/experiment-board.mjs');
function delegation(ref,role,status){
 return {ref,kind:'delegation',origin:{from:'director',role,projectId:'A',task:{turn:'Q2',operation:'operation-2'},execution:'background',directionRevision:1,attempt:1},
  data:{status,title:'复核 '+role,summary:'原问题阶段记录',evidenceRefs:[]}};
}
const resource=delegation('X:delegation/first','resources','returned'),experiment=delegation('X:delegation/second','experiment','running');
const activity={id:'A',cp:{researchDirection:current,archivedEvidence:{[resource.ref]:resource,[experiment.ref]:experiment}}};
const reports=backgroundReports(activity),board=experimentBoard(activity);
assert(reports.every(report=>report.turn==='Q2'&&report.operation==='operation-2'));
assert.equal(reports.find(row=>row.role==='resources').canStop,false);
assert.equal(reports.find(row=>row.role==='experiment').canStop,true);
assert.equal(board.active,false);
assert.deepEqual(board.lanes.map(row=>[row.role,row.active]),[['experiment',true],['resources',false]]);
assert.match(delegationContext(reports[0],activity.id),/原问题 Q2.*受理方向第 1 版.*现为第 2 版/);
const restored={...activity,id:'copy'};
assert(backgroundReports(restored).every(row=>!row.canStop));
assert(experimentBoard(restored).lanes.every(row=>!row.active));
assert.match(delegationContext(backgroundReports(restored)[0],restored.id),/原项目记录/);
console.log('通过 · 快岗与慢岗独立显示，旧方向的回报归原问，备份副本仅能回看原岗。');

// The transcript and the board consume the same authenticated draft record throughout its life.
const draft=delegation('X:delegation/draft','experiment','running');
draft.origin.workType='scientific_draft';
draft.origin.at='2026-11-30T00:00:00Z';
const assigned={id:'A',cp:{archivedEvidence:{[draft.ref]:draft}}};
function currentDraft(){
 const chat=backgroundReports(assigned)[0],board=experimentBoard(assigned);
 const report=board.lanes.find(lane=>lane.role==='experiment').reports[0];
 assert.deepEqual(report,chat);
 return {chat,events:board.handoffs.filter(event=>event.id.startsWith(draft.ref+'/'))};
}
draft.data.stage='drafting';
let snapshot=currentDraft();
assert.equal(snapshot.chat.stageLabel,'实验主管正在写代码');
assert.equal(snapshot.chat.canStop,true);
assert.deepEqual(snapshot.events.map(event=>event.type),['delegation.issued']);
Object.assign(draft.data,{stage:'reviewing',draftFinishedAt:'2026-11-30T00:02:00Z',jobId:'cpu-job',fingerprint:'f'.repeat(64)});
snapshot=currentDraft();
assert.equal(snapshot.chat.stageLabel,'科研负责人正在审阅代码');
assert.deepEqual(snapshot.events.map(event=>[event.from,event.to,event.type]),[
 ['director','experiment','delegation.issued'],['experiment','director','draft.review']]);
assert.equal(snapshot.chat.reviewedAt,undefined);
for(const [stage,label] of [['approved','科研负责人已放行'],['rejected','科研负责人未放行']]){
 Object.assign(draft.data,{status:'returned',stage,reviewedAt:'2026-11-30T00:03:00Z',reason:'对照原问题审定源码'});
 snapshot=currentDraft();
 assert.equal(snapshot.chat.stageLabel,label);
 assert.equal(snapshot.chat.canStop,false);
 assert.equal(snapshot.events.at(-1).type,'draft.'+stage);
 assert.equal(snapshot.events.at(-1).from,'director');
 assert.equal(snapshot.events.at(-1).at,draft.data.reviewedAt);
 assert.equal(snapshot.events.at(-1).detail,draft.data.reason);
}
delete draft.data.reviewedAt;
Object.assign(draft.data,{status:'stopped',stage:'reviewing'});
snapshot=currentDraft();
assert.equal(snapshot.chat.stageLabel,undefined,'撤回后须呈现已停止，不能继续显示正在审阅');
assert.equal(snapshot.chat.canStop,false);
assert(!snapshot.events.some(event=>event.type==='draft.approved'));
console.log('通过 · 会话与看板依据同份委托区分写代码、提交审阅、放行、退回和停止。');

// A live blocker reaches the same board even before the foreground ask or worker finishes.
{
 const {projectWorkProgress,currentWorkAlerts}=await import('../app/workflow/work-progress.mjs');
 assert.deepEqual(experimentBoard(null).progress,projectWorkProgress(null));
 assert.equal(experimentBoard(null).progress.roles.filter(r=>r.state==='idle').length,5);
 const resource=delegation('X:delegation/probe','resources','blocked');
 resource.data.workBlocker={reason:'等待本次探测',waitingForJob:'device',attempt:1};
 const device={id:'device',projectId:'A',owner:'resources',status:'succeeded',attempt:1};
 const probe={id:'A',cp:{archivedEvidence:{probe:resource}},hostJobs:[device]};
 assert.equal(currentWorkAlerts(projectWorkProgress(probe)).length,0);
 assert.equal(currentWorkAlerts(projectWorkProgress({...probe,hostJobs:[{...device,id:'other'}]})).length,1);
 const progressAt=(status,attempt)=>projectWorkProgress({...probe,hostJobs:[{...device,status,attempt,failureReason:'首次探测失败'}]});
 assert.equal(currentWorkAlerts(progressAt('failed',1))[0].reason,'首次探测失败');
 assert.equal(currentWorkAlerts(progressAt('running',2)).length,0);
 assert.equal(currentWorkAlerts(progressAt('succeeded',2)).length,0);
 assert.equal(progressAt('succeeded',2).roles.find(r=>r.role==='resources').state,'done');
 const original=delegation('X:delegation/progress','experiment','running');
 original.origin.directionRevision=2;
 const reason='训练数据的归档缺少索引',nextAction='从原件重建索引';
 original.data.workBlocker={reason,nextAction,at:'2026-12-01T09:03:00Z'};
 const p={id:'A',cp:{researchDirection:current,archivedEvidence:{[original.ref]:original}}};
 const live={active:true,workers:[{role:'experiment',orderId:original.origin.orderId,label:'正在办理委托'}]};
 const view=()=>experimentBoard(p,live).progress;
 assert.deepEqual(view(),projectWorkProgress(p,live));
 assert.deepEqual(view().roles.map(r=>r.role),['director','experiment','resources','knowledge','maintenance']);
 assert.equal(view().roles[1].state,'blocked');assert.equal(view().roles[1].ref,original.ref);
 const [first]=view().alerts;assert.equal(first.reason,reason);assert.equal(first.nextAction,nextAction);assert.equal(first.scope,'open');
 original.data.status='blocked';original.data.finishedAt='2026-12-01T09:05:00Z';
 assert.equal(view().alerts[0].id,first.id);
 assert.deepEqual(experimentBoard({...p,id:'restored'}).progress.alerts,[]);
 original.origin.series='series';original.origin.attempt=1;
 const replacement=structuredClone(original);replacement.ref+='2';replacement.origin.attempt=2;
 Object.assign(replacement.data,{workBlocker:null,status:'returned'});p.cp.archivedEvidence[replacement.ref]=replacement;
 assert.deepEqual(view().alerts,[]);
 const job={id:'J3',projectId:'A',owner:'resources',status:'failed',attempt:1,failureReason:'小样本驱动不兼容',updatedAt:'2026-12-01T09:00:00Z'};
 const dependent={id:'J4',projectId:'A',owner:'experiment',status:'waiting_dependency',attempt:1,dependencies:[{id:'J3',status:'failed',attempt:1}]};
 p.hostJobs=[job,dependent];assert.equal(view().alerts.length,2);assert.match(view().alerts.find(r=>r.ref==='J3').reason,/驱动/);
 assert.equal(view().roles[1].state,'blocked');
 job.status='running';job.attempt++;dependent.dependencies[0].status='running';assert.deepEqual(view().alerts,[]);
 job.status='stopped';dependent.status='stopped';assert.deepEqual(view().alerts,[]);
 p.hostJobs=[{...job,status:'failed'},{...job,id:'J5',status:'succeeded',updatedAt:'2026-12-01T10:01:00Z'}];
 assert.equal(view().roles.find(r=>r.role==='resources').state,'done','另张已完成工作可更新岗位最近状态');
 assert.equal(view().alerts.find(r=>r.ref==='J3').scope,'receipt','独立尝试的失败可以回查，不能当作所有工作受阻');
 assert.deepEqual(currentWorkAlerts(view()),[]);
 const stopped=experimentBoard(p,{paperBatch:{state:'interrupted',stopRequested:true}}).progress;
 assert.equal(stopped.roles.find(r=>r.role==='knowledge').state,'stopped');assert(!stopped.alerts.some(a=>a.role==='knowledge'));
 const batch=experimentBoard(p,{paperBatch:{state:'running',stage:'正在核对原件'}}).progress;
 assert.equal(batch.roles.find(r=>r.role==='knowledge').state,'active');
 const interrupted={op:'check-1',action:'maintenance',state:'interrupted',message:'核查进程连接中断',finishedAt:'2026-12-01T11:00:00Z'};
 const lastAlert=currentWorkAlerts(experimentBoard({...p,lastRun:interrupted}).progress).at(0);
 assert.equal(lastAlert.role,'maintenance');assert.equal(lastAlert.reason,interrupted.message);
 assert.equal(lastAlert.scope,'receipt');
 console.log('通过 · 岗位实时阻塞、原单接续与去重、跨项目隔离、依赖等待和终态回执。');
}

// A shared technical step can support two independent mandates. One question,
// a matching title, or a recycled ID from a restored project cannot bind a job.
{
 const {mandateWidgets,mandateJobs,boundAttempt}=await import('../web/widgets/mandates.mjs');
 const a=delegation('X:delegation/a','experiment','returned');
 a.origin.workType='scientific_draft';
 a.origin.mandate={goal:'核对两种采样的差别',plan:'固定初始噪声，比较八步采样',deliverable:'同一组输入的逐项结果'};
 Object.assign(a.data,{jobId:'J1',stage:'approved'});
 const correction=structuredClone(a);
 correction.ref='X:delegation/again';correction.origin.mandateRef=a.ref;correction.data.jobId='J2';
 const b=structuredClone(a);b.ref='X:delegation/b';b.data.jobId='J3';
 const imported=structuredClone(a);imported.ref='X:delegation/archived';imported.origin.projectId='earlier';
 const snapshot={id:'A',cp:{archivedEvidence:Object.fromEntries([a,b,correction,imported].map(v=>[v.ref,v]))},
  hostJobs:['J1','J2','J3','J4','diagnostic'].map(id=>({projectId:'A',id,attempt:1,title:a.data.title,status:'succeeded',owner:'experiment',dependencies:id==='J1'?[{id:'env-job'},{id:'diagnostic'}]:[]})),
  environmentOrders:[{id:'ENV1',hostJobId:'env-job',mandateRefs:[b.ref]},{id:'ENV2'}]};
 const roots=()=>experimentBoard(snapshot).mandates;
 let [first,second,history]=roots();assert.equal(roots().length,3);
 assert.deepEqual(first.reportRefs,[a.ref,correction.ref]);assert.deepEqual(first.jobIds,['J1','J2','diagnostic']);
 assert.deepEqual(first.environmentIds,['ENV1']);assert.deepEqual(second.environmentIds,['ENV1']);assert.deepEqual(second.jobIds,['J3']);
 assert.equal(first.label,'待实验主管回报');
 const measured=snapshot.hostJobs[1];measured.receiptRef='R:'+measured.id;
 a.data.deliveryReports={[measured.receiptRef]:{jobId:measured.id,attempt:1,finding:'同一批输入',gap:'仅一批',nextAction:'审核保真指标'}};
 assert.equal(roots()[0].label,'待负责人验收');assert.equal(roots()[0].gap,'仅一批');
 // Another turn retries a failed shared job. The old mandate still owns its original report and blocker.
 const firstRun={draftRef:correction.ref,attempt:1,status:'failed',receiptRef:measured.receiptRef};
 Object.assign(measured,{attempt:2,status:'running',receiptRef:null,draftAttempts:[firstRun]});
 assert.equal(roots()[0].label,'运行需要接续','其他发言的重试不应替换原委托的交付');
 assert.equal(roots()[0].deliveryRef,firstRun.receiptRef);
 const [scoped]=mandateJobs(roots()[0],[measured]);
 assert.deepEqual([scoped.attempt,scoped.status,scoped.historical],[1,'failed',true]);
 assert.equal(boundAttempt(roots(),measured),false,'未被认领的新尝试仍保留独立入口');
 measured.draftAttempts=[{draftRef:correction.ref,attempt:null,status:null,receiptRef:null}];
 assert.equal(roots()[0].label,'待核对原单回执');assert.equal(roots()[0].deliveryRef,undefined);
 Object.assign(measured,{attempt:1,status:'succeeded',receiptRef:firstRun.receiptRef});
 correction.data.stage='reviewing';
 assert.equal(roots()[0].label,'正在审阅实验方案');
 assert.deepEqual(mandateJobs(roots()[0],[measured]),[],'共享清单未获本单放行时，不能借用旧运行结果');
 correction.data.stage='approved';
 measured.draftAttempts=[{...firstRun,draftRef:b.ref}];
 assert.equal(roots()[0].label,'待核对原单回执','索引只给其他稿件放行时，本单不能认领唯一一次尝试');
 delete measured.draftAttempts;
 const oldJob=a.data.jobId;
 a.data.jobId=measured.id;a.data.outcome={state:'needs_work',jobId:measured.id,attempt:1,receiptRef:firstRun.receiptRef,finding:'首次缺少对照'};
 assert.equal(roots()[0].label,'待实验主管回报','缺少步骤标识的旧回报与决定不能代替同一次实测的新问题');
 a.data.jobId=oldJob;delete a.data.outcome;
 assert.equal(first.state,'waiting');assert.equal(first.deliverable,a.origin.mandate.deliverable);
 assert.equal(history.state,'history');assert.deepEqual(history.jobIds,[]);
 assert(!roots().some(r=>r.jobIds.includes('J4')||r.environmentIds.includes('ENV2')));
 a.data.outcome={state:'accepted',receiptRef:'R:J2',jobId:'J2',attempt:1,finding:'已核对两组实测结果'};
 first=roots()[0];assert.equal(first.state,'accepted');assert.equal(first.finding,a.data.outcome.finding);
 const widgets=mandateWidgets.select({project:snapshot,mandates:roots()});assert.equal(widgets.length,3);
 assert.equal(widgets[0].title,a.origin.mandate.goal);assert.equal(widgets[0].panel.state,'done');
 console.log('通过 · 目标、补充办理与可复用环境按原单关联；无关同名作业单列，验收前不把运行成功标成目标完成。');
}

{
 const root=delegation('X:delegation/sizing','resources','returned');root.origin.orderId='sizing';root.data.title='确认小规模实验的计算预算';
 const peer=delegation('X:delegation/sizes','experiment','returned');Object.assign(peer.origin,{from:'resources',parentId:'sizing'});
 const foreign=structuredClone(peer);foreign.ref+='-other';foreign.origin.projectId='elsewhere';
 const p={id:'A',cp:{archivedEvidence:Object.fromEntries([root,peer,foreign].map(e=>[e.ref,e]))}};
 const [order]=experimentBoard(p).mandates;assert.equal(order.owner,'resources');assert.equal(order.kind,'investigation');
 assert.equal(order.state,'delivered');assert.deepEqual(order.reportRefs,[root.ref,peer.ref]);
}

// A receipt may be under a folded group, delivered again to another question, or waiting for its original turn.
{
 const {receiptDeliveryKey}=await import('../web/widgets/job-replies.mjs');
 const {observeReceiptVisibility}=await import('../web/widgets/receipt-visibility.mjs');
 const doc=new EventTarget(),observed=new Set(),frames=[],calls=[];
 let intersect;
 doc.visibilityState='visible';
 doc.defaultView={innerWidth:100,innerHeight:100,requestAnimationFrame:fn=>frames.push(fn),IntersectionObserver:class{
  constructor(fn){intersect=fn;}
  observe(node){observed.add(node);}
  unobserve(node){observed.delete(node);}
 }};
 const receipts=['first','second','missing'].map(operation=>({
  receiptRef:'X:host-job/P/shared/1',projectId:'P',operation,timing:{queuedAt:'2026-01-01T00:00:00Z'}
 }));
 const slot={dataset:{operation:'first'}},fold={parentElement:slot,dataset:{}};
 const nodes=receipts.map((item,i)=>{
  const root=i===0?slot:{dataset:{operation:i===1?'second':undefined}};
  return {dataset:{deliveryKey:receiptDeliveryKey(item)},isConnected:true,parentElement:i===0?fold:root,
   folded:i===0,closest(selector){return selector==='.job-replies'?root:this.folded?fold:null;},
   getBoundingClientRect(){return {left:1,top:1,right:50,bottom:20};}};
 });
 const container={querySelectorAll:()=>nodes};
 const track=observeReceiptVisibility(async item=>{
  calls.push(item.operation);return {firstVisibleAt:'2026-01-02T00:00:00Z'};
 },()=>{},doc);
 track(container,'P',receipts);
 assert.deepEqual([...observed],[nodes[0],nodes[1]],'只有两处原问题的回执可以登记');
 async function notify(){
  intersect([...observed].map(target=>({target,isIntersecting:true,intersectionRect:{width:30,height:10}})));
  for(const callback of frames.splice(0))callback();
  await new Promise(resolve=>setImmediate(resolve));
 }
 doc.visibilityState='hidden';await notify();assert.deepEqual(calls,[]);
 doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));await notify();
 assert.deepEqual(calls,['second'],'折叠内容不应登记可见');
 nodes[0].folded=false;doc.querySelector=()=>({contains:()=>false});await notify();
 assert.deepEqual(calls,['second'],'设置窗口遮挡时不能登记原问题可见');
 doc.querySelector=()=>null;doc.dispatchEvent(new Event('close'));
 for(const callback of frames.splice(0))callback();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['second','first'],'关闭设置后无需滚动即可确认原问题可见');
 await notify();
 assert.deepEqual(calls,['second','first'],'展开原问中的历史回执后独立登记且只登记一次');
 track(container,'other',receipts);assert.equal(observed.size,0);
 console.log('通过 · 原问题内的折叠回执在前台展开后登记，复用回执分别确认，项目兜底区和后台标签页不计入。');
}
