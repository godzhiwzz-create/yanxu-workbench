import {createHash} from 'node:crypto';
import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
import {deliveryAt} from '../workflow/work-mandates.mjs';
import {reportedBlocker} from './delegation-tools.mjs';
import {activeTaskOrigin} from './execution-task.mjs';
import {WorkbenchError} from './workbench-errors.mjs';

const liveStates=new Set(['queued','running','stopping']);
const now=()=>new Date().toISOString();
const isBackground=entry=>entry?.kind==='delegation'&&entry.origin?.execution==='background';
const interruptedSummary='工作台上次办理时中断。已交付的证据可回查，尚未确认的工作需核对原单。';
const interruptedReview=entry=>['failed','blocked','interrupted'].includes(entry?.data?.status)&&
 ['reviewing','blocked'].includes(entry.data.stage);

export function validateDraftSource(project,order){
 const {question,turn,operation}=order.task;
 const run=project.lastRun,history=project.cp.discussionLog||[];
 const sameGoal=goal=>Boolean(order.goalSource&&goal&&order.goalSource.id===goal.id&&order.goalSource.generation===goal.generation);
 const source=history.find(row=>row.id===turn&&row.operation===operation&&(!row.actor||row.actor==='researcher'||row.actor==='system'&&sameGoal(row.goalSource)))||
  (run?.action==='talk'&&run.op===operation&&run.pendingTurn?.id===turn?run.pendingTurn:null);
 if(typeof question!=='string'||!question.trim()||source?.question!==question)
  throw Error('无法核对派发此单的原始研究发言。');
}

// Once the host records a completed review, shutting down the native session cannot undo it.
function markInterrupted(entry){
 const decided=entry.origin.workType==='scientific_draft'&&['approved','rejected'].includes(entry.data.stage);
 Object.assign(entry.data,{status:decided?'returned':'interrupted',finishedAt:now()});
 if(!decided)entry.data.summary=interruptedSummary;
}

function recordSession(entry,sessionId,scope){
 if(!sessionId)return;
 entry.origin.sessionId=sessionId;
 if(scope)entry.origin.sessionScope=scope;
 else delete entry.origin.sessionScope;
}

export function interruptImportedBackground(cp,projectId){
 for(const entry of Object.values(cp?.archivedEvidence||{})){
  if(isBackground(entry)&&entry.origin.projectId!==projectId&&liveStates.has(entry.data?.status))
   markInterrupted(entry);
 }
}

