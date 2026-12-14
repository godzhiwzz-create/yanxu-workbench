// The researcher can lend the local host a model connection for the exact attempts
// authorized in one conversation. Grants, credentials and timers never enter storage.
import {reviewableReceipt} from '../workflow/work-mandates.mjs';
import {allowsResultDelivery,needsResultReading} from '../workflow/plan-dispatch.mjs';
import {WorkbenchError} from './workbench-errors.mjs';
import {interpretJobReceipt} from './job-interpretation.mjs';

export function createBackgroundReadings({getProject,hostJobs,delegations,interpret=interpretJobReceipt,lifetimeMs=30*60000}){
 const grants=new Map(),readers=new Set();
 let closed=false;
 const key=(id,operation)=>JSON.stringify([id,operation]);
 function withdraw(grant){
  if(grants.get(grant.key)!==grant)return;
  grants.delete(grant.key);clearTimeout(grant.timer);grant.controller.abort();
 }
 function findTurn(project,operation){
  return project?.cp.discussionLog?.find(row=>row.operation===operation&&row.actor!=='system');
 }
 function available(project,operation,turn){
  return !!project&&!!turn&&project.cp.researchDirection?.mode!=='paused'&&
   !(project.lastRun?.op===operation&&project.lastRun.state==='stopped')&&allowsResultDelivery(turn);
 }
 function originalTurn(project,operation){
  const turn=findTurn(project,operation);
  return turn?.finishedAt&&available(project,operation,turn)?turn:null;
 }
 async function review(ticket,model,grantSignal){
  const {projectId,operation}=ticket,project=getProject(projectId),turn=findTurn(project,operation);
  if(!turn)throw new WorkbenchError('not_found','本项目找不到发起本次实验的研究对话。');
  if(!model?.token||typeof model.token!=='string'||!model.model)throw new WorkbenchError('invalid_request','需要本次对话的模型连接。');
  if(closed||!available(project,operation,turn))throw new WorkbenchError('forbidden','项目已暂停或原任务已停止，保留这次作业的实际回执。');
  const controller=new AbortController(),signal=grantSignal?AbortSignal.any([controller.signal,grantSignal]):controller.signal;
  const active={projectId,operation,controller};readers.add(active);
  function allowed(){
   if(closed||signal.aborted)return false;
   const current=getProject(projectId);
   return available(current,operation,findTurn(current,operation));
  }
  try{
   return await hostJobs.reviewConversationReceipt(ticket,async receipt=>{
    if(!allowed())return '';
    return interpret({project,turn,receipt,model,signal});
   },allowed);
  }finally{readers.delete(active);}
 }
 function capture(grant,decision){
  if(!['run','retry','resume'].includes(decision.action)||decision.actor!=='director'||decision.operation!==grant.operation||
    hostJobs.get(grant.id,decision.id).owner!=='experiment')return;
  grant.attempts.set(JSON.stringify([decision.id,decision.attempt]),{projectId:grant.id,id:decision.id,attempt:decision.attempt,operation:grant.operation});
 }
 function captureDraft(grant){
  if(!grant.draftRef)return;
  const entry=delegations?.get(grant.id,grant.draftRef),data=entry?.data;
  if(!data||entry.origin?.task?.operation!==grant.operation||entry.origin?.workType!=='scientific_draft'){
   grant.draftRef=null;return;
  }
  if(data.stage==='approved'&&data.jobId){
   const approval=hostJobs.draftApproval?.(grant.id,grant.draftRef);
   if(approval)capture(grant,{...approval,action:'run'});
   else for(const decision of hostJobs.decisionsForOperation(grant.id,grant.operation))
    if(decision.id===data.jobId&&decision.action==='run')capture(grant,decision);
   grant.draftRef=null;return;
  }
  if(!['queued','running'].includes(data.status)||['rejected','blocked'].includes(data.stage))grant.draftRef=null;
 }
 async function scan(grant){
  if(grant.busy){grant.again=true;return;}
  grant.busy=true;
  try{
   do{
    grant.again=false;
    captureDraft(grant);
    for(const [ref,ticket] of grant.attempts){
     const signal=grant.controller.signal;
     if(signal.aborted)return;
     const project=getProject(grant.id),turn=originalTurn(project,grant.operation);
     if(!turn){withdraw(grant);return;}
     const item=hostJobs.conversationReceipts(grant.id,ticket.id,ticket.attempt).find(item=>item.operation===grant.operation);
     if(!item)continue;
     grant.attempts.delete(ref);
     if(item.operation!==grant.operation||!reviewableReceipt(item)||item.reviewState||
       !needsResultReading(turn,item,project.cp.archivedEvidence))continue;
     await review(ticket,grant.model,signal);
    }
   }while(grant.again&&!grant.controller.signal.aborted);
   if(!grant.draftRef&&!grant.attempts.size)withdraw(grant);
  }finally{grant.busy=false;}
 }
 function wake(grant){
  // A delivery failure has no authority to rerun the underlying experiment.
  void scan(grant).catch(()=>withdraw(grant));
 }
 const unsubscribe=hostJobs?.onAttemptFinished?.(({projectId,id,attempt})=>{
  for(const grant of grants.values())if(grant.id===projectId&&grant.attempts.has(JSON.stringify([id,attempt])))wake(grant);
 });
 const unsubscribeDrafts=delegations?.onChange?.(projectId=>{
  for(const grant of grants.values())if(grant.id===projectId&&grant.draftRef)wake(grant);
 });
 return {
  review,
  authorize({id,operation,model}){
   const turn=originalTurn(getProject(id),operation);
   if(closed||!hostJobs||!model?.token||!turn)return;
   const grantKey=key(id,operation);
   if(grants.has(grantKey))return;
   const {token,base,provider,protocol,model:name}=model;
   const grant={key:grantKey,id,operation,attempts:new Map(),draftRef:turn.delivery==='background_dispatch'?turn.dispatchRef:null,
    model:{token,base,provider,protocol,model:name},controller:new AbortController()};
   if(grant.draftRef)captureDraft(grant);
   else for(const decision of hostJobs.decisionsForOperation(id,operation))capture(grant,decision);
   if(!grant.draftRef&&!grant.attempts.size)return;
   grant.timer=setTimeout(()=>withdraw(grant),lifetimeMs);grant.timer.unref?.();grants.set(grantKey,grant);wake(grant);
  },
  revoke(id,operation){
   for(const active of readers)if(active.projectId===id&&(!operation||operation===active.operation))active.controller.abort();
   for(const grant of grants.values())if(grant.id===id&&(!operation||operation===grant.operation))withdraw(grant);
  },
  close(){closed=true;unsubscribe?.();unsubscribeDrafts?.();for(const active of readers)active.controller.abort();for(const grant of grants.values())withdraw(grant);}
 };
}
