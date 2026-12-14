import {paperQueueId} from './paper-queue.mjs';

// A paper worker owns only its reading output. Foreground conversation, plans and
// orders can advance while a slow download or model request is still running.
const fields=[
 ['papers',p=>p.id],['paperCandidates',p=>p.id],['pendingReadings',d=>d.cp.runId||d.paper.id],
 ['readingRuns',cp=>cp.runId],['paperQueue',paperQueueId]
];
export const candidateSourceKey = paper => JSON.stringify([paper.id, paper.title, paper.url, paper.pdf, paper.alternatePdfs || []]);
export function paperState(project){
 return Object.fromEntries(fields.map(([key])=>[key,key==='papers'?project.papers:project.cp[key]||[]]));
}
export function applyPaperChanges(target,before,after){
 for(const [key,id] of fields){
  const old=new Map(before[key].map(v=>[id(v),v])),incoming=new Map(after[key].map(v=>[id(v),v]));
  const values=key==='papers'?target.papers:target.cp[key]||[];
  const merged=new Map(values.map(v=>[id(v),v]));
  for(const [k,v] of old)if(!incoming.has(k)&&JSON.stringify(merged.get(k))===JSON.stringify(v))merged.delete(k);
  for(const [k,v] of incoming){
   const prev=JSON.stringify(old.get(k)),value=JSON.stringify(v);
   if(prev===value)continue;
   // A concurrent upload or completion wins over an older worker snapshot.
   const live=merged.get(k);
   // A foreground choice may have retired a title or replaced its draft.
   if(key==='paperQueue'&&old.has(k)&&!live)continue;
   if(live&&JSON.stringify(live)!==prev&&key==='papers')continue;
   if(key==='paperCandidates'&&live&&JSON.stringify(live)!==prev){
    if(!live.openedPdf&&v.openedPdf&&candidateSourceKey(v)===candidateSourceKey(live)){
     merged.set(k,{...live,openedPdf:v.openedPdf});
    }
    continue;
   }
   if(key==='paperQueue'&&live&&JSON.stringify(live)!==prev){
    if(live.key&&live.key!==v.key)continue;
    if(live.draftRunId&&live.draftRunId!==v.draftRunId)continue;
    if(live.status==='full'&&v.status!=='full')continue;
   }
   merged.set(k,v);
  }
  if(key==='papers')target.papers=[...merged.values()];
  else if(merged.size||target.cp[key])target.cp[key]=[...merged.values()];
 }
}
