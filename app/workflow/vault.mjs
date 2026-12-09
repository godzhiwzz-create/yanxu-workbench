import {reviewedReading} from './numeric-evidence.mjs';
import {managedArticle} from './reader-article.mjs';
// Restored work can branch. Published observations keep their existing citation identity.
export function experimentOrigin(cp,experiment){
 return experiment.archiveRun||cp.experimentRun||cp.runId||cp.audit?.[0]?.at;
}
export function forkResearch(cp,id){
 for(const experiment of cp.database.experiments)experiment.archiveRun=experimentOrigin(cp,experiment);
 if(!cp.database.orders.some(o=>o.id==='K1'&&o.status==='accepted'))cp.runId=id;
 cp.experimentRun=id;
 return cp;
}
// Build human navigation from the same accepted editions used by the agents.
export function registeredRuns(project){
 return [project.cp,...(project.cp.readingRuns||[])].flatMap((run,i)=>{
  const order=run.database.orders.find(o=>o.id==='K1'&&o.status==='accepted');
  const entries=order?.report?.materials||[];
  return entries.map(entry=>({run,entry,prefix:i?'L'+i+':':'',origin:entry.reusedFrom||{run:run.runId||run.audit?.[0]?.at,id:entry.id,revision:entry.revision}}));
 });
}
export function findReaderNode(project,origin){
 const match=registeredRuns(project).find(({origin:o})=>o.run===origin.run&&o.id===origin.id&&o.revision===origin.revision);
 return match?.run.database.knowledge.find(n=>n.id===match.entry.id&&n.revision===match.entry.revision);
}
export function readerNode(project,origin){
 const node=findReaderNode(project,origin);
 if(!node)throw Error('此项目中找不到该论文版本。');
 return node;
}
export function externalPaperRefs(origin,edition){
 const bases=edition?['X:library/'+edition]:[];
 if(origin.revision===1&&origin.run)bases.push('X:read/'+origin.run+'/'+encodeURIComponent(origin.id));
 return bases;
}
export function paperUse(project,origin,external=externalPaperRefs(origin)){
 const matches=registeredRuns(project).filter(({origin:o})=>o.run===origin.run&&o.id===origin.id&&o.revision===origin.revision);
 const prefixes=new Set(external);
 for(const {run,entry,prefix} of matches){
  prefixes.add(prefix+entry.id+'@'+entry.revision);
  for(const ref of externalPaperRefs({run:run.runId,id:entry.id,revision:entry.revision}))prefixes.add(ref);
 }
 const bases=[...prefixes];
 const turns=(project.cp.discussionLog||[]).flatMap((t,index)=>{
  const scopes=(t.cited||[]).flatMap(ref=>{
   if(typeof ref!=='string')return [];
   const base=bases.find(prefix=>ref===prefix||ref.startsWith(prefix+'/'));
   return base?[ref.slice(base.length+1)]:[];
  });
  return scopes.length?[{index,question:t.question,scopes:[...new Set(scopes.filter(Boolean))]}]:[];
 });
 if(!matches.length&&!turns.length)return null;
 return {id:project.id,title:project.goal,turns,...(!matches.length?{citationOnly:true}:{})};
}
export function scopeDirectory(node){
 return Object.entries(node.scopes||{}).map(([key,value])=>({key,heading:value.heading||'',kind:value.sourceKind||''}));
}
export function browserVault(projects){
 const editions=new Map();
 for(const project of projects)for(const {run,entry,origin} of registeredRuns(project)){
  const node=run.database.knowledge.find(n=>n.id===entry.id&&n.revision===entry.revision);
  if(!node)continue;
  const ref=JSON.stringify([origin.run,origin.id,origin.revision]);
  if(!editions.has(ref))editions.set(ref,{ref,id:node.id,title:node.title,source:node.source,tags:node.tags||[],coverage:node.coverage,origin,node,experiments:[]});
  const ed=editions.get(ref);
  for(const e of run.database.experiments||[]){
   if(!e.evidence?.some(r=>r.id===entry.id&&r.revision===entry.revision))continue;
   const archiveRun=experimentOrigin(run,e);
   const obs=run.database.knowledge.findLast(node=>node.id==='OBS-'+e.id);
   const index=ed.experiments.findIndex(item=>item.run===archiveRun&&item.experiment===e.id);
   if(index>=0 && ed.experiments[index].observationRevision>=(obs?.revision||0))continue;
   const record={run:archiveRun,experiment:e.id,order:e.orderId,projectId:project.id,project:project.goal,conclusion:e.summary,limit:e.limit,
    observationRevision:obs?.revision||0,...(obs?{observationRef:obs.id+'@'+obs.revision,correction:obs.correction??null}:{})};
   if(index<0)ed.experiments.push(record);
   else ed.experiments[index]=record;
  }
 }
 return {
  catalog:()=>[...editions.values()].map(({ref,id,title,source,tags,coverage})=>({ref,id,title,source,tags,coverage})),
  note(ref,publishedRef){
   const ed=editions.get(ref);if(!ed)throw Error('这份读本不在当前浏览器的知识库中。');
   const {node:raw,...summary}=ed;
   const {node,units,article}=reviewedReading(raw,managedArticle(raw),raw.questionUnits);
   const experiments=ed.experiments.map(e=>({...e,related:[...editions.values()].filter(other=>other.id!==ed.id&&other.experiments.some(x=>x.run===e.run&&x.experiment===e.experiment)).map(({ref,title})=>({ref,title}))}));
   const bases=externalPaperRefs(ed.origin,publishedRef);
   return {...summary,experiments,numericReview:node.numericReview,questionUnits:units,article,claim:node.claim,limit:node.limit,scopes:scopeDirectory(node),uses:[...projects].map(p=>paperUse(p,ed.origin,bases)).filter(Boolean)};
  },
  scope(ref,key){
   const node=editions.get(ref)?.node;
   return key==='reading_note'&&node?reviewedReading(node).node.scopes?.[key]:node?.scopes?.[key];
  }
 };
}

