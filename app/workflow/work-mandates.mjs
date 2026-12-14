// A technical record belongs to a mandate only through a stored relationship.
import {activityExcerpt} from './activity-excerpt.mjs';
import {formalPlanMandates} from './plan-mandate.mjs';

const text=value=>activityExcerpt(value,undefined,700);
const stages={
 preparing:['working','准备实验'],waiting:['waiting','等待执行条件'],executing:['working','正在执行'],
 reviewing:['waiting','待核对结果'],blocked:['blocked','需要接续'],completed:['accepted','已归档'],superseded:['history','历史方案']
};

// An experiment can answer multiple questions without running twice. The receipt
// identifies an observation. A delivery additionally belongs to one authorized draft.
export function reviewableReceipt(item){
 return item?.owner==='experiment'&&(item.status==='succeeded'||
  Boolean(item.draftRef&&['failed','interrupted'].includes(item.status)));
}

export function deliveryAt(root,step,job){
 const ref=job?.receiptRef;
 if(!ref)return {};
 const reports=root.data.deliveryReports||{};
 const original=reports[ref];
 // Older records may have no draft identity. Never borrow the root's
 // unscoped decision when a supplement reuses the same measurement.
 const legacySource=original?.sourceRef||(root.data.jobId===job.id?root.ref:step.ref);
 const key=original&&legacySource!==step.ref?ref+'#'+step.ref:ref;
 const report=reports[key];
 const matches=record=>record&&(!record.sourceRef||record.sourceRef===step.ref)&&
  (!record.receiptRef||record.receiptRef===ref)&&(!record.jobId||record.jobId===job.id)&&
  (!record.attempt||record.attempt===job.attempt);
 // Historical verdicts predate sourceRef. A report from another step disambiguates them.
 const applies=outcome=>outcome?.receiptRef===ref&&matches(outcome)&&
  (outcome.sourceRef||legacySource===step.ref);
 const outcome=applies(root.data.outcome)?root.data.outcome:root.data.outcomeHistory?.findLast(applies);
 return {key,report:matches(report)?report:undefined,outcome};
}

export function draftJob(step,shared){
 if(!shared||step.data.jobId&&step.data.jobId!==shared.id||
   step.data.fingerprint&&shared.fingerprint&&step.data.fingerprint!==shared.fingerprint)return;
 const binding=shared.draftAttempts?.find(row=>row.draftRef===step.ref);
 if(binding?.attempt)return binding.attempt===shared.attempt?shared:{id:shared.id,...binding};
 // Do not project someone else's finished job while this draft awaits review.
 if(step.data.stage!=='approved')return shared.attempt===0?shared:undefined;
 // Only snapshots predating the per-draft index can rely on the sole attempt.
 if(shared.attempt===1&&!shared.draftAttempts&&(!shared.draftRef||shared.draftRef===step.ref))return shared;
 return {id:shared.id,attempt:null,status:null};
}

function executionDependencies(primary,jobsById){
 const ids=new Set(primary.map(job=>job.id));
 // Include shared prerequisites without counting them as independent research.
 for(const id of ids)for(const dep of jobsById.get(id)?.dependencies||[])ids.add(dep.id);
 return ids;
}

function investigationProgress(entry,projectId){
 if(entry.origin.projectId!==projectId)return ['history','原项目记录'];
 if(entry.data.workBlocker)return ['blocked','任务受阻'];
 const states={returned:['delivered','已交回调查结果'],failed:['blocked','调查遇到阻碍'],blocked:['blocked','任务受阻'],
  unconfirmed:['waiting','回执待核'],interrupted:['blocked','待接续调查'],stopped:['stopped','已停止'],stopping:['working','正在停止']};
 return states[entry.data.status]||['working',entry.data.status==='running'?'调查中':'已交责任岗'];
}

function scientificProgress(entry,latest,job,projectId,delivery,outcome){
 const {origin}=entry,step=latest.data;
 if(origin.projectId!==projectId)return ['history','原项目记录'];
 if(outcome?.state==='accepted')return ['accepted','已验收'];
 if(outcome?.state==='needs_work'&&job?.id===outcome.jobId&&job?.attempt===outcome.attempt)return ['blocked','待补充验证'];
 if(step.workBlocker||step.status==='blocked'||['rejected','blocked'].includes(step.stage))return ['blocked','任务受阻'];
 if(['stopped','interrupted','failed','unconfirmed'].includes(step.status))
  return [step.status==='stopped'?'stopped':'blocked',step.status==='stopped'?'已停止':'需要接续'];
 if(job){
  switch(job.status){
   case null:if(step.stage==='approved')return ['waiting','待核对原单回执'];break;
   case 'running':return ['working','实验运行中'];
   case 'succeeded':return origin.mandate?['waiting',delivery?'待负责人验收':'待实验主管回报']:['history','已留存运行回执'];
   case 'failed':case 'interrupted':return ['blocked','运行需要接续'];
   case 'stopped':return ['stopped','实验已停止'];
   case 'waiting_dependency':return ['waiting','等待执行条件'];
   case 'queued':return ['waiting','已进入运行队列'];
   case 'awaiting_approval':return ['waiting','待审阅执行范围'];
  }
 }
 if(step.stage==='approved')return ['waiting','已放行，等待运行回执'];
 if(step.stage==='reviewing')return ['waiting','正在审阅实验方案'];
 return ['working',step.status==='queued'?'已交实验主管':'正在准备实验'];
}

