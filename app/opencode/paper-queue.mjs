import {hasRegisteredPaper,sameReadingMaterial} from '../workflow/library-intake.mjs';

const normalized=text=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');

export function registeredInProject(project,paper,draftRunId){
 if(!paper)return false;
 return [project.cp,...(project.cp.readingRuns||[])].some(cp=>{
  if((draftRunId&&cp.runId!==draftRunId)||!cp.database||!hasRegisteredPaper(cp,paper))return false;
  const order=cp.database.orders.find(o=>o.id==='K1'&&o.status==='accepted');
  const edition=order.report?.materials?.find(m=>m.id===paper.id);
  return !!edition&&cp.database.knowledge.some(n=>n.id===paper.id&&n.revision===edition.revision&&n.scopes?.reading_note);
 });
}
// A title-only request keeps its original identity when the director later selects a candidate.
export const paperQueueId = row => row.requestId || 'title:' + row.title;
function sameTitle(papers,title){
 const name=normalized(title);
 return [...new Map(papers.filter(p=>normalized(p.title)===name).map(p=>[p.id,p])).values()];
}
function knownPapers(project){
 return [...(project.cp.paperCandidates||[]),...(project.papers||[])];
}
export function queuePapers(project,titles,save,keys=[],draftRunId,requestIds){
 const previous=project.cp.paperQueue;
 const rows=(previous||[]).map(row=>({...row}));
 const known=knownPapers(project),selected=new Set();
 if(titles.length+keys.length>50)throw Error('单次最多登记 50 项材料。');
 for(const title of titles){
  const name=normalized(title);
  if(!name)throw Error('请填写论文的完整题名。');
  const matches=rows.filter(row=>normalized(row.title)===name);
  let row=matches.find(row=>!row.key)||matches.find(row=>!row.requestId);
  if(!row&&matches.length===1&&sameTitle(known,title).length<=1)row=matches[0];
  if(!row){row={title,status:'pending'};rows.push(row);}
  selected.add(row);
 }
 for(const key of keys){
  const paper=known.findLast(p=>p.id===key);
  if(!paper)throw Error('请使用项目材料或检索候选中已有的论文编号。');
  let row=rows.find(row=>row.key===key);
  const unresolved=rows.find(row=>!row.key&&normalized(row.title)===normalized(paper.title));
  // An explicit choice may point at a draft already queued or even accepted.
  // Keep that receipt and retire only the unresolved title.
  if(row&&unresolved&&!draftRunId)rows.splice(rows.indexOf(unresolved),1);
  if(!row){
   if(!draftRunId||sameTitle(known,paper.title).length===1)row=unresolved;
   if(row){row.key=key;delete row.error;}
   else{row={requestId:'paper:'+key,key,title:paper.title,status:'pending'};rows.push(row);}
  }
  if(draftRunId&&row.draftRunId!==draftRunId){
   if(row.draftRunId)throw Error('该编号已关联另一份精读稿，请先核对原清单。');
   row.draftRunId=draftRunId;row.status='pending';delete row.error;
  }
  selected.add(row);
 }
 if(!rows.length)return rows;
 if(JSON.stringify(previous)!==JSON.stringify(rows)){
  project.cp.paperQueue=rows;
  try{save?.();}catch(error){
   if(previous)project.cp.paperQueue=previous;else delete project.cp.paperQueue;
   throw error;
  }
 }
 for(const row of rows)if(selected.has(row))requestIds?.add(paperQueueId(row));
 return project.cp.paperQueue;
}

export function pendingReading(project,key,runId){
 const drafts=project.cp.pendingReadings||[];
 if(runId)return drafts.find(d=>d.key===key&&d.cp.runId===runId);
 const exact=drafts.findLast(d=>d.key===key);
 return exact||(/^[a-f0-9]{64}$/.test(key)?undefined:drafts.findLast(d=>d.paper.id===key));
}

