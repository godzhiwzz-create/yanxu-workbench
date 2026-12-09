import assert from 'node:assert/strict';
import {collectPanelItems,panelBucket,panelPlacement} from '../web/widgets/work-panel.mjs';
import {tablePreview} from '../web/widgets/table-preview.mjs';
import {taskWidgets} from '../web/widgets/tasks.mjs';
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
 const {mandateWidgets}=await import('../web/widgets/mandates.mjs');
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