export function workMandates(project){
 if(!project?.cp)return [];
 const cp=project.cp,jobs=(project.hostJobs||[]).filter(j=>!j.projectId||j.projectId===project.id);
 const environments=project.environmentOrders||[];
 const jobsById=new Map(jobs.map(j=>[j.id,j]));
 const result=formalPlanMandates(cp).map(row=>{
  const [state,label]=stages[row.state];
  return {ref:row.ref,kind:'plan',owner:row.owner,goal:text(row.objective),plan:text(row.plan),
   deliverable:(row.requirements||[]).map(r=>text(r.question)).filter(Boolean).join('；'),
   state,label,orderIds:row.orderRefs,archiveIds:row.archiveRef?[row.archiveRef]:[],reportRefs:[],jobIds:[],environmentIds:[]};
 });
 const ledger=Object.values(cp.archivedEvidence||{}).filter(e=>e?.kind==='delegation'&&e.origin&&e.data);
 const children=new Map(),key=(projectId,parent)=>JSON.stringify([projectId,parent]);
 for(const e of ledger){
  const parent=e.origin.mandateRef||e.origin.parentId;
  if(!parent||!e.origin.projectId)continue;
  const k=key(e.origin.projectId,parent);
  if(!children.has(k))children.set(k,[]);
  children.get(k).push(e);
 }
 for(const entry of ledger){
  const {ref,origin,data}=entry;
  if(origin.from!=='director'||!origin.projectId||origin.mandateRef||origin.parentId||!['experiment','resources'].includes(origin.role))continue;
  const steps=new Set([entry]);
  for(const step of steps)for(const parent of [step.ref,step.origin.orderId].filter(Boolean)){
   for(const child of children.get(key(origin.projectId,parent))||[])steps.add(child);
  }
  const members=[...steps],reportRefs=members.map(e=>e.ref);
  const own=origin.projectId===project.id;
  const referenced=new Set(members.map(e=>e.data.jobId).filter(Boolean));
  const boundJobs=own?jobs.filter(j=>referenced.has(j.id)||reportRefs.includes(j.draftRef)||j.draftAttempts?.some(d=>reportRefs.includes(d.draftRef))):[];
  const draftSteps=members.filter(e=>e.origin.workType==='scientific_draft'),latest=draftSteps.at(-1)||entry;
  const attempts=draftSteps.map(step=>{
   const shared=boundJobs.find(j=>j.id===step.data.jobId||j.draftRef===step.ref||j.draftAttempts?.some(d=>d.draftRef===step.ref));
   return {step,job:draftJob(step,shared)};
  });
  const job=attempts.at(-1)?.job;
  const {report:delivery,outcome}=deliveryAt(entry,latest,job);
  const runIds=executionDependencies(boundJobs,jobsById);
  const envIds=own?environments.filter(e=>e.mandateRefs?.includes(ref)||runIds.has(e.hostJobId)).map(e=>e.id):[];
  const jobIds=jobs.filter(j=>runIds.has(j.id)&&j.capability!=='python.environment').map(j=>j.id);
  const jobAttempts=[];
  for(const {step,job} of attempts){
   if(job?.attempt==null)continue;
   jobAttempts.push({id:job.id,attempt:job.attempt,status:job.status,receiptRef:job.receiptRef,
    draftRef:step.ref,turn:step.origin.task?.turn,operation:step.origin.task?.operation});
  }
  // Dependencies have their own live status. A primary job is visible only
  // through the attempts commissioned by this mandate.
  for(const id of jobIds){
   if(attempts.length&&boundJobs.some(j=>j.id===id))continue;
   const dep=jobsById.get(id);
   jobAttempts.push({id,attempt:dep.attempt,status:dep.status,receiptRef:dep.receiptRef});
  }
  const scientific=origin.workType==='scientific_draft';
  const [state,label]=scientific?scientificProgress(entry,latest,job,project.id,delivery,outcome):investigationProgress(entry,project.id);
  result.push({ref,kind:scientific?'scientific':'investigation',owner:origin.role,goal:text(origin.mandate?.goal||data.title),
   jobAttempts,...(scientific?{latestRef:latest.ref}:{}),finding:text(outcome?.finding||delivery?.finding||(!scientific&&data.summary)),gap:text(delivery?.gap),nextAction:text(delivery?.nextAction),
   ...(delivery?{deliveryRef:job.receiptRef}:{}),plan:text(origin.mandate?.plan),deliverable:text(origin.mandate?.deliverable),state,label,
   orderIds:[],archiveIds:[],reportRefs,jobIds,environmentIds:envIds});
 }
 return result;
}
