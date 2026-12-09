import {numericReview,reviewedReading} from './numeric-evidence.mjs';
import {managedArticle,articleInput,prepareArticle,directorHandoff} from './reader-article.mjs';
import {paperScopes,paperScopeNames} from './paper-evidence.mjs';
import {readingDocument,readingPreview,storedPassages} from './text-readings.mjs';

// Only an accepted registration supplies reusable work. Keep editions from different
// runs distinct even if both local stores assigned revision 1 to the same paper.
function registeredEditions(checkpoints) {
  const editions = new Map();
  for (const cp of checkpoints) {
    if (cp?.format !== 'research-flow/1') continue;
    const order = cp.database?.orders?.find(o=>o.id==='K1' && o.to==='knowledge' && o.status==='accepted');
    const receipt = order?.report;
    if (!Array.isArray(receipt?.indexed)) continue;
    const run = cp.runId || cp.audit?.[0]?.at;
    if (!run) continue;
    const allowed = new Set(receipt.indexed);
    const versions = new Map((receipt.materials || []).map(ref=>[ref.id,ref.revision]));
    for (const node of cp.database.knowledge) {
      if (!allowed.has(node.id) || (versions.has(node.id) && versions.get(node.id)!==node.revision)) continue;
      const origin = node.reusedFrom || {run,id:node.id,revision:node.revision};
      const key = JSON.stringify([origin.run,origin.id,origin.revision]);
      if (!editions.has(key)) {
        const original=order.sourceRefs?.find(p=>p.id===node.id)?.original;
        editions.set(key,{origin,node,...(original?{original}:{})});
      }
    }
  }
  return [...editions.values()];
}

export function collectLibrary(checkpoints) {
  return registeredEditions(checkpoints).map(({origin,node,original})=>{
    const {humanAnnotations,human_annotations,...machine}=node;
    const checked=reviewedReading(machine,managedArticle(node),machine.questionUnits);
    if(machine.questionUnits)checked.node.questionUnits=checked.units;
    return structuredClone({origin,...(original?{original}:{}),node:checked.node,...(checked.article?{article:checked.article}:{})});
  });
}

export function libraryDirectory(checkpoints) {
  return registeredEditions(checkpoints).map(({node})=>({
    id:node.id,title:node.title,revision:node.revision,scopes:Object.keys(node.scopes || {})
  }));
}

function usable(entry,paper,doc) {
  const n = entry.node, scopes=n.scopes, note=scopes?.reading_note?.body;
  if ((entry.original||null)!==(paper.original||null) || n.id!==paper.id || n.title!==paper.title || n.source!==paper.url ||
      !note?.claim || !note.limit || !n.kind || !Array.isArray(n.tags) || !n.tags.length) return false;
  if(doc && n.documentSource){
    if(n.documentSource.sha256!==doc.sha256 || n.documentSource.coverage!==paper.coverage)return false;
  } else if(scopes?.abstract_paraphrase?.body!==paper.abstract || scopes.abstract_paraphrase.coverage!==paper.coverage ||
      scopes.abstract_paraphrase.sourceKind!==(paper.sourceKind || '公开摘要转述'))return false;
  if (!paper.paperReading) return true;
  const offered=paperScopes(paper.id,paper.paperReading);
  return Object.entries(offered).every(([name,range])=>Object.entries(range).every(([k,v])=>scopes[name]?.[k]===v));
}

