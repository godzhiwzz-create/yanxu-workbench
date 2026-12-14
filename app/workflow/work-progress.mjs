// The board and the director read the same current work. Each alert identifies one
// ticket and one obstruction, so another supervisor finishing cannot clear it.
import {activityExcerpt} from './activity-excerpt.mjs';
import {deliveryAt,draftJob} from './work-mandates.mjs';
import {currentPlanRef} from './plan-dispatch.mjs';
import {handoffReference} from './handoff.mjs';

const roleIds=['director','experiment','resources','knowledge','maintenance'];
const priority={idle:0,done:1,stopped:1,interrupted:1,blocked:1,waiting:3,active:5};
const excerpt=(v,limit=260)=>activityExcerpt(v,undefined,limit);
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:null;
const stamp=value=>Date.parse(value)||0;

function delegationProgress(project,observe){
 const entries=Object.values(project.cp?.archivedEvidence||{}).filter(e=>e?.kind==='delegation'&&e.data&&e.origin);
 const bySeries=new Map(),drafts=new Map(),byRef=new Map();
 for(const entry of entries){
  const {origin,ref}=entry;
  if(origin.projectId&&origin.projectId!==project.id)continue;
  byRef.set(ref,entry);
  if(origin.workType==='scientific_draft')drafts.set(origin.mandateRef||ref,ref);
  const previous=bySeries.get(origin.series||ref);
  if(!previous||(origin.attempt||0)>=(previous.origin.attempt||0))bySeries.set(origin.series||ref,entry);
 }
 for(const {ref,origin,data} of bySeries.values()){
  const {role,attempt}=origin,{status,workBlocker,stage}=data;
  const live=['issued','running','queued','stopping'].includes(status);
  const direction=project.cp?.researchDirection;
  if(!live&&origin.workType==='scientific_draft'&&drafts.get(origin.mandateRef||ref)!==ref)continue;
  if(!live && origin.directionRevision!=null && direction && origin.directionRevision!==direction.revision)continue;
  const at=data.finishedAt||workBlocker?.at||data.draftFinishedAt||data.startedAt||origin.at;
  const record=(state,label,details)=>observe(role,state,ref,label,at,details);
  if(status==='stopped'){record('stopped','委托已停止');continue;}
  // A retry keeps the same frozen job. Its latest attempt supplies the current
  // progress, while the blocker's original attempt remains in the ticket history.
  const awaited=workBlocker?.waitingForJob&&project.hostJobs?.find(job=>
   (!job.projectId||job.projectId===project.id)&&job.owner===role&&
   job.id===workBlocker.waitingForJob&&job.attempt>=workBlocker.attempt);
  if((live||status==='blocked')&&awaited){
   if(awaited.status==='succeeded'){
    observe(role,'done',ref,'诊断回执已交回',awaited.updatedAt||at);continue;
   }
   if(['queued','running','waiting_dependency','stopping','failed','interrupted','stopped'].includes(awaited.status))
    continue; // jobsProgress presents this attempt, including its own failure reason.
  }
  if((live||status==='blocked')&&workBlocker){
   record('blocked','任务受阻',{reason:workBlocker.reason,nextAction:workBlocker.nextAction,open:true,key:workBlocker.at||attempt,at:workBlocker.at});
  }else if(['blocked','failed','interrupted','unconfirmed'].includes(status)||['blocked','rejected'].includes(stage)){
   const interrupted=['interrupted','unconfirmed'].includes(status);
   record(interrupted?'interrupted':'blocked',interrupted?'委托未收到完整回执':stage==='rejected'?'拟单被退回':'委托受阻',
    {reason:data.reason||data.summary,nextAction:'回查原委托，决定补件、调整或接续。',key:attempt||at});
  }else if(status==='running'&&stage==='reviewing'){
   record('waiting','已提交代码，待负责人审阅');
   observe('director','active',ref,'正在审阅实验代码',data.draftFinishedAt||at);
  }else if(status==='running')record('active',stage==='drafting'?'正在编写实验代码':'正在办理委托');
  else if(status==='queued'||status==='issued')record('waiting','已派单，等待岗位办理');
  else if(status==='stopping')record('active','正在停止委托');
  else if(status==='returned'&&origin.workType==='scientific_draft'){
   const root=byRef.get(origin.mandateRef||ref),step=byRef.get(ref);
   const job=draftJob(step,project.hostJobs?.find(j=>j.id===data.jobId&&(!j.projectId||j.projectId===project.id)));
   const {report,outcome}=root?deliveryAt(root,step,job):{};
   if(outcome?.state==='accepted')observe(role,'done',ref,'实测结果已验收',outcome.at);
   else if(outcome?.state==='needs_work')observe(role,'blocked',ref,'待补充验证',outcome.at);
   else if(report)observe(role,'done',ref,'已交回实验结果与限制',report.at);
   else record('done',stage==='approved'?'已提交实验代码并获放行':'已交回实验拟案');
  }else if(status==='returned')record('done','已交回岗位意见');
 }
}