export function projectPaperSources(project){
 const papers=[...project.papers];
 for(const candidate of project.cp.paperCandidates||[]){
  if(candidate.openedPdf?.original)papers.push({id:candidate.id,title:candidate.title,original:candidate.openedPdf.original});
 }
 for(const cp of [project.cp,...(project.cp.readingRuns||[]),...(project.cp.pendingReadings||[]).map(d=>d.cp)]){
  papers.push(...(cp?.database?.orders?.find(o=>o.id==='K1')?.sourceRefs||[]));
 }
 for(const draft of project.cp.pendingReadings||[])papers.push(draft.paper);
 // A detached investigator may have opened a PDF that was never registered as a project attachment.
 const evidence=project.cp.archivedEvidence||{};
 for(const item of Object.values(evidence)){
  if(item?.kind!=='delegation'||item.origin?.execution!=='background')continue;
  for(const ref of item.data?.evidenceRefs||[]){
   const passage=evidence[ref];
   if(!ref.startsWith('X:read/v2-')||passage?.kind!=='scope')continue;
   const {original,paper:id}=passage.origin||{};
   if(/^[a-f0-9]{64}$/.test(original)&&original===passage.data?.original)
    papers.push({id,title:passage.data.title,original});
  }
 }
 return papers;
}

// The ZIP and the preview share the same set of registered and pending originals.
export function backupPapers(project,{includePdf}){
 const files=new Map(),text=new Set(),snippets=new Map();
 for(const paper of projectPaperSources(project)){
  const title=paper.title||paper.id||paper.url||'未命名材料';
  if(includePdf&&paper.original){
   if(!files.has(paper.original))files.set(paper.original,{hash:paper.original,title});
  }else text.add(title);
 }
 const registered=new Set(registeredRuns(project).map(({origin})=>JSON.stringify([origin.run,origin.id,origin.revision])));
 for(const [address,item] of Object.entries(project.cp.archivedEvidence||{})){
  if(!/^X:(?:read|library)\//.test(address)||item.kind!=='scope')continue;
  const origin=item.origin||{};
  if(registered.has(JSON.stringify([origin.run,origin.id,origin.revision]))||
     (item.data?.original&&files.has(item.data.original)))continue;
  const base=address.slice(0,address.lastIndexOf('/'));
  if(!snippets.has(base))snippets.set(base,{ref:base,title:item.data?.title||item.data?.source||base});
 }
 return {format:includePdf?'ZIP':'JSON',files:[...files.values()],texts:[...text],snippets:[...snippets.values()]};
}
