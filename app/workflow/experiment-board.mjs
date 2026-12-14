// One read model for the local App and browser workbench. Only runtime receipts can mark a worker active.
import {projectWorkProgress} from './work-progress.mjs';
import {workMandates} from './work-mandates.mjs';
import {formalOrderPlanRef as planOf} from './plan-mandate.mjs';
import {scientificDraftFacts} from './scientific-draft.mjs';
import {currentPlanRef} from './plan-dispatch.mjs';
import {resourcePreparationSummary} from './preparation-order.mjs';
import {memoryFacts} from './memory-facts.mjs';
import {activityExcerpt} from './activity-excerpt.mjs';
import {isUncheckedPreparation} from './store.mjs';
import {canConsult} from './handoff.mjs';
import {boardProtocol} from './board.mjs';
import {roles as roleTasks} from './roles.mjs';

const roles=['experiment','resources'];
const hostJobStates={awaiting_approval:'待科研负责人安排作业',succeeded:'作业已完成',failed:'作业未完成',stopped:'作业已停止',interrupted:'作业已中断'};
const ticketLabels={issued:'已派单',taken:'已接单',delivered:'已交回',accepted:'已验收'};
export const delegationStatusLabel={blocked:'任务受阻',issued:'已派出，等待回报',queued:'已排队',running:'调查中',stopping:'正在停止',stopped:'已停止',returned:'已交回岗位意见',unconfirmed:'岗位回执未确认',failed:'委托遇到问题',interrupted:'委托已中断'};
const events={'order.issued':'派发工单','order.taken':'接手工单','order.delivered':'交付回执','order.accepted':'验收回执','order.interrupted':'办理中断'};
const brief=(value,limit=380)=>activityExcerpt(value,undefined,limit);

function delegationEntries(project){
 return Object.values(project?.cp?.archivedEvidence||{}).filter(entry=>entry?.kind==='delegation'&&roles.includes(entry.origin?.role));
}
function delegationReport(project,{ref,origin,data}){
 const report={ref,from:origin.from,at:origin.at,goal:brief(data.title,320),summary:brief(data.summary,1100),status:data.status};
 if(origin.execution!=='background')return report;
 const currentRevision=project.cp.researchDirection?.revision??null;
 // In the compact lists use readable citation numbers. The inspector keeps the full report and original links.
 const evidenceRefs=Array.isArray(data.evidenceRefs)?data.evidenceRefs:[];
 const summary=typeof data.summary==='string'?data.summary.replace(/\[([^\]\n]{1,512})\]/g,(token,source)=>{
  const i=evidenceRefs.indexOf(source);return i<0?token:'〔依据 '+(i+1)+'〕';
 }):'';
 return {...report,summary:brief(summary,1100),execution:'background',projectId:origin.projectId,turn:origin.task?.turn,operation:origin.task?.operation,
  role:origin.role,directionRevision:origin.directionRevision??null,direction:brief(origin.direction,180),currentRevision,
  ...scientificDraftFacts({origin,data}),attempt:origin.attempt,canStop:!['approved','rejected','blocked'].includes(data.stage)&&origin.projectId===project.id&&['queued','running'].includes(data.status)};
}
export function backgroundReports(project){
 return delegationEntries(project).filter(entry=>entry.origin.execution==='background').map(entry=>delegationReport(project,entry));
}
export function delegationContext(report,projectId){
 const direction=report.directionRevision==null?'受理时尚未登记方向':'受理方向第 '+report.directionRevision+' 版';
 const current=report.currentRevision!=null&&report.currentRevision!==report.directionRevision?'现为第 '+report.currentRevision+' 版':'';
 return [report.projectId!==projectId?'原项目记录':'',report.turn?'原问题 '+report.turn:'',direction,current,report.direction].filter(Boolean).join(' · ');
}

