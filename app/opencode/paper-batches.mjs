import {randomBytes} from 'node:crypto';
import {paperQueueId} from './paper-queue.mjs';
import {candidateSourceKey,paperState} from './batch-updates.mjs';
import {openRuntime} from './runtime.mjs';
import {projectTools} from './research.mjs';
import {createTurnTiming} from './turn-timing.mjs';
import {createRunActivity} from './run-activity.mjs';
import {checkAnswerCitations} from './answer-citations.mjs';
import {verifiedPaperProgress} from './verified-progress.mjs';
import {reviewDirectorAnswer} from '../workflow/discussion-facts.mjs';
import {readResearchDetail} from '../workflow/discuss.mjs';

// Bind each handoff at submission. Only row identities survive a restart in
// the project queue. Connections are local to the in-memory request.
function batchRows(project,{draftRuns,requestIds}){
 return (project.cp.paperQueue||[]).filter(row=>
  (!draftRuns||draftRuns.includes(row.draftRunId))&&(!requestIds||requestIds.includes(paperQueueId(row))));
}
export function batchRowIds(project,scope){return batchRows(project,scope).map(paperQueueId);}
// A tool can hand off several sets of papers in a single director turn. Submit
// only the new identities as soon as that tool has persisted them. A retry of
// the same tool in this turn must not start a second read.
export function turnPaperHandoff(project,submit){
 const handed=new Map();
 return function handoff(scope){
  if(!scope||project.cp.researchDirection?.mode==='paused')return;
  const fresh=batchRows(project,scope).filter(row=>handed.get(paperQueueId(row))!==JSON.stringify([row.key,row.draftRunId]));
  if(!fresh.length)return;
  const requestIds=fresh.map(paperQueueId);
  submit({requestIds,...(scope.draftRuns?{draftRuns:fresh.map(row=>row.draftRunId)}:{})});
  for(const row of fresh)handed.set(paperQueueId(row),JSON.stringify([row.key,row.draftRunId]));
 };
}
function ticket(project,model,question,scope){
 const rows=batchRows(project,scope);
 const candidates=new Map((project.cp.paperCandidates||[]).map(p=>[p.id,p]));
 const items=rows.map(row=>{
  const candidate=!row.draftRunId&&candidates.get(row.key);
  return {id:paperQueueId(row),key:row.key,draft:row.draftRunId,source:candidate&&candidateSourceKey(candidate)};
 });
 return {model,question,items,draftRuns:scope.draftRuns,operation:scope.operation};
}