function orderProgress(cp,observe){
 const latest=new Map();
 for(const event of cp.database?.events||[])if(event.type?.startsWith('order.'))latest.set(event.entityRef,event);
 const plan=currentPlanRef(cp);
 const main=cp.handoff;
 const recordHold=(h,ref,role)=>observe(role,'blocked',ref,'工单等待接续',h.consultation?.completedAt||h.requestedAt,
  {open:true,reason:h.consultation?.summary||h.reason,nextAction:h.nextAction,key:h.requestedAt||ref});
 let shownMain=false;
 for(const order of cp.database?.orders||[]){
  const {id,planRef,to,status}=order;
  if(planRef&&planRef!==plan)continue;
  if(order.round&&cp.round&&order.round!==cp.round)continue;
  const event=latest.get(id),at=event?.time;
  const hold=cp.preparationHandoffs?.[id]||(main?.orderId===id?main:null);
  const verification=cp.preparationDrafts?.[id]?.verification;
  const error=cp.dispatchErrors?.[id]||(verification?.syntax==='failed'&&verification.reason);
  if(hold&&!hold.consultation?.resolved){
   recordHold(hold,id,to);if(hold===main)shownMain=true;
  }else if(error&&!hold?.consultation?.resolved){
   observe(to,'blocked',id,'工单办理受阻',at,{open:true,reason:error,nextAction:'核对工单中的交付和缺口后接续。',key:event?.eventId||id});
  }else if(event?.type==='order.interrupted'&&['issued','taken'].includes(status)){
   observe(to,'interrupted',id,'工单办理中断',at,{reason:'岗位在交付前中断，本单仍待接续。',nextAction:'从这张工单核对已有交付。',key:event.eventId});
  }else if(['issued','taken'].includes(status))observe(to,'waiting',id,status==='issued'?'工单已派发':'已接单，待交付',at);
  else if(['delivered','accepted'].includes(status))observe(to,'done',id,status==='accepted'?'工单已验收':'已交付工单',at);
 }
 if(main&&!shownMain&&!main.consultation?.resolved)recordHold(main,main.orderId||handoffReference(cp),main.role||'director');
}

function jobsProgress(project,observe){
 const byHost=new Map();
 for(const order of project.environmentOrders||[]){
  if(order.hostJobId)byHost.set(order.hostJobId,order);
  else{
   const {id,status,receipt,updatedAt,progress}=order;
   if(status==='blocked'||status==='interrupted')observe('resources',status,id,'环境准备'+(status==='blocked'?'受阻':'中断'),updatedAt,
    {reason:receipt?.reason||progress?.message,nextAction:receipt?.nextAction||'核对原环境单后接续。',key:order.receiptRef||updatedAt});
   else if(status==='planning'||status==='running')observe('resources','active',id,status==='planning'?'正在拟定环境配置':'正在配置环境',updatedAt);
   else if(status==='ready')observe('resources','done',id,'环境自检通过',updatedAt);
   else if(status==='awaiting_approval')observe('resources','waiting',id,'环境配置待负责人安排',updatedAt);
  }
 }
 for(const job of project.hostJobs||[]){
  if(job.projectId&&job.projectId!==project.id)continue;
  const env=byHost.get(job.id),ref=env?.id||job.id,name=env?'环境配置':'作业',role=job.owner;
  const record=(state,label,details)=>observe(role,state,ref,label,job.updatedAt,details);
  switch(job.status){
   case 'failed':case 'interrupted':
    record(job.status==='failed'?'blocked':'interrupted',name+(job.status==='failed'?'失败':'中断'),{
     reason:job.failureReason||env?.receipt?.reason||job.receipt?.reason,nextAction:'回查本次尝试的回执，再决定如何接续。',key:job.receiptRef||job.attempt});break;
   case 'waiting_dependency':{
    const dependencies=(job.dependencies||[]).filter(d=>d.status!=='succeeded');
    const blocker=dependencies.find(d=>['failed','interrupted','stopped'].includes(d.status));
    if(blocker)record('blocked','前置作业未能完成',{open:true,reason:'所需前置作业 '+blocker.id+' '+({failed:'失败',interrupted:'中断',stopped:'已停止'})[blocker.status]+'。',nextAction:'核对前置作业的回执，修复后本单可继续。',key:[job.attempt,blocker.id,blocker.attempt,blocker.status].join('/')});
    else record('waiting','等待前置作业完成');break;
   }
   case 'running':record('active',job.progress?.message||'正在执行'+name);break;
   case 'stopping':record('active','正在停止'+name);break;
   case 'queued':record('waiting',name+'已排队');break;
   case 'awaiting_approval':record('waiting',name+'待负责人安排');break;
   case 'succeeded':record('done',name+'已完成');break;
   case 'stopped':record('stopped',name+'已停止');break;
  }
 }
}