// A search result is not a license to archive an upload with the same identifier.
// Only the exact public PDF and the director's validated close-reading handoff qualify.
export function publicReadingDraft(project,key,runId){
 if(!runId)return;
 const draft=pendingReading(project,key,runId);
 if(!draft)return;
 const {paper,cp}=draft,candidate=project.cp.paperCandidates?.find(p=>p.id===key);
 const local=project.papers.find(p=>p.id===key);
 if(local&&(!sameReadingMaterial(local,paper)||!registeredInProject(project,local)))return;
 if(cp.phase!=='catalog'||paper.id!==key||paper.sourceKind!=='PDF 原文文本'||!paper.publicFullText||
    !paper.original||paper.extractedPages||candidate?.openedPdf?.original!==paper.original||
    candidate.openedPdf.pdf!==paper.pdf||candidate.title!==paper.title||candidate.url!==paper.url)return;
 const order=cp.database.orders.find(o=>o.id==='K1'&&o.to==='knowledge');
 const handoff=cp.reusableArticles?.find(row=>row.id===key);
 if(order?.sourceRefs?.length===1&&sameReadingMaterial(order.sourceRefs[0],paper)&&
    handoff?.note&&handoff.article?.refs?.length&&handoff.units?.length)return draft;
}

// An individual import can satisfy an outstanding batch item, too.
export function syncRegisteredPaper(project,paper){
 const rows=project.cp.paperQueue||[];
 let changed=false;
 for(const row of rows){
  if(row.key ? row.key!==paper.id : normalized(row.title)!==normalized(paper.title))continue;
  if(!row.key&&sameTitle([...knownPapers(project),paper],row.title).length>1)continue;
  if(row.draftRunId&&!registeredInProject(project,paper,row.draftRunId))continue;
  if(row.status==='full'&&!paper.original)continue;
  const status=paper.original?'full':'abstract';
  if(row.key===paper.id&&row.status===status&&row.error===(paper.original?undefined:paper.coverage))continue;
  changed=true;row.key=paper.id;row.status=status;
  if(paper.original)delete row.error;
  else row.error=paper.coverage;
 }
 const failed=project.paperBatch?.failedDraftRuns;
 if(failed?.length&&failed.every(id=>rows.some(row=>row.draftRunId===id&&row.status==='full'))){
  project.paperBatch={state:'finished',stage:'知识主管已登记公开读本',updatedAt:new Date().toISOString()};
  changed=true;
 }
 return changed;
}

export async function workPaperQueue({project,search,importPaper,save,note,signal,delay,draftRuns,requestIds}){
 // An automatic handoff must not resume older, separately requested work.
 const queue=project.cp.paperQueue||[];
 const rows=queue.filter(row=>(!draftRuns||draftRuns.includes(row.draftRunId))&&
  (!requestIds||requestIds.includes(paperQueueId(row))));
 const retry=[];
 async function attempt(row){
  signal.throwIfAborted();
  let accepted=false;
  try{
   if(!row.key){
    let hits=sameTitle(knownPapers(project),row.title);
    if(!hits.length){
     const exact=paper=>normalized(paper.title)===normalized(row.title);
     hits=sameTitle(await search(row.title,exact),row.title);
    }
    if(!hits.length)throw Error('未核实完整题名');
    if(hits.length>1)throw Error('有多个同名候选，请按来源选择编号后用 queue_papers 的 keys 接续。');
    row.key=hits[0].id;save();
   }
   const existing=project.papers.find(p=>p.id===row.key);
   accepted=registeredInProject(project,existing,row.draftRunId);
   if(existing?.original&&accepted){
    if(row.status!=='full'||row.error!==undefined){row.status='full';delete row.error;save();}
    return;
   }
   note('import_paper', {title:row.title,queueId:paperQueueId(row)});
   await importPaper(row.key,row.draftRunId);
   const paper=project.papers.find(p=>p.id===row.key);
   if(!registeredInProject(project,paper,row.draftRunId))throw Error('缺少对应精读稿的入库回执');
   row.status=paper.original?'full':'abstract';
   if(paper.original)delete row.error;
   else row.error=paper.coverage;
  }catch(error){
   signal.throwIfAborted();
   row.status=accepted?'abstract':'pending';row.error=error.message;
  }
  save();
 }
 for(const row of rows){
  note('queue_check', {title:row.title,queueId:paperQueueId(row)});await attempt(row);
  if(row.status!=='full'&&/429|5\d\d|fetch failed|timeout|冷却|超时/i.test(row.error||''))retry.push(row);
 }
 if(retry.length){
  note('retry_paper_source');await delay(5000,undefined,{signal});
  for(const row of retry){
   note('queue_check',{title:row.title,queueId:paperQueueId(row)});
   await attempt(row);
  }
 }
 return rows;
}
