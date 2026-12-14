import {createHash,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {createToolServer} from './tool-server.mjs';
import {registerReadingTools} from './reading-tools.mjs';
import {registerEvidenceTools} from './evidence-tools.mjs';
import {hardwareDescription,inspectLocalHardware} from './local-hardware.mjs';
import {delegationReply,registerWorkerStatus} from './delegation-tools.mjs';
import {openRuntime} from './runtime.mjs';

// Investigations can outlive their issuing turn. Mutating tools require a separately owned work order.
const investigationTools=new Set(['report_work_status','lookup','search_papers','read_paper','read_evidence','list_saved_evidence','read_archived_experiment','inspect_local_hardware']);

export function createInvestigationExecutor({home,store,hostJobs,mcp,getOrigin,experimentCatalog}){
 return async ({project,assignment,ref,model,signal:taskSignal,reportStatus})=>{
  const signal=AbortSignal.any([taskSignal,AbortSignal.timeout(15*60*1000)]);
  const order=project.cp.archivedEvidence[ref].origin;
  const {role,goal,evidenceRefs=[]}=assignment;
  const direction=project.cp.researchDirection;
  const knownEvidence=new Set(Object.keys(project.cp.archivedEvidence||{}));
  const tools=createToolServer({role,signal,note(){},allowedTools:investigationTools});
  const context={project,home,hostJobs,readingStorage:'session',signal,findReading:store.findReading,question:goal,note(){},save(){},
   pinProjectEvidence(detail){
    if(detail.ref.startsWith('X:')&&!/^X:(?:delegation|discussion)\//.test(detail.ref))return;
    // A later turn can edit a local record. Cite the exact value returned from the issue-time snapshot.
    const hash=createHash('sha256').update(JSON.stringify([project.id,order.orderId,detail])).digest('hex');
    return {ref:'X:investigation/'+hash,kind:'snapshot',data:detail.data,
     origin:{sourceRef:detail.ref,sourceKind:detail.kind,...(detail.cursor?{cursor:detail.cursor}:{}),
      projectId:project.id,directionRevision:order.directionRevision,turn:order.task.turn}};
   },
   experimentCatalog,findArchive(run,experiment){
    const row=store.archivedProject(run,experiment);
    return row&&JSON.parse(row.checkpoint);
   }};
  registerWorkerStatus(tools,reportStatus);
  registerReadingTools(tools,context,tools.supplied);
  registerEvidenceTools(tools,context,tools.supplied);
  tools.sharedTool('inspect_local_hardware',hardwareDescription,{},()=>inspectLocalHardware(home,signal));
  const bearer=randomBytes(32).toString('hex');
  mcp.set(bearer,tools);
  let host;
  try{
   const workerProject={id:'investigation-'+order.orderId};
   // Separate native databases for concurrently active lanes; subsequent tasks on the same lane reuse its storage.
   const stateHome=join(home,'investigations',project.id,role);
   host=await openRuntime({home,stateHome,project:workerProject,model,endpoint:getOrigin()+'/internal/tools',
    [role==='resources'?'resourceBearer':'experimentBearer']:bearer,signal,mark(){}});
   const result=await host.invoke({role,task:'后台科研调查',format:'text',readOnly:true,
    input:{from:'director',orderId:order.orderId,goal,evidenceRefs,turn:order.task.turn,
     questionAtIssue:project.lastRun.pendingTurn.question,direction:order.direction,directionRevision:order.directionRevision,
     ...(direction?.limits?{limits:direction.limits}:{}),attempt:order.attempt}});
   signal.throwIfAborted();
   const reply=delegationReply(result.data,tools.supplied);
   const evidence={};
   for(const key of reply.evidenceRefs){
    const entry=project.cp.archivedEvidence?.[key];
    if(entry&&!knownEvidence.has(key))evidence[key]=entry;
   }
   return {...reply,evidence,sessionId:result.policy.sessionID};
  }finally{mcp.delete(bearer);await host?.close();}
 };
}