export function createPaperBatches({store,home,jobs,mcp,getOrigin,experimentCatalog,timedInvocation,wake,openHost=openRuntime}){
 const {get,findReading,archivedProject}=store;
 const batches=new Map();
 let closed=false;
 function stopBatch(id,intentional=true){
  const task=batches.get(id);
  if(!task)return;
  task.waiting.length=0;
  if(intentional)task.stopRequested=true;
  task.controller.abort();
 }
 function flushPapers(id){
  if(jobs.has(id))return;
  const after=store.flushPapers(id),batch=batches.get(id);
  if(batch&&after)batch.before=after;
 }
 function registeringDraft(id,runId){
  const task=batches.get(id);
  if(!task)return false;
  const owns=request=>request.items.some(item=>item.draft===runId);
  if(task.waiting.some(owns))return true;
  return !task.controller.signal.aborted&&!task.closing&&owns(task.request)&&
    task.worker.cp.paperQueue?.some(row=>row.draftRunId===runId&&row.status==='pending');
 }
 // A worker reads a snapshot. Until its last delta merges, the foreground
 // checkpoint can still look empty. Match the actual edition, never a title alone.
 function activePaperRequest(project,key){
  const task=batches.get(project.id);
  if(!task)return false;
  const candidate=project.cp.paperCandidates?.find(row=>row.id===key);
  const source=candidate&&candidateSourceKey(candidate);
  const owns=request=>request.items.some(item=>{
   const row=project.cp.paperQueue?.find(row=>paperQueueId(row)===item.id);
   if(!row||row.draftRunId!==item.draft)return false;
   if(item.key)return item.key===key&&row.key===key&&(!item.source||item.source===source);
   if(request!==task.request||row.key)return false;
   const bound=task.worker.cp.paperQueue?.find(r=>paperQueueId(r)===item.id);
   const original=task.worker.cp.paperCandidates?.find(r=>r.id===key);
   return bound?.key===key&&(original?candidateSourceKey(original):undefined)===source;
  });
  // A failed catalog releases its draft immediately, even while the old
  // connection is still closing. Successful writes stay protected until merge.
  return task.waiting.some(owns)||(!task.controller.signal.aborted&&
   (task.status.state==='running'||task.status.state==='finished')&&owns(task.request));
 }
 function startBatch(p,model,question,scope={}){
  if(closed||p.cp.researchDirection?.mode==='paused')return;
  const request=ticket(p,model,question,scope),active=batches.get(p.id);
  if(active){
   request.items=request.items.filter(item=>item.key?!activePaperRequest(p,item.key):
    ![active.request,...active.waiting].some(old=>old.items.some(i=>i.id===item.id&&!i.key)));
   if(request.items.length)active.waiting.push(request);
  }
  else launch(p,request,[]);
 }
 function launch(p,request,waiting){
  const {model,question,items,draftRuns}=request;
  const requestIds=items.map(item=>item.id);
  const worker=structuredClone(p),controller=new AbortController(),signal=controller.signal;
  const scope={requestIds,...(request.operation?{operation:request.operation}:{})};
  const task={controller,worker,request,waiting,before:structuredClone(paperState(worker)),status:{...scope,state:'running',step:'queued',stage:'已加入知识主管的精读队列',updatedAt:new Date().toISOString()}};
  batches.set(p.id,task);
  const bearer=randomBytes(32).toString('hex');
  let host,report;
  function checkpoint(){
   const delta={before:task.before,after:paperState(worker),status:task.status,report,evidence:report?Object.fromEntries(report.cited.map(ref=>[ref,worker.cp.archivedEvidence[ref]])):undefined};
   store.queuePaperUpdate(p.id,delta);
   flushPapers(p.id);
  }
  const timeout=setTimeout(()=>controller.abort(),15*60000);
  const startedAt=new Date().toISOString();
  const timing=createTurnTiming();
  const activity=createRunActivity({question, token:model.token, signal});
  function note(stage, detail){
   const event=activity.record(stage,detail);
   if(event){
    if(detail?.queueId)task.status.activeId=detail.queueId;
    if(stage==='retry_paper_source'||stage==='summarize_papers')delete task.status.activeId;
    task.status.step=stage;task.status.stage=event.text;task.status.updatedAt=event.at;timeout.refresh();
   }
  }
  const tools=projectTools({project:worker,home,signal,timing,save:checkpoint,question,findReading,reportOnly:true,
   experimentCatalog,findArchive:(r,e)=>{const row=archivedProject(r,e);return row&&JSON.parse(row.checkpoint);},
   note,invoke:args=>timedInvocation(args,host,timing,note)});
  mcp.set(bearer,tools);
  async function work(){
   try{
    // Re-open the latest candidates and drafts only after the previous delta
    // has merged. Never let a replacement draft inherit this connection.
    const rowsById=new Map((worker.cp.paperQueue||[]).map(row=>[paperQueueId(row),row]));
    const candidates=new Map((worker.cp.paperCandidates||[]).map(p=>[p.id,p]));
    const eligible=items.filter(({id,key,draft,source})=>{
     const row=rowsById.get(id);
     // A title assigned a key after submission belongs to the later choice.
     if(!row||row.draftRunId!==draft||row.key!==key)return false;
     return !source||(candidates.has(key)&&candidateSourceKey(candidates.get(key))===source);
    });
    if(eligible.length!==items.length){
     task.status.skippedCount=scope.skippedCount=items.length-eligible.length;
     if(!eligible.length)throw Error('论文清单或精读稿已有变化，请核对当前材料后接续。');
     request.items=eligible;
    }
    checkpoint();
    host=await openHost({home,project:{id:p.id+'-papers'},model,endpoint:getOrigin()+'/internal/tools',bearer,signal,mark(){}});
    const finish=timing.tool('paper_batch');
    let rows;
    try{rows=await tools.runBatch({draftRuns,requestIds:eligible.map(item=>item.id)});}finally{finish();}
    signal.throwIfAborted();
    if(draftRuns){
     const pending=rows.filter(row=>row.status!=='full');
     if(pending.length||rows.length!==eligible.length)
      throw Error('公开读本登记未完成，保留精读稿可接续。'+(pending[0]?.error||'请核对原清单。'));
     task.status={...scope,state:'finished',stage:'知识主管已登记公开读本',updatedAt:new Date().toISOString()};
     return;
    }
    // A fast catalog may finish before the answer. Only the optional follow-up
    // depends on that answer. The foreground never waits for catalog or review.
    const foreground=jobs.get(p.id);
    if(request.operation&&foreground?.op===request.operation)await foreground.done.promise;
    signal.throwIfAborted();
    const primary=request.operation&&get(p.id)?.cp.discussionLog?.findLast(turn=>
     turn.operation===request.operation&&turn.actor!=='system'&&!turn.outcome&&turn.answer);
    note('summarize_papers');
    const out=await host.prompt('director',JSON.stringify({question,rows,
     ...(primary?{previousAnswer:primary.answer.slice(0,3200)}:{}),
     instruction:primary
      ?'你在复核先前对研究者的回答。按原问题判断是否明确要求批量报告。若未要求，只有新证据能修正、限定或实质补足原判断时，才发一条简短补充。没有新发现只返回 NO_UPDATE。引用新证据要回读固定版本并附原始引用。不要复述原答、清单或进度。'
      :'回应研究者的原问题，先讲判断和依据，按版本回读引用，区分摘要与全文。进度由工作台显示。'}));
    signal.throwIfAborted();
    if(primary&&out.answer.trim()==='NO_UPDATE'){
     task.status={...scope,state:'finished',stage:'论文批次已处理',updatedAt:new Date().toISOString()};
     return;
    }
    const checked=checkAnswerCitations({answer:out.answer,checkpoint:worker.cp,supplied:tools.supplied});
    const issue=checked.problem,cited=issue?[]:checked.cited;
    if(primary&&issue){
     task.status={...scope,state:'finished',stage:'论文批次已处理，补充解读的引用待核',verification:issue,updatedAt:new Date().toISOString()};
     return;
    }
    const answer=issue?verifiedPaperProgress(worker,rows):reviewDirectorAnswer({answer:checked.answer,cited,checkpoint:worker.cp,question,read:ref=>readResearchDetail(worker.cp,ref)});
    report={actor:'system',question:'论文批次汇报 · '+question,answer,cited,supplied:[...tools.supplied],...(issue?{outcome:'partial',verification:issue}:{}),phase:worker.cp.phase,toolLog:tools.log,startedAt,finishedAt:new Date().toISOString(),activity:activity.history,stageTiming:timing.snapshot()};
    task.status={...scope,state:'finished',stage:'论文批次已处理',updatedAt:new Date().toISOString()};
   }catch(error){
    task.status={...scope,state:signal.aborted?'interrupted':'failed',
     stage:signal.aborted?(task.stopRequested?'入库已停止，可接续':'入库中断，可接续'):error.message,
     updatedAt:new Date().toISOString(),...(task.stopRequested?{stopRequested:true}:{}),
     ...(draftRuns?{failedDraftRuns:request.items.map(item=>item.draft)}:{})};
   }
   finally{
    task.closing=true;
    try{checkpoint();}finally{
     clearTimeout(timeout);mcp.delete(bearer);
     try{await host?.close();}finally{
      // Do not release the single paper_updates slot while a foreground turn
      // still holds the final delta. It may enqueue another draft as it finishes.
      while(jobs.has(p.id))await jobs.get(p.id).done.promise;
      batches.delete(p.id);wake(p.id);
      const latest=!closed&&waiting.length&&get(p.id);
      if(latest&&latest.cp.researchDirection?.mode!=='paused')launch(latest,waiting.shift(),waiting);
     }
    }
   }
  }
  task.done=work().catch(error=>console.error('论文批次保存失败',error.code||error.name));
 }
 function status(id){
  const task=batches.get(id);
  if(!task?.waiting.length)return task?.status;
  // Only publish identities from accepted handoffs, never queued model connections.
  return {...task.status,waiting:task.waiting.map(request=>({
   operation:request.operation,requestIds:request.items.map(item=>item.id)
  }))};
 }
 return {startBatch,stopBatch,flushPapers,registeringDraft,activePaperRequest,status,
  close(){
   closed=true;
   const tasks=[...batches.values()];
   for(const id of batches.keys())stopBatch(id,false);
   return Promise.allSettled(tasks.map(task=>task.done));
  }
 };
}
