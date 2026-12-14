import {paperRef} from '../storage/shared-knowledge.mjs';
import {externalPaperRefs} from '../workflow/vault.mjs';
import {deliveryAt} from '../workflow/work-mandates.mjs';
import {hostJobEvidence} from './workbench-jobs.mjs';
import {jobArtifactEvidence} from './job-artifact-evidence.mjs';
import {modelReceipt} from './scientific-receipt.mjs';

// read_paper can issue X:read/<run>/<paper>/<scope> before registration. Only
// a matching accepted receipt in the same project can resolve that exact draft.
// Cache for one directory traversal so a later K1 acceptance is visible immediately.
function readingResolver(store){
 const projects=new Map();
 return (projectId,ref)=>{
  const match=/^(X:read\/(?!v2-|figure-|index-)[^/]+\/[^/]+)\/([\w-]+)$/.exec(ref);
  if(!match||!store.readingReceipts)return;
  if(!projects.has(projectId)){
   const directory=new Map();
   for(const {run,entry} of store.readingReceipts(projectId)){
    if(!run||!entry?.id||!Array.isArray(entry.scopes))continue;
    const local={run,id:entry.id,revision:entry.revision},origin=entry.reusedFrom||local;
    const [base]=externalPaperRefs(local);
    if(!base||origin.id!==entry.id||!origin.run||!Number.isSafeInteger(origin.revision)||origin.revision<1)continue;
    directory.set(base,directory.has(base)?null:{edition:paperRef(origin),scopes:new Set(entry.scopes)});
   }
   projects.set(projectId,directory);
  }
  const receipt=projects.get(projectId).get(match[1]);
  if(receipt?.scopes.has(match[2]))return receipt.edition;
 };
}

// A directory is a read model, not another job store. Rebuild it from terminal
// attempts and their commissioned steps. Never infer consent or a paper link
// from project membership, a title, the latest retry, or the nearest timestamp.
function describe(store,job,project,resolveReading){
 const {id,attempt,status,draftRef,receiptRef,finishedAt}=job;
 const step=draftRef&&store.delegations.get(job.project,draftRef);
 const root=step?.origin.mandateRef?store.delegations.get(job.project,step.origin.mandateRef):step;
 const bound=root&&step?.origin.projectId===job.project&&step.data.jobId===id;
 const {report,outcome}=bound?deliveryAt(root,step,job):{};
 const review=outcome?.state||(report?'reported':'unreviewed');
 const papers=new Set();
 if(bound)for(const ref of [...(root.origin.requestedRefs||[]),...(step.origin.requestedRefs||[]),...(step.data.evidenceRefs||[])]){
  const edition=/^X:library\/([a-f0-9]{64})\//.exec(ref)?.[1]||resolveReading(job.project,ref);
  if(edition)papers.add(edition);
 }
 const experiment='job-'+id+'@'+attempt+(draftRef?'#'+draftRef.slice('X:delegation/'.length):'');
 return {run:job.project,experiment,project,question:bound?(step.data.title||job.title):job.title,
  jobId:id,attempt,status,review,finishedAt,receiptRef,papers:[...papers],
  ...(bound?{mandateRef:root.ref,sourceRef:step.ref,goal:root.origin.mandate?.goal,plan:root.origin.mandate?.plan,
   deliverable:root.origin.mandate?.deliverable}:{}),
  conclusion:outcome?.finding||report?.finding,limit:report?.gap,nextAction:report?.nextAction};
}

export function createExperimentCatalog({store,hostJobs}){
 if(!hostJobs?.experimentAttempts)return;
 function *entries(run,id,{unbound=false}={}){
  const titles=new Map(),resolveReading=readingResolver(store);
  for(const job of hostJobs.experimentAttempts(run,id)){
   if(!titles.has(job.project))titles.set(job.project,store.projectTitle(job.project));
   const title=titles.get(job.project);
   if(title!==undefined)yield describe(store,unbound?{...job,draftRef:null}:job,title,resolveReading);
  }
 }
 async function read({run,experiment,ref,startLine,offset,limit}){
  const id=/^job-([a-zA-Z0-9_-]+)@/.exec(experiment)?.[1];
  if(!id)return;
  // The original job address remains valid if another question reuses its
  // receipt later. That address can never inherit the new question's verdict.
  const row=entries(run,id,{unbound:!experiment.includes('#')}).find(item=>item.experiment===experiment);
  if(!row)throw Error('找不到该实验对应的已结束尝试。');
  const job=hostJobs.readReceipt(run,id,row.attempt);
  if(job.receiptRef!==row.receiptRef)throw Error('实验回执与索引不一致。');
  const artifacts=(Array.isArray(job.receipt?.artifacts)?job.receipt.artifacts:[]).map(({name,bytes,sha256})=>({name,bytes,sha256}));
  const available=[row.receiptRef,...artifacts.map(file=>file.name)];
  if(ref&&ref!==row.receiptRef){
   if(!artifacts.some(file=>file.name===ref))throw Error('该产物不属于本次实验。');
   const page=await jobArtifactEvidence(hostJobs,run,{id,attempt:row.attempt,name:ref,startLine,offset,limit});
   return {...row,available,artifacts,...page};
  }
  const evidence=hostJobEvidence(run,job);
  const summary={...evidence,data:{...evidence.data,receipt:modelReceipt(job.receipt)}};
  return {...row,available,artifacts,evidence,summary};
 }
 return {entries,read};
}