// One ledger in the project database owns the lifecycle; foreground checkpoints only contain projections of it.
export function openDelegationLedger(db){
 const listeners=new Set();
 const byRef=db.prepare('SELECT body FROM background_delegations WHERE project_id=? AND ref=?');
 const byId=db.prepare('SELECT body,evidence FROM background_delegations WHERE project_id=? AND ref=?');
 const byProject=db.prepare('SELECT ref,body,evidence FROM background_delegations WHERE project_id=? ORDER BY rowid');
 const ownedRefs=db.prepare('SELECT ref FROM background_delegations WHERE project_id=?');
 const ownedEvidence=db.prepare('SELECT DISTINCT fragment.key AS ref FROM background_delegations entry, json_each(entry.evidence) fragment WHERE entry.project_id=?');
 const insert=db.prepare('INSERT OR IGNORE INTO background_delegations(project_id,ref,body,evidence) VALUES(?,?,?,\'{}\')');
 const lastAttempt=db.prepare("SELECT coalesce(max(json_extract(body,'$.origin.attempt')),0) AS attempt FROM background_delegations WHERE project_id=? AND json_extract(body,'$.origin.series')=?");
 const source=db.prepare("SELECT json_extract(body,'$.lastRun.op') AS operation,json_extract(body,'$.lastRun.state') AS state,json_extract(body,'$.lastRun.pendingTurn.id') AS turn,json_extract(body,'$.cp.researchDirection.revision') AS revision,json_extract(body,'$.cp.researchDirection.mode') AS mode FROM projects WHERE id=?");
 const lastInMandate=db.prepare("SELECT body FROM background_delegations WHERE project_id=? AND (ref=? OR json_extract(body,'$.origin.mandateRef')=?) ORDER BY rowid DESC LIMIT 1");
 function mandate(projectId,ref){
  const entry=get(projectId,ref);
  if(!entry||entry.origin.workType!=='scientific_draft')throw new WorkbenchError('not_found','本项目找不到对应的科研委托。');
  const rootRef=entry.origin.mandateRef||ref,root=get(projectId,rootRef);
  if(!root||root.origin.mandateRef||root.origin.workType!=='scientific_draft')throw new WorkbenchError('not_found','原科研委托不可回查。');
  const latest=JSON.parse(lastInMandate.get(projectId,rootRef,rootRef).body);
  return {root,latest};
 }
 const replace=db.prepare('UPDATE background_delegations SET body=?,evidence=? WHERE project_id=? AND ref=?');
 const bump=db.prepare("UPDATE projects SET serial=serial+1,body=json_set(body,'$.serial',serial+1,'$.interactiveSerial',coalesce(json_extract(body,'$.interactiveSerial'),serial)) WHERE id=?");
 function write(projectId,mutate){
  db.exec('BEGIN IMMEDIATE');
  let changed;
  try{
   changed=mutate();
   if(changed&&!bump.run(projectId).changes)throw new WorkbenchError('not_found','委托所归属的项目不存在。');
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  if(changed)for(const listener of listeners)queueMicrotask(()=>{if(listeners.has(listener))listener(projectId);});
 }
 function get(projectId,ref){
  const row=byRef.get(projectId,ref);
  return row&&JSON.parse(row.body);
 }
 function issue(projectId,entries,expected){
  write(projectId,()=>{
   const owner=expected&&source.get(projectId);
   let changes=0;
   for(const entry of entries){
    if(byId.get(projectId,entry.ref))continue;
    if(expected&&(!owner||owner.state!=='running'||owner.operation!==expected.operation||owner.turn!==expected.turn||owner.revision!==expected.revision||owner.mode==='paused'))
     throw new WorkbenchError('stale_project','原提问或研究方向已变化，请核对后再受理新委托。');
    if(entry.origin.series)entry.origin.attempt=lastAttempt.get(projectId,entry.origin.series).attempt+1;
    changes+=insert.run(projectId,entry.ref,JSON.stringify(entry)).changes;
   }
   return changes;
  });
  return entries.map(e=>get(projectId,e.ref));
 }
 function change(projectId,ref,from,update,evidence={}){
  let receipt;
  write(projectId,()=>{
   const row=byId.get(projectId,ref);
   if(!row)throw new WorkbenchError('not_found','本项目找不到该后台岗位委托。');
   receipt=JSON.parse(row.body);
   if(!from.includes(receipt.data.status))return false;
   update(receipt);
   replace.run(JSON.stringify(receipt),JSON.stringify({...JSON.parse(row.evidence),...evidence}),projectId,ref);
   return true;
  });
  return receipt;
 }
 function project(project){
  if(!project)return project;
  const rows=byProject.all(project.id);
  if(!rows.length)return project;
  const archive=project.cp.archivedEvidence??={};
  for(const row of rows)Object.assign(archive,JSON.parse(row.evidence));
  // A worker may quote another ticket. Its copied fragment can never replace that ticket's live state.
  for(const row of rows)archive[row.ref]=JSON.parse(row.body);
  return project;
 }
 function checkpointBody(project){
  const archive=project.cp?.archivedEvidence;
  if(!archive)return project;
  // Other-project entries from restored backups are historical and have no live controller here.
  const persisted=ownedRefs.all(project.id);
  const unregistered=Object.values(archive).filter(e=>isBackground(e)&&e.origin.projectId===project.id);
  if(!persisted.length&&!unregistered.length)return project;
  const filtered={...archive};
  for(const entry of [...persisted,...ownedEvidence.all(project.id),...unregistered])delete filtered[entry.ref];
  return {...project,cp:{...project.cp,archivedEvidence:filtered}};
 }
 const unfinished=db.prepare("SELECT project_id,ref FROM background_delegations WHERE json_extract(body,'$.data.status') IN ('queued','running','stopping')").all();
 for(const row of unfinished)change(row.project_id,row.ref,[...liveStates],markInterrupted);
 // A fresh director decision can supersede an interrupted review, never a
 // newer supplement or a refusal. Use the ledger, not an imported snapshot.
 function reviewDraft(project,job,ref){
  const {root,latest}=mandate(project.id,ref),{origin,data}=latest;
  if(latest.ref!==ref||root.data.outcome?.state==='accepted'||!interruptedReview(latest)||
    origin.projectId!==project.id||origin.role!=='experiment'||origin.from!=='director'||
    job.id!==data.jobId||job.fingerprint!==data.fingerprint)
   throw Error('请核对原委托最新一次待重新审定的冻结稿及其作业指纹。');
  validateDraftSource(project,origin);
  const direction=project.cp.researchDirection,goal=project.lastRun?.goalSource;
  if((origin.directionRevision??null)!==(direction?.revision??null)&&
    !(origin.directionRevision==null&&direction?.operation===origin.task.operation))
   throw Error('该稿所属的研究方向已变化，请按当前方向重新拟单。');
  const original=origin.goalSource||root.origin.goalSource;
  if(goal&&(original?original.id!==goal.id||original.generation>goal.generation||
    original.directionOperation&&original.directionOperation!==goal.directionOperation:
    !project.cp.discussionLog?.some(t=>t.id===goal.turn&&t.dispatchRef===root.ref&&t.followUp==='pursue_goal')))
   throw Error('该冻结稿不属于本次推进的目标，请核对原委托。');
  return {draftRef:ref,draftOperation:origin.task.operation,draftTurn:origin.task.turn};
 }
 function applyApproval(id,ref,approved){
  if(!approved||approved.draftRef!==ref)return;
  const prior=get(id,ref);
  if(!prior||prior.origin.projectId!==id||prior.origin.workType!=='scientific_draft'||
     prior.data.jobId&&prior.data.jobId!==approved.id||
     prior.data.fingerprint&&approved.fingerprint&&prior.data.fingerprint!==approved.fingerprint)return;
  if(!interruptedReview(prior)&&prior.data.status!=='stopped')return prior;
  return change(id,ref,[prior.data.status],entry=>{
   recordSession(entry,approved.draftSessionId,approved.sessionScope);
   Object.assign(entry.data,{status:'returned',stage:'approved',jobId:approved.id,reviewedAt:approved.at,
    reviewSessionId:approved.reviewSessionId,reason:approved.reason,
    summary:approved.recovered||!approved.draftOperation?'已从本机作业的放行记录恢复。':'科研负责人已重新核对并放行原冻结稿。'});
   delete entry.data.workBlocker;
  });
 }
 function reconcileApprovals(lookup,recoverDelivery){
  // Old hosts persisted reused approvals in the project ledger only. Recovery
  // may restore a delivery binding, never enqueue or authorize an execution.
  if(recoverDelivery){
   const approved=db.prepare(`SELECT project_id,body FROM background_delegations
    WHERE json_extract(body,'$.origin.workType')='scientific_draft' AND json_extract(body,'$.data.stage')='approved'`);
   for(const {project_id:id,body} of approved.iterate())recoverDelivery(id,JSON.parse(body));
  }
  const rows=db.prepare("SELECT project_id,ref FROM background_delegations WHERE json_extract(body,'$.origin.workType')='scientific_draft' AND json_extract(body,'$.data.status') IN ('interrupted','failed','blocked','stopped') AND json_extract(body,'$.data.stage') IN ('reviewing','blocked')").all();
  for(const {project_id:id,ref} of rows){
   let approved=lookup(id,ref);
   if(!approved&&recoverDelivery){
    const entry=get(id,ref);
    const root=entry.origin.mandateRef?get(id,entry.origin.mandateRef):entry;
    if(interruptedReview(entry)&&entry.origin.goalSource&&root?.origin.workType==='scientific_draft'&&
       !root.origin.mandateRef&&root.data.outcome?.state!=='accepted'&&mandate(id,ref).latest.ref===ref){
     recoverDelivery(id,entry);
     approved=lookup(id,ref);
    }
   }
   applyApproval(id,ref,approved);
  }
 }
 return {issue,get,change,mandate,project,checkpointBody,reviewDraft,applyApproval,reconcileApprovals,onChange(listener){listeners.add(listener);return ()=>listeners.delete(listener);}};
}

function view({ref,origin,data}){
 return {ref,role:origin.role,status:data.status,summary:data.summary,evidenceRefs:data.evidenceRefs,
  directionRevision:origin.directionRevision,attempt:origin.attempt,...(origin.mandate||origin.mandateRef?{mandateRef:origin.mandateRef||ref}:{}),...(data.outcome?{outcome:data.outcome}:{}),...(origin.workType?{workType:origin.workType,stage:data.stage,...(data.jobId?{jobId:data.jobId}:{})}:{})};
}

// Acceptance binds a scientific judgment to the immutable measurement returned by this mandate.
export function reviewMandateOutcome({project,ledger,hostJobs,op,token},{mandateRef,state,finding,receiptRef,sourceRef}){
 const id=project.id;
 const {root,latest}=ledger.mandate(id,mandateRef);
 const job=hostJobs.receiptForDraft(id,latest.ref,latest.data.stage==='approved'?latest.data.jobId:null);
 if((sourceRef&&latest.ref!==sourceRef)||!job||job.receiptRef!==receiptRef||!['succeeded','failed','interrupted','stopped'].includes(job.status))
  throw Error('需要最近一次科学作业的终态回执；环境自检、历史尝试或同项目其他作业不能用于这张委托的验收。');
 if(state==='accepted'&&(job.status!=='succeeded'||latest.data.stage!=='approved'))
  throw Error('最近一次科研作业尚无已放行的成功实测，请记录缺口并沿原委托接续。');
 const {report:delivery,outcome:current}=deliveryAt(root,latest,job);
 if(state==='accepted'&&root.origin.mandate&&project.lastRun?.goalSource){
  if(delivery?.jobId!==job.id||delivery.attempt!==job.attempt)
   throw Error('本次实测已结束，自动验收前请让实验主管在原委托交回对应尝试的结果与限制。已有回执可先用于阶段汇报或记下缺口。');
 }
 finding=activityExcerpt(finding,token,1000);
 const previous=root.data.outcome;
 if(previous?.state==='accepted' && !(current?.state===state&&current.finding===finding))
  throw Error('原科研委托已经验收。新的问题可另行委托。');
 if(current?.state===state&&current.finding===finding)return current;
 const outcome={state,finding,receiptRef,sourceRef:latest.ref,jobId:job.id,attempt:job.attempt,at:new Date().toISOString(),operation:op};
 const updated=ledger.change(id,root.ref,[root.data.status],entry=>{
  (entry.data.outcomeHistory??=[]).push(outcome);
  entry.data.outcome=outcome;
 });
 project.cp.archivedEvidence[root.ref]=updated;
 return outcome;
}

export function createBackgroundDelegations({store,execute}){
 const ledger=store.delegations;
 const pending=new Map(),lanes=new Map(),running=new Set();
 let closing=false;
 function finish(ticket,status,summary,extra={},evidence={}){
  return ledger.change(ticket.projectId,ticket.ref,[...liveStates],entry=>{
   const {sessionId,sessionScope,...fields}=extra;
   recordSession(entry,sessionId,sessionScope);
   entry.data={...entry.data,...fields,status:status==='returned'&&entry.data.workBlocker?'blocked':status,summary,finishedAt:now()};
  },evidence);
 }
 async function work(ticket){
  const {projectId,ref,controller}=ticket,signal=controller.signal;
  let publication;
  try{
   const start=ledger.change(projectId,ref,['queued'],entry=>{
    Object.assign(entry.data,{status:'running',startedAt:now(),summary:entry.origin.workType==='scientific_draft'?'实验主管正在接手拟单。':'岗位已接手，正在按原委托调查。'});
   });
   if(start.data.status!=='running')return;
   function progress({stage,summary,jobId,fingerprint,reason,reviewSessionId,draftSessionId,sessionScope}){
    signal.throwIfAborted();
    const receipt=ledger.change(projectId,ref,['running'],entry=>{
     const data=entry.data;
     const next={queued:['drafting','reviewing','blocked'],drafting:['reviewing','blocked'],reviewing:['approved','rejected','blocked']};
     if(stage!==data.stage&&!next[data.stage]?.includes(stage))throw Error('拟单阶段与原回执不符。');
     if((data.jobId&&jobId&&data.jobId!==jobId)||(data.fingerprint&&fingerprint&&data.fingerprint!==fingerprint))
      throw Error('审阅的作业与原冻结清单不符。');
     if(stage==='drafting')data.draftStartedAt??=now();
     if(stage==='reviewing'){data.draftFinishedAt??=now();delete data.workBlocker;}
     if(['approved','rejected'].includes(stage))data.reviewedAt??=now();
     Object.assign(data,{stage,summary:activityExcerpt(summary,ticket.model?.token,1000)||data.summary});
     if(jobId)data.jobId=jobId;
     if(fingerprint)data.fingerprint=fingerprint;
     if(reviewSessionId)data.reviewSessionId=reviewSessionId;
     recordSession(entry,draftSessionId,sessionScope);
     if(reason)data.reason=activityExcerpt(reason,ticket.model?.token,700);
    });
    if(receipt.data.status!=='running')throw Error('这张拟单已经结束或撤回。');
    return receipt;
   }
   function reportStatus(args){
    signal.throwIfAborted();
    const current=ledger.get(projectId,ref);
    if(current?.data.status!=='running')throw Error('这张原单已结束。');
    const old=current.data.workBlocker,blocker=reportedBlocker(old,args,ticket.model?.token);
    if(blocker!==(old||null))ledger.change(projectId,ref,['running'],entry=>{
     if(blocker)entry.data.workBlocker=blocker;else delete entry.data.workBlocker;
    });
    return {ref,state:args.state};
   }
   const output=await execute({project:structuredClone(ticket.project),assignment:ticket.assignment,ref,model:ticket.model,signal,
    attempt:start.origin.attempt,progress,reportStatus});
   signal.throwIfAborted();
   if(typeof output?.summary!=='string'||!output.summary.trim())throw Error('岗位没有交回可用的简报。');
   const refs=[...new Set(output.evidenceRefs||[])];
   const evidence={};
   for(const key of refs){
    const item=output.evidence?.[key];
    if(typeof key!=='string'||item&&item.ref!==key)throw Error('岗位交回的证据身份不一致。');
    if(item)evidence[key]=item;
   }
   publication=()=>finish(ticket,'returned',output.summary,{evidenceRefs:refs,...(output.sessionId?{sessionId:output.sessionId,sessionScope:output.sessionScope}:{}),
    ...(output.unverifiedRefs?.length?{unverifiedRefs:output.unverifiedRefs}:{})},evidence);
   publication();
  }catch(error){
   if(closing)return;
   if(signal.aborted)finish(ticket,'stopped','岗位已停止办理本次委托。');
   else if(publication){
    // Retrying an atomic publication is safe, even if acknowledgement of its first commit was lost.
    try{publication();}catch{finish(ticket,'unconfirmed','岗位已交回，回执与证据未能确认写入。请核对原单。');}
   }
   else finish(ticket,'failed',activityExcerpt(error?.message||error,ticket.model?.token,600)||'岗位未能完成本次委托。');
  }
 }
 function dispatch(key){
  if(closing||lanes.has(key))return;
  const ticket=[...pending.values()].find(t=>t.lane===key&&!t.started);
  if(!ticket)return;
  ticket.started=true;lanes.set(key,ticket);
  const workPromise=work(ticket).catch(()=>{
   // A persistent storage failure cannot establish completion. Leave the last durable state for recovery.
  }).finally(()=>{
   pending.delete(ticket.ref);lanes.delete(key);running.delete(workPromise);dispatch(key);
  });
  running.add(workPromise);
 }
 function submit({project,assignments,model}){
  if(closing)throw new WorkbenchError('unavailable','工作台正在退出。');
  const task=activeTaskOrigin(project),direction=project.cp.researchDirection,goalSource=project.lastRun?.goalSource;
  if(!task||!assignments?.length)throw new WorkbenchError('invalid_request','后台委托需要本轮研究发言和岗位目标。');
  if(direction?.mode==='paused')throw new WorkbenchError('forbidden','请在恢复项目后安排后台调查。');
  const entries=assignments.map(({role,goal,evidenceRefs=[],attemptKey,kind,request})=>{
   if(!['experiment','resources'].includes(role)||typeof goal!=='string'||!goal.trim())throw new WorkbenchError('invalid_request','需要目标和可接单的科研岗位。');
   const parent=request?.mandateRef?ledger.mandate(project.id,request.mandateRef).root:null;
   const source=parent?['mandate',parent.ref]:goalSource?['goal',goalSource.id,goalSource.generation]:[task.operation,task.turn];
   const identity=['background',project.id,...source,direction?.revision??null,role,goal,[...new Set(evidenceRefs)].sort()];
   if(kind){
    if(kind!=='scientific_draft'||role!=='experiment'||!request)throw new WorkbenchError('invalid_request','未知的岗位委托类型。');
    // Include the whole request in the identity, but never persist the private input with the ticket.
    const spec=JSON.stringify(parent?{...request,mandateRef:parent.ref}:request,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
     Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    identity.push(kind,spec);
   }
   const series=createHash('sha256').update(JSON.stringify(identity)).digest('hex');
   const id=createHash('sha256').update(JSON.stringify([series,attemptKey??null])).digest('hex');
   if(kind==='scientific_draft'&&attemptKey&&!ledger.get(project.id,'X:delegation/'+id)){
    const previous=parent&&ledger.mandate(project.id,parent.ref).latest;
    if(!previous||previous.origin.series!==series||!['failed','interrupted','blocked'].includes(previous.data.status))
     throw new WorkbenchError('invalid_request','重新办理须引用原委托，并核对同一补测的上次拟单确已失败或中断。');
   }
   if(parent&&!ledger.get(project.id,'X:delegation/'+id)){
    if(parent.data.outcome?.state==='accepted')throw new WorkbenchError('invalid_request','原科研目标已验收；独立的新问题可另行委托。');
    if(parent.origin.directionRevision!=null&&parent.origin.directionRevision!==direction?.revision)throw new WorkbenchError('stale_project','原工单绑定其他方向版本，请按现有方案重新判断。');
   }
   const origin={projectId:project.id,from:'director',role,orderId:id,series,...(goalSource?{goalSource}:{}),task:{projectId:project.id,...task,question:project.lastRun.pendingTurn.question},execution:'background',
    ...(kind?{workType:kind,...(parent?{mandateRef:parent.ref}:{mandate:{owner:role,goal:activityExcerpt(goal,model?.token,4000),
     plan:activityExcerpt(request.plan,model?.token,1200),deliverable:activityExcerpt(request.deliverable,model?.token,1200)}})}:{}),directionRevision:direction?.revision??null,...(direction?.direction?{direction:direction.direction}:{}),attempt:1,requestedRefs:evidenceRefs,at:now(),...(attemptKey?{attemptKey}:{})};
   return {ref:'X:delegation/'+id,kind:'delegation',origin,data:{title:goal,status:'queued',...(kind?{stage:'queued',summary:'后台拟单已受理，等待实验主管接手。'}:{summary:'已受理，等待岗位接手。'}),evidenceRefs:[]}};
  });
  const saved=ledger.issue(project.id,entries,{...task,revision:direction?.revision??null});
  const newTickets=[];
  saved.forEach((entry,i)=>{
   (project.cp.archivedEvidence??={})[entry.ref]=entry;
   if(entry.data.status==='queued'&&!pending.has(entry.ref))newTickets.push([entry,assignments[i]]);
  });
  if(newTickets.length){
   const snapshot=structuredClone(project);
   for(const [entry,assignment] of newTickets){
    if(pending.has(entry.ref))continue;
    const lane=JSON.stringify([project.id,entry.origin.role]);
    pending.set(entry.ref,{projectId:project.id,ref:entry.ref,operation:task.operation,lane,project:snapshot,
     assignment:structuredClone(assignment),model,controller:new AbortController()});
    queueMicrotask(()=>dispatch(lane));
   }
  }
  return saved.map(view);
 }
 function stopTask(projectId,ref){
  const receipt=ledger.get(projectId,ref);
  if(!receipt)throw new WorkbenchError('not_found','本项目找不到该后台岗位委托。');
  const ticket=pending.get(ref);
  if(!liveStates.has(receipt.data.status)||['approved','rejected','blocked'].includes(receipt.data.stage))return view(receipt);
  if(!ticket)return view(ledger.change(projectId,ref,[...liveStates],markInterrupted));
  if(ticket.started){
   const stopping=ledger.change(projectId,ref,['running'],entry=>{
    Object.assign(entry.data,{status:'stopping',summary:'已请求岗位停止，等待实际办理退出。',stopRequestedAt:now()});
   });
   ticket.controller.abort();
   return view(stopping);
  }
  const stopped=finish(ticket,'stopped','排队中的委托已取消，岗位尚未开始。');
  pending.delete(ref);return view(stopped);
 }
 function stop(projectId,operation){
  for(const t of pending.values())if(t.projectId===projectId&&(!operation||t.operation===operation))stopTask(t.projectId,t.ref);
 }
 async function close(){
  closing=true;
  const errors=[];
  for(const t of pending.values()){
   try{ledger.change(t.projectId,t.ref,[...liveStates],markInterrupted);}catch(error){errors.push(error);}
   finally{t.controller.abort();}
  }
  pending.clear();
  await Promise.allSettled([...running]);
  if(errors.length)throw new AggregateError(errors,'部分委托的退出记录未写入，下次打开项目时需复核。');
 }
 return {submit,stopTask,stop,close};
}
