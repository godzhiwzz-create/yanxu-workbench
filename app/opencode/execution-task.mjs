import {createHash} from 'node:crypto';
import {scientificDraftFacts} from '../workflow/scientific-draft.mjs';
import {directionAtTurn} from '../workflow/research-direction.mjs';
import {WorkbenchError} from './workbench-errors.mjs';

// Only the foreground host supplies this identity, never the model or a file it has read.
export function activeTaskOrigin(project){
  const run=project.lastRun;
  if(run?.action==='talk'&&run.state==='running'&&run.op&&run.pendingTurn?.id){
    return {turn:run.pendingTurn.id,operation:run.op};
  }
}

// Resolve on demand from the owners' records. No second queue, scientific verdict or global completion flag.
export function executionTask(project,hostJobs,requestedTurn){
  const active=activeTaskOrigin(project);
  const turnId=requestedTurn==='current'?active?.turn:requestedTurn;
  const log=project.cp.discussionLog||[];
  const index=log.findIndex((t,i)=>(t.id||'Q'+(i+1))===turnId&&(!t.actor||t.actor==='researcher'||t.actor==='system'&&t.goalSource));
  const saved=index>=0?log[index]:null;
  const turn=saved||(active?.turn===turnId&&turnId?{question:project.lastRun.pendingTurn.question,operation:active.operation}:null);
  if(!turn||typeof turn.question!=='string')throw new WorkbenchError('not_found','本项目找不到这次研究者委托。');
  const op=turn.operation||null;
  const belongs=origin=>Boolean(op&&origin?.turn===turnId&&origin.operation===op);
  const delegations=Object.values(project.cp.archivedEvidence||{}).filter(e=>e?.kind==='delegation'&&belongs(e.origin?.task)).map(e=>({
    ref:e.ref,from:e.origin.from,to:e.origin.role,parent:e.origin.parentId||null,goal:e.data.title,status:e.data.status,
    ...(e.origin.workType==='scientific_draft'?{mandateRef:e.origin.mandateRef||e.ref,mandate:e.origin.mandate,outcome:e.data.outcome}:{}),
    ...(e.data.workBlocker?{workBlocker:e.data.workBlocker}:{}),
    ...(e.origin.execution==='background'?{execution:'background',...scientificDraftFacts(e),directionRevision:e.origin.directionRevision,attempt:e.origin.attempt,
      summary:e.data.summary?.slice(0,650),evidenceRefs:e.data.evidenceRefs}: {})
  }));
  const environmentOrders=(project.environmentOrders||[]).filter(o=>
    o.taskOrigins?.some(belongs)||o.requestRefs?.some(r=>r.taskOrigins?.some(belongs))
  ).map(({id,status,hostJobId})=>hostJobId?{id,job:hostJobId}:{id,planningStatus:status});
  const sourceHash=createHash('sha256').update(turn.question).digest('hex');
  const jobs=hostJobs?.taskJobs(project.id,{turn:turnId,operation:op,sourceHash})||[];
  const decisions=log.map(t=>t.dispatchDecision).filter(d=>d?.sourceTurn===turnId&&d.planRef);
  const plans=[...new Set(decisions.map(d=>d.planRef))];
  const planOrders=(project.cp.database?.orders||[]).filter(o=>plans.includes(o.planRef)).map(o=>({
    id:o.id,plan:o.planRef,to:o.to,status:o.status
  }));
  const direction=directionAtTurn(project.cp,project.id,turnId);
  const reviews=(project.cp.requirementReviews||[]).filter(r=>r.projectId===project.id&&belongs({turn:r.sourceTurn,operation:r.operation}));
  return {...(direction?{directions:[direction]}:{}),...(reviews.length?{requirementReviews:reviews}:{}),
    projectId:project.id,turn:turnId,question:turn.question,operation:op,delegations,environmentOrders,jobs,plans,planOrders,
    answer:{status:saved?(saved.outcome||'answered'):'in_progress',evidence:saved?.cited||[]}};
}