export function boardWorker({role,task,input,sessionId}){
 if(role==='experiment'&&input?.mandateRef&&input.receiptRef)
  return {role,sessionId:sessionId||null,orderId:input.mandateRef,label:'正在核对实测结果与原始材料'};
 const orderId=input?.order?.id||input?.orderId||null;
 let label='正在办理工单';
 if(input?.orderId&&input.goal)label=brief(input.goal,96);
 else if(role==='resources'&&input?.order?.scope==='provision')label='正在接手项目环境工单';
 else if(role==='resources'&&task?.startsWith('为本机实验配置项目隔离 Python 环境'))label='正在核对项目环境需求';
 else if(input?.from)label='正在核对跨岗补件';
 else if(input?.order?.scope==='prepare'){
  if(role==='resources')label='正在核对设备实测与执行条件';
  else label=input.protocol?.executor==='paired-values-v1'?'正在核对 CPU 复算口径':'正在准备实验代码';
 }else if(task===roleTasks.experiment.prepare)label='正在向资源岗拟定执行要求';
 else if(task===roleTasks.resources.preflight)label='正在预检设备和冻结输入';
 else if(task===roleTasks.experiment.report)label='正在按原始观测核对实验结果';
 if(role==='knowledge')label='正在维护知识库';
 if(role==='maintenance')label='正在核查项目';
 return {role,sessionId:sessionId||null,orderId,label:orderId&&!input?.goal?label+' · '+orderId:label};
}

function holdView(hold){
 if(!hold)return null;
 const report=hold.consultation;
 return {role:hold.role||null,nextOwner:hold.nextOwner||null,reason:brief(hold.reason),nextAction:brief(hold.nextAction),
  resolved:report?.resolved===true,summary:brief(report?.summary),refs:report?.cited||hold.evidence||[]};
}
function graphicsSummary(graphics){
 if(!graphics)return '';
 if(!Array.isArray(graphics.devices))return brief(graphics.source)||'图形设备查询不可用';
 if(!graphics.devices.length)return '本次查询未返回 GPU';
 return graphics.devices.map(device=>{
  const memory=Number.isFinite(device.totalMiB)?device.totalMiB+' MiB 显存':device.memory||device.memoryType;
  const free=Number.isFinite(device.freeMiB)?'瞬时空闲显存 '+device.freeMiB+' MiB':null;
  return [brief(device.model),memory,free].filter(Boolean).join(' · ');
 }).filter(Boolean).join('，');
}
function ticket(cp,order,planRef){
 const kind=/^[WR]P\d+-\d+$/.test(order.id)?'prepare':'execute';
 const report=order.report;
 const unchecked=isUncheckedPreparation(order);
 const draft=cp.preparationDrafts?.[order.id]||(unchecked?report:null);
 const block=cp.dispatchErrors?.[order.id];
 const hold=holdView(cp.preparationHandoffs?.[order.id]||report?.resumedFrom);
 let summary=brief(report?.summary);
 if(order.to==='resources'&&kind==='prepare'&&report?.device)
  summary=[resourcePreparationSummary(report.device),graphicsSummary(report.device.graphics)].filter(Boolean).join(' ');
 const refs=[];
 if(kind==='prepare'&&order.to==='resources'&&report?.device)refs.push(order.id+'/device');
 if(report?.observation)refs.push(order.id+'/observation');
 if(report?.executionReceipt){
  refs.push(order.id+'/executionReceipt');
  const device=report.executionReceipt.device||{};
  summary=[report.executionReceipt.executor,device.backend,device.cpuModel,
   Number.isSafeInteger(report.observation?.rows?.length)?'已交付 '+report.observation.rows.length+' 行观测':null].filter(Boolean).join(' · ');
 }
 if(report&&kind==='execute'&&order.to==='experiment'){
  refs.push(order.id+'/report');
  if(report.rawRef)refs.push(report.rawRef+'/observation');
  summary=brief(report.limit||report.summary);
 }
 const status=block||draft?'blocked':order.status;
 let label=block?'待接续':ticketLabels[order.status]||'状态未知';
 if(draft)label=draft.verification?.syntax==='failed'?'草稿需修订':'草稿待核验';
 if(!draft&&report?.verification?.syntax==='passed')label='已核验代码';
 return {id:order.id,from:order.from,to:order.to,kind,planRef,parentId:order.parentId||null,status,label,
  goal:brief(order.goal),summary:brief(block||draft?.verification?.reason||summary),refs:[...new Set([...refs,...(report?.resumedFrom?.consultation?.cited||[])])],hold};
}

