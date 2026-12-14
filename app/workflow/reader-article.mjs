import {validateUnits} from './question-units.mjs';
import {checkNumericClaims,numericReview,sourceComparisons} from './numeric-evidence.mjs';
import {roles} from './roles.mjs';

// Each input range retains the same key the project will expose after registration.
export function articleInput(note,source,scopes){
 const all=Object.entries(scopes).filter(([key])=>key!=='reading_note');
 const evidence=all.map(([key,s])=>({key,location:[s.heading,s.anchor].filter(Boolean).join(' · ')||s.coverage,text:s.body}));
 return {...note,title:source.title,source:source.url,coverage:source.coverage,evidence,sourceComparisons:sourceComparisons(evidence),
  coverageType:all.some(([key])=>key.startsWith('passage_')||key==='method')?'原文与定向材料解读':'摘要或所供材料导读',
  suppliedRanges:evidence.length,totalRanges:all.length};
}

export function checkClassification(entry){
 if(typeof entry?.kind!=='string'||!entry.kind.trim())throw Error('缺少分类');
 if(!Array.isArray(entry.tags)||!entry.tags.length||entry.tags.some(tag=>typeof tag!=='string'||!tag.trim())){
  throw Error('缺少检索词，标签须为非空文本');
 }
}

export function checkedFindings(reply,evidence){
 const map=new Map(evidence.map(row=>[row.key,row]));
 if(!Array.isArray(reply?.findings)||!reply.findings.length||reply.findings.length>12)throw Error('分段阅读需要 1 至 12 条发现，实收 '+(reply?.findings?.length??0)+' 条');
 return reply.findings.map(row=>{
  const original=map.get(row?.key);
  if(!original||typeof row.text!=='string'||!row.text.trim()||row.text.length>800)throw Error('逐段阅读回单的定位或内容无效');
  return {key:row.key,location:original.location,text:row.text};
 });
}

// For long documents read every supplied passage before composing the article.
// The final writer sees bounded findings, each tied to the original scope.
export async function prepareArticle(input,extract){
 if(!input.evidence.length)throw Error(input.id+' 缺少可定位的原文或摘要，须先补材料');
 if(input.evidence.reduce((n,e)=>n+e.text.length,0)<=80000)return input;
 const findings=[];
 let batch=[],size=0;
 async function digest(){
  if(!batch.length)return;
  const reply=await extract({id:input.id,title:input.title,...(input.goal?{goal:input.goal}:{}),evidence:batch});
  findings.push(...checkedFindings(reply,batch));
  batch=[];size=0;
 }
 for(const row of input.evidence){
  for(let offset=0;offset<row.text.length;offset+=32000){
   const text=row.text.slice(offset,offset+32000);
   if(size+text.length>32000)await digest();
   batch.push({...row,text});size+=text.length;
  }
 }
 await digest();
 return {...input,evidence:findings,readingMode:'逐段回读后的证据摘记，各条定位仍指向原件。'};
}

export function readerArticle(result,input,author='知识主管'){
 const article=result?.article;
 if(!article||typeof article.title!=='string'||!article.title.trim()||typeof article.body!=='string'||!article.body.trim())
  throw Error(author+'未交付 '+input.id+' 的读者笔记');
 const keys=new Set(input.evidence.map(r=>r.key));
 const refs=[...new Set([...article.body.matchAll(/\[\[([^\]\n]*)\]\]/g)].map(m=>m[1]))];
 const invalid=refs.filter(ref=>!keys.has(ref));
 if(!refs.length||invalid.length){
  const error=Error(input.id+' 的读者笔记须引用实际供读的证据范围。'+
   (invalid.length?'正文有 '+invalid.length+' 个无效引用标记。':'正文缺少双括号引用。'));
  // Send bounded diagnostics to the same reader only. Keep model text out of the saved queue error.
  error.invalidMarkers=invalid.slice(0,8).map(ref=>'[['+ref.slice(0,96)+']]');
  throw error;
 }
 if(input.correctionReview?.articleAffected?.some(key=>!refs.includes(key)))throw Error(input.id+' 的修订笔记须标出原稿受勘误影响的证据段。');
 const review=numericReview(input.sourceComparisons,refs);
 checkNumericClaims([article.title,article.body],review.comparisons);
 return {kind:'knowledge-reader-article',author,title:article.title.trim(),body:article.body.trim(),refs,numericReview:review,
  coverage:input.coverageType+' · 供读 '+input.suppliedRanges+'/'+input.totalRanges+' 段'};
}
export function managedArticle(node){
 return node?.humanAnnotations?.find(row=>row?.kind==='knowledge-reader-article');
}