export function projectWorkProgress(project={},activity={}){
 project??={};
 const cp=project.cp||{},alerts=[],candidates=new Map();
 function observe(role,state,ref,label,at,detail){
  if(!roleIds.includes(role))return;
  const item={role,state,ref:ref||null,label:excerpt(label,110),at:time(at)};
  if(detail){
   const reason=excerpt(detail.reason)||item.label;
   const alert={...item,scope:detail.open?'open':'receipt',at:time(detail.at)||item.at,id:JSON.stringify([role,ref,detail.key??reason]),reason,nextAction:excerpt(detail.nextAction)};
   alerts.push(alert);
  }
  const rank=detail?.open?6:priority[state],old=candidates.get(role);
  if(!old||rank>old.rank||rank===old.rank&&stamp(item.at)>=stamp(old.item.at))candidates.set(role,{rank,item});
 }
 delegationProgress(project,observe);orderProgress(cp,observe);jobsProgress(project,observe);
 const batch=activity.paperBatch||project.paperBatch;
 if(batch?.state==='running')observe('knowledge','active',null,batch.stage||'正在登记论文',batch.updatedAt);
 else if(batch?.stopRequested)observe('knowledge','stopped',null,'论文批次已停止',batch.updatedAt);
 else if(batch?.state==='failed'||batch?.state==='interrupted')observe('knowledge',batch.state==='failed'?'blocked':'interrupted','paper-batch','论文批次待接续',batch.updatedAt,
  {reason:batch.stage,nextAction:'核对未交付的论文，按现有阅读记录接续。',key:batch.updatedAt||null});
 else if(batch?.state==='finished')observe('knowledge','done',null,'论文批次已处理',batch.updatedAt);
 const run=project.lastRun;
 const runRole=run?.action==='maintenance'?'maintenance':'director';
 if(run?.state==='completed')observe(runRole,'done',run.op,runRole==='director'?'本轮办理已结束':'项目核查已结束',run.finishedAt);
 if(run?.state==='stopped')observe(runRole,'stopped',run.op,'本轮办理已停止',run.finishedAt);
 if(run?.state==='interrupted'||run?.state==='failed'){
  const label=run.state==='failed'?'本轮办理失败':'本轮办理中断';
  observe(runRole,run.state==='failed'?'blocked':'interrupted',run.op,label,run.finishedAt,
   {reason:run.message||label,nextAction:'查看本轮已保存的记录，从最后一次交付接续。',key:run.op||run.finishedAt});
 }
 if(cp.researchDirection?.mode==='paused')observe('director','stopped',null,'研究方向已暂停',cp.researchDirection.at);
 if(activity.active&&run?.action!=='maintenance')observe('director','active',run?.op,'正在处理本轮研究',run?.startedAt);
 if(run?.action==='maintenance'&&activity.active)observe('maintenance','active',run.op,'正在核查项目',run.startedAt);
 for(const w of activity.workers||[])observe(w.role,'active',w.orderId,w.label||'正在办理工单',w.startedAt);
 const roles=roleIds.map(role=>candidates.get(role)?.item||{role,state:'idle',label:'暂无在办任务',ref:null,at:null});
 return {roles,alerts:alerts.sort((a,b)=>stamp(b.at)-stamp(a.at))};
}

// A failed probe remains part of the record. Only an unresolved blocker or the
// role's latest failed attempt deserves prominence in the board and conversation.
export function currentWorkAlerts(progress){
 return (progress?.alerts||[]).filter(issue=>issue.scope!=='receipt'||progress.roles?.some(row=>
  row.role===issue.role&&row.ref===issue.ref&&row.state===issue.state));
}