export async function readWithLibrary(materials, library = [], ask, goal='检验雾中小目标的定位与排序解释',directorAsk) {
  const reused = [],articles=[];
  const coverage=[];
  const documents=await Promise.all(materials.map(readingDocument));
  const count=documents.filter(Boolean).length;
  let index=0;
  const directory = materials.map(({paperReading,...paper},i)=>{
    const doc=documents[i],receipt=doc?readingPreview(paper,doc,index++,count,goal):null;
    if(receipt)coverage.push(receipt);
    const scopes=[...(receipt?receipt.scopeNames:paper.sourceKind?['abstract_paraphrase']:[]),...(paperReading?paperScopeNames:[])];
    const available=scopes.length?{availableScopes:scopes,...(paperReading?{readingVersion:paperReading.versionLabel}:{})}:{};
    const sectionInfo=receipt?{scopeCount:receipt.scopeCount,sectionDirectory:receipt.directory,readingBoundary:receipt.coverage}:{};
    const entry=library.find(e=>usable(e,{...paper,paperReading},doc));
    if (!entry && receipt){
      const {abstract,...meta}=paper;
      return {...meta,preview:receipt.preview,...sectionInfo,...available};
    }
    if (!entry) return {...paper,...available};
    const body=entry.node.scopes.reading_note.body;
    const note={id:paper.id,claim:body.claim,limit:body.limit};
    if(entry.article||entry.node.questionUnits?.length||entry.correctionReview)articles.push({id:paper.id,article:entry.article,units:entry.node.questionUnits||[],...(entry.correctionReview?{correctionReview:entry.correctionReview}:{})});
    reused.push({id:paper.id,origin:entry.origin,kind:entry.node.kind,tags:entry.node.tags,note});
    let registeredNote={claim:note.claim,limit:note.limit};
    if(receipt){
      receipt.preview='';
      receipt.noteCoverage=entry.node.scopes.reading_note.coverage;
      receipt.coverage='本轮沿用已登记阅读笔记。原笔记覆盖：'+receipt.noteCoverage;
      sectionInfo.readingBoundary=receipt.coverage;
      const max=Math.min(720,Math.floor(6000/count));
      registeredNote={claim:note.claim.slice(0,Math.ceil(max/2)),limit:note.limit.slice(0,Math.floor(max/2))};
    }
    return {id:paper.id,title:paper.title,url:paper.url,coverage:paper.coverage,...(paper.sourceKind?{sourceKind:paper.sourceKind}:{}),...sectionInfo,...available,
      registeredNote:{...registeredNote,numericReview:body.numericReview||numericReview()},registeredRevision:entry.origin.revision};
  });
  const handed=[];
  for(const [i,item] of directory.entries()){
    const paper=materials[i];
    if(!directorAsk||item.registeredNote||!['PDF 原文文本','论文索引摘要'].includes(paper.sourceKind))continue;
    const receipt=coverage.find(r=>r.id===paper.id);
    const scopes=receipt?storedPassages(paper,receipt,i):{abstract_paraphrase:{body:paper.abstract,coverage:paper.coverage}};
    if(paper.paperReading)Object.assign(scopes,paperScopes(paper.id,paper.paperReading));
    const input=await prepareArticle({...articleInput({id:paper.id},paper,scopes),goal},part=>directorAsk('extract',part));
    const result=directorHandoff(await directorAsk('closeRead',{...input,goal}),input);
    articles.push(result);handed.push(result.note);
    if(receipt)receipt.noteCoverage=result.article.coverage+'。'+paper.coverage;
    directory[i]={id:paper.id,title:paper.title,coverage:paper.coverage,registeredNote:result.note,availableScopes:result.article.refs};
  }
  if(directory.length===1&&handed.length===1)
    return {read:{notes:handed,select:[handed[0].id],synthesis:handed[0].claim},reused,coverage,articles};
  const read=await ask({goal,materials:directory,...(reused.length?{reuse:'registeredNote 是已登记版本的阅读判断。numericReview 的 comparisons 为按供读原段复算的数值对照，interpretation=unverified 表示自由文字解读仍待核。需要核实关键结论时选择原文范围。用它参与综合判断和选证，notes 只交付新读材料；全部命中时返回空数组。宿主按原版本装回已登记笔记。'}:{})});
  if ((reused.length||handed.length) && !['blocked','decision'].includes(read.outcome)) {
    const byId=new Map((read.notes || []).map(note=>[note.id,note]));
    for(const note of handed)byId.set(note.id,note);
    for (const match of reused) byId.set(match.id,match.note);
    return {read:{...read,notes:directory.map(paper=>byId.get(paper.id))},reused,coverage,articles};
  }
  return {read,reused,coverage};
}

export function sameReadingMaterial(p,paper){
  return p.id===paper.id&&(p.original||null)===(paper.original||null)&&p.title===paper.title&&p.url===paper.url&&
    p.coverage===paper.coverage&&p.abstract===paper.abstract&&p.sourceKind===paper.sourceKind&&
    JSON.stringify(p.paperReading)===JSON.stringify(paper.paperReading);
}
export function hasRegisteredPaper(run,paper){
  const order=run.database.orders.find(o=>o.id==='K1'&&o.status==='accepted');
  return order?.sourceRefs?.some(p=>sameReadingMaterial(p,paper));
}
