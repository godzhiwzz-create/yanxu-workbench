import {hasRegisteredPaper} from '../workflow/library-intake.mjs';

const normalized=text=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');

export function registeredInProject(project,paper){
 if(!paper)return false;
 return [project.cp,...(project.cp.readingRuns||[])].some(cp=>{
  if(!cp.database||!hasRegisteredPaper(cp,paper))return false;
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
export function queuePapers(project,titles,save,keys=[]){
 const previous=project.cp.paperQueue;
 const rows=(previous||[]).map(row=>({...row}));
 if(titles.length+keys.length>50)throw Error('单次最多登记 50 项材料。');
 for(const title of titles){
  const name=normalized(title);
  if(!name)throw Error('请填写论文的完整题名。');
  if(!rows.some(row=>normalized(row.title)===name))rows.push({title,status:'pending'});
 }
 const known=knownPapers(project);
 for(const key of keys){
  const paper=known.findLast(p=>p.id===key);
  if(!paper)throw Error('请使用项目材料或检索候选中已有的论文编号。');
  if(rows.some(row=>row.key===key))continue;
  const unresolved=rows.find(row=>!row.key&&normalized(row.title)===normalized(paper.title));
  if(unresolved){
   unresolved.key=key;
   delete unresolved.error;
  }else rows.push({requestId:'paper:'+key,key,title:paper.title,status:'pending'});
 }
 if(!rows.length)return rows;
 project.cp.paperQueue=rows;
 try{save?.();}catch(error){
  if(previous)project.cp.paperQueue=previous;else delete project.cp.paperQueue;
  throw error;
 }
 return rows;
}

// An individual import can satisfy an outstanding batch item, too.
export function syncRegisteredPaper(project,paper){
 const rows=project.cp.paperQueue||[];
 let changed=false;
 for(const row of rows){
  if(row.key ? row.key!==paper.id : normalized(row.title)!==normalized(paper.title))continue;
  if(!row.key&&sameTitle([...knownPapers(project),paper],row.title).length>1)continue;
  if(row.status==='full'&&!paper.original)continue;
  const status=paper.original?'full':'abstract';
  if(row.key===paper.id&&row.status===status&&row.error===(paper.original?undefined:paper.coverage))continue;
  changed=true;row.key=paper.id;row.status=status;
  if(paper.original)delete row.error;
  else row.error=paper.coverage;
 }
 return changed;
}

export async function workPaperQueue({project,search,importPaper,save,note,signal,delay}){
 const rows=project.cp.paperQueue||[];
 const registered=paper=>registeredInProject(project,paper);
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
   accepted=registered(existing);
   if(existing?.original&&accepted){row.status='full';delete row.error;save();return;}
   note('import_paper', {title:row.title});
   await importPaper(row.key);
   const paper=project.papers.find(p=>p.id===row.key);
   if(!registered(paper))throw Error('缺少入库回执');
   row.status=paper.original?'full':'abstract';row.error=paper.original?'':paper.coverage;
  }catch(error){
   signal.throwIfAborted();
   row.status=accepted?'abstract':'pending';row.error=error.message;
  }
  save();
 }
 for(const row of rows){
  note('queue_check', {title:row.title});await attempt(row);
  if(row.status!=='full'&&/429|5\d\d|fetch failed|timeout|冷却|超时/i.test(row.error||''))retry.push(row);
 }
 if(retry.length){
  note('retry_paper_source');await delay(5000,undefined,{signal});
  for(const row of retry)await attempt(row);
 }
 return rows;
}