export function reviewedQuestions(answer,input){
 const units=validateUnits(answer.units,input.evidence.map(e=>e.key),input.sourceComparisons);
 if(input.reviewQuestions&&(units.length!==input.reviewQuestions.length||input.reviewQuestions.some(
  q=>!units.some(u=>u.question===q.question&&u.refs.some(key=>q.affected.includes(key)))))){
  throw Error('请逐一按原问题复核，并引用该问题受勘误影响的原段。');
 }
 return units;
}

export async function authorKnowledge(input,invoke,savedArticle,savedUnits){
 const ask=async(task,payload)=>(await invoke({role:'knowledge',task:roles.knowledge[task],input:payload})).data;
 const review=input.correctionReview;
 const partialInput=async refs=>{
  const evidence=input.evidence.filter(e=>refs.has(e.key));
  return prepareArticle({...input,evidence,suppliedRanges:evidence.length,
   sourceComparisons:sourceComparisons(evidence)},part=>ask('extract',part));
 };
 if(review?.questions.length){
  const partial=await partialInput(new Set(review.questions.flatMap(q=>q.refs)));
  const payload={...partial,reviewQuestions:review.questions};
  const answer=await ask('fillUnits',payload);
  const replacements=reviewedQuestions(answer,payload);
  savedUnits=[...(savedUnits||[]).filter(u=>!review.questions.some(q=>q.question===u.question)),...replacements];
 }
 if(savedArticle&&savedUnits?.length)return {article:savedArticle,units:savedUnits};
 if(savedArticle||savedUnits?.length){
  if(savedArticle){
   const partial=await partialInput(new Set(savedArticle.refs));
   const answer=await ask('fillUnits',{...partial,article:savedArticle});
   return {article:savedArticle,units:validateUnits(answer.units,partial.evidence.map(e=>e.key),partial.sourceComparisons)};
  }
  const refs=[...new Set([...savedUnits.flatMap(u=>u.refs),...(review?.articleRefs||[])])];
  const partial=await partialInput(new Set(refs));
  const answer=await ask('fillArticle',{...partial,units:savedUnits});
  return {article:readerArticle(answer,partial),units:savedUnits,articleRanges:refs};
 }
 const prepared=await prepareArticle(input,part=>ask('extract',part));
 const answer=await ask('index',{notes:[prepared]});
 if(answer.entries?.length!==1||answer.entries[0]?.id!==prepared.id)throw Error('知识主管的回单与论文身份不符');
 return {article:readerArticle(answer.entries[0],prepared),units:validateUnits(answer.entries[0].units,prepared.evidence.map(e=>e.key),prepared.sourceComparisons)};
}

// Old accepted receipts can be reused without repeating classification or the director's reading.
export async function completeReaderNotes(cp,paperIds,invoke,existing=[]){
 const order=cp.database.orders.find(o=>o.id==='K1'&&o.status==='accepted');
 let changed=false;
 for(const entry of order?.report?.materials||[]){
  if(!paperIds.includes(entry.id))continue;
  const node=cp.database.knowledge.find(n=>n.id===entry.id&&n.revision===entry.revision);
  if(!node)continue;
  const origin=entry.reusedFrom||{id:entry.id,revision:entry.revision,run:cp.runId||cp.audit?.[0]?.at};
  const cached=existing.find(e=>e.origin.run===origin.run&&e.origin.id===origin.id&&e.origin.revision===origin.revision);
  const source=order.sourceRefs.find(p=>p.id===entry.id);
  const review=cached?.correctionReview;
  if(managedArticle(node)&&node.questionUnits?.length&&!review)continue;
  const saved=review?cached.article:managedArticle(node)||cached?.article;
  const units=review?cached.node.questionUnits:node.questionUnits?.length?node.questionUnits:cached?.node?.questionUnits;
  const input={...articleInput({id:node.id,claim:node.claim,limit:node.limit},source,node.scopes||{}),correctionReview:review};
  const fresh=await authorKnowledge(input,invoke,saved,units);
  node.humanAnnotations=[fresh.article,...(node.humanAnnotations||[]).filter(a=>a.kind!=='knowledge-reader-article')];
  node.questionUnits=fresh.units;changed=true;
 }
 return changed;
}

export function directorHandoff(reply,input){
 if(reply?.id!==input.id||!reply.claim?.trim()||!reply.limit?.trim())throw Error('精读交付缺少本篇身份、判断或边界');
 checkNumericClaims([reply.claim,reply.limit],input.sourceComparisons);
 return {id:input.id,note:{id:input.id,claim:reply.claim,limit:reply.limit,numericReview:numericReview(input.sourceComparisons)},
  article:readerArticle(reply,input,'科研负责人'),units:validateUnits(reply.units,input.evidence.map(e=>e.key),input.sourceComparisons)};
}