function appendConsultations(trail,cp,byTicket){
 const seen=new Set();
 function add(hold,associatedOrder){
  if(!canConsult(hold))return;
  const order=byTicket.get(hold.orderId||associatedOrder);
  if(!order)return;
  function record(at,returned){
   if(!Number.isFinite(Date.parse(at)))return;
   const type=returned?'handoff.returned':'handoff.requested';
   const id=[order.id,hold.role,hold.nextOwner,type,at].join('/');
   if(seen.has(id))return;
   seen.add(id);
   trail.push({id,type,orderId:order.id,at,planRef:order.planRef,
    from:returned?hold.nextOwner:hold.role,to:returned?hold.role:hold.nextOwner,
    label:returned?(hold.consultation.resolved?'已交回补件依据':'已说明证据缺口'):'提出跨岗核对请求',
    detail:brief(returned?hold.consultation.summary:hold.nextAction),refs:returned?hold.consultation.cited||[]:hold.evidence||[]});
  }
  record(hold.requestedAt,false);
  if(hold.consultation)record(hold.consultation.completedAt,true);
 }
 for(const commit of cp.commits||[])add(commit.handoff);
 add(cp.handoff);
 for(const [id,hold] of Object.entries(cp.preparationHandoffs||{}))add(hold,id);
 for(const order of cp.database?.orders||[])if(order.report?.resumedFrom)add(order.report.resumedFrom,order.id);
 if(seen.size)trail.sort((a,b)=>(Date.parse(a.at)||0)-(Date.parse(b.at)||0));
}

export function environmentBoardOrder(order){
 const {id,from,recipient,purpose,status,requested,spec,fingerprint,authorization,progress,receipt,receiptRef,createdAt,updatedAt}=order;
 const facts=order.facts&&{python:order.facts.python,device:order.facts.device&&{
  platform:order.facts.device.platform,architecture:order.facts.device.architecture,cpuModel:order.facts.device.cpuModel,
  ...memoryFacts(order.facts.device),
  graphics:order.facts.device.graphics,workspaceDiskFreeBytes:order.facts.device.workspaceDiskFreeBytes,capturedAt:order.facts.device.capturedAt
 }};
 return {id,from,recipient,purpose,status,requested,spec,fingerprint,authorization,progress,receipt,receiptRef,createdAt,updatedAt,facts,...(order.mandateRefs?.length?{mandateRefs:order.mandateRefs}:{}),
  ...(order.hostJobId?{hostJobId:order.hostJobId,hostFingerprint:order.hostFingerprint,hostAttempt:order.hostAttempt,hostStatus:order.hostStatus}:{})};
}

function appendEnvironmentEvents(trail,orders){
 for(const order of orders){
  function add(type,from,to,at,label,detail,refs){
   if(!from||!to||!at)return;
   trail.push({id:order.id+'/'+type,orderId:order.id,planRef:null,type,from,to,at,label,detail,refs});
  }
  add('environment.requested',order.from,'resources',order.createdAt,'拟定环境工单',order.purpose);
  if(order.authorization&&order.spec)add('environment.authorized',order.authorization.source==='director'?'director':'researcher','resources',order.authorization.at,'授权本单配置',order.spec.packages.join('、'));
  if(order.receipt&&order.receiptRef)add('environment.receipt','resources',order.recipient,order.updatedAt,
   order.status==='ready'?'自检回执已可取用':'返回环境缺口',order.receipt.reason,[order.receiptRef]);
 }

}

export function experimentBoard(project,activity={}){
 const {active=false,workers=[]}=activity;
 const cp=project?.cp||{},phase=cp.phase||'intake',ref=currentPlanRef(cp);
 const sourcePlan=cp.outputs?.plan;
 const plan=ref?{ref,question:brief(sourcePlan.question,650),executor:sourcePlan.protocol?.executor||null,
  protocol:boardProtocol(sourcePlan.protocol),
  requirements:(sourcePlan.requirements||[]).map(item=>typeof item==='string'?{key:null,question:brief(item)}:{key:item.key||null,question:brief(item.question)}),
  expectations:(sourcePlan.expectations||[]).map(item=>({key:item.key||null,expect:brief(item.expect)}))}:null;
 const raw=(cp.database?.orders||[]).filter(order=>roles.includes(order.to));
 const byId=new Map(raw.map(order=>[order.id,order]));
 const orders=raw.map(order=>ticket(cp,order,planOf(order,byId)));
 const byTicket=new Map(orders.map(order=>[order.id,order]));
 const grants=[cp.planAuthorization,...raw.map(order=>order.authorization)].filter(grant=>grant&&ref&&grant.planRef===ref);
 const grant=grants.find(g=>g.scope==='execute')||grants.find(g=>g.scope==='prepare');
 const authorization=grant?{scope:grant.scope,source:grant.source||null,planRef:ref,...(grant.sourceTurn?{sourceTurn:grant.sourceTurn}:{}),...(grant.reason?{reason:grant.reason}:{})}:null;
 const hostJobs=project?.hostJobs||[];
 const delegations=delegationEntries(project);
 const live=workers.filter(worker=>roles.includes(worker.role));
 const lanes=roles.map(role=>{
  const reports=delegations.filter(entry=>entry.origin.role===role).map(entry=>delegationReport(project,entry));
  const ongoing=reports.find(report=>report.projectId===project.id&&report.execution==='background'&&['running','stopping'].includes(report.status));
  const own=orders.filter(order=>order.to===role);
  const worker=live.find(w=>w.role===role);
  const current=own.filter(order=>order.planRef===ref&&ref);
  const last=current.at(-1);
  let label=last?last.label:ref?'待派单':'暂无工单';
  if(!last&&own.length&&!ref)label=own.at(-1).label;
  const environment=role==='resources'&&(project?.environmentOrders?.find(order=>order.status==='running')||project?.environmentOrders?.find(order=>order.status==='planning')||project?.environmentOrders?.at(-1));
  if(environment?.status==='running')label='正在配置项目环境 · '+environment.id;
  else if(environment&&!last)label=({planning:'正在拟定环境配置',ready:'环境已就绪',blocked:'环境准备受阻',interrupted:'环境准备已中断',awaiting_approval:'待科研负责人安排环境'})[environment.status]||label;
  if(worker)label=worker.label||(worker.orderId?'正在办理 '+worker.orderId:'正在办理工单');
  else if(last?.kind==='execute'&&last.status==='taken'&&role==='experiment'){
   const child=orders.find(order=>order.parentId===last.id);
   if(child&&['issued','taken'].includes(child.status))label='等待资源主管交回 '+child.id;
   else if(child?.status==='delivered')label='资源回执已到';
  }
  const underway=hostJobs.find(job=>job.owner===role&&['running','stopping'].includes(job.status));
  const waiting=hostJobs.find(job=>job.owner===role&&job.status==='waiting_dependency');
  const queued=hostJobs.find(job=>job.owner===role&&job.status==='queued');
  if(!worker&&underway)label=underway.status==='stopping'?'正在停止作业':underway.progress?.message||'正在运行后台作业';
  else if(!worker&&ongoing)label=(ongoing.stageLabel||delegationStatusLabel[ongoing.status])+' · '+brief(ongoing.goal,80);
  else if(!worker&&queued)label='作业已排队';
  else if(!worker&&waiting)label='已授权，等待前置作业';
  else if(!worker&&!environment&&!last){
   const job=hostJobs.find(item=>item.owner===role);
   const report=reports.at(-1);
   if(job&&(!report||job.updatedAt>=report.at))label=hostJobStates[job.status]||label;
   else if(report)label=report.stageLabel||delegationStatusLabel[report.status]||'已有岗位委托';
  }
  const legacyEnvironment=environment?.status==='running'&&!environment.hostJobId;
  return {role,sessionId:worker?.sessionId||project?.hostSessions?.[role]||null,active:!!(worker||underway||ongoing||legacyEnvironment),
   activeOrder:worker?.orderId||underway?.id||ongoing?.ref||(legacyEnvironment?environment.id:null),label,orders:own,reports};
 });
 const handoffs=(cp.database?.events||[]).flatMap(event=>{
  const order=byTicket.get(event.entityRef),label=events[event.type];
  if(!order||!label)return [];
  return [{id:event.eventId,from:event.actor,to:event.recipient,orderId:order.id,type:event.type,label,at:event.time||null,planRef:order.planRef}];
 });
 const environments=(project?.environmentOrders||[]).map(environmentBoardOrder);
 appendConsultations(handoffs,cp,byTicket);
 appendEnvironmentEvents(handoffs,environments);
 for(const {ref,origin,data} of delegations){
  if(data.workBlocker?.at)handoffs.push({id:ref+'/blocked/'+data.workBlocker.at,type:'delegation.blocked',at:data.workBlocker.at,
   from:origin.role,to:origin.from,label:'任务受阻',detail:brief(data.workBlocker.reason),refs:[ref]});
  handoffs.push({id:ref+'/issued',type:'delegation.issued',at:origin.at,from:origin.from,to:origin.role,
   label:origin.workType==='scientific_draft'?'委托编写实验代码':'交付科研问题',detail:brief(data.title),refs:[ref]});
  if(origin.workType==='scientific_draft'&&data.draftFinishedAt)handoffs.push({id:ref+'/review',type:'draft.review',at:data.draftFinishedAt,
   from:'experiment',to:'director',label:'提交冻结代码审阅',detail:brief(data.jobId),refs:[ref]});
  if(origin.workType==='scientific_draft'&&data.reviewedAt)handoffs.push({id:ref+'/decision',type:'draft.'+data.stage,at:data.reviewedAt,
   from:'director',to:'experiment',label:data.stage==='approved'?'负责人已放行':'负责人未放行',detail:brief(data.reason),refs:[ref]});
  if(data.finishedAt&&!(data.status==='blocked'&&data.workBlocker?.at)&&!(origin.workType==='scientific_draft'&&data.reviewedAt))handoffs.push({id:ref+'/reply',type:'delegation.'+data.status,at:data.finishedAt,
   from:origin.role,to:origin.from,label:delegationStatusLabel[data.status],detail:brief(data.summary),refs:[ref]});
 }
 if(environments.length||delegations.length)handoffs.sort((a,b)=>(Date.parse(a.at)||0)-(Date.parse(b.at)||0));
 const archives=(cp.database?.experiments||[]).map(item=>({id:item.id,orderId:item.orderId,planRef:item.planRef||byTicket.get(item.orderId)?.planRef||null,summary:brief(item.summary)}));
 const prepHold=raw.filter(order=>byTicket.get(order.id).planRef===ref).map(order=>cp.preparationHandoffs?.[order.id]).find(h=>h&&!h.consultation?.resolved);
 const relevantHold=cp.handoff||prepHold;
 const hold=holdView(relevantHold);
 const preparationPending=authorization?.scope==='prepare'&&orders.some(order=>
  order.planRef===ref&&order.kind==='prepare'&&!['delivered','accepted'].includes(order.status));
 let decision=null;
 if(hold){
  if(!hold.resolved&&!canConsult(relevantHold)&&(relevantHold.outcome==='decision'||['researcher','user','human'].includes(hold.nextOwner)))
   decision={kind:'decision',owner:'director',text:hold.nextAction||hold.reason};
 }else if(ref&&phase==='awaiting_data'&&!preparationPending)decision={kind:'input',text:'正式方案 '+ref+' 仍需补齐该版本指定的实验输入。'};
 else if(ref&&phase==='awaiting_approval'&&!preparationPending&&authorization?.scope!=='execute')
  decision={kind:'authorize',owner:'director',text:'科研负责人可依据当前方向安排 '+ref+' 的准备与执行。'};
 const direction=cp.researchDirection;
 return {phase,active,mandates:workMandates(project),progress:projectWorkProgress(project||{},activity),plan,authorization,decision,...(direction?{direction:{mode:direction.mode,topic:direction.direction,limits:direction.limits,sourceTurn:direction.sourceTurn}}:{}),lanes,handoffs,archives,hold,hostJobs,environmentOrders:environments};
}
