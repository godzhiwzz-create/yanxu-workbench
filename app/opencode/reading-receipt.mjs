import {roles} from '../workflow/roles.mjs';
import {checkReading} from '../workflow/engine.mjs';
import {checkClassification,checkedFindings,readerArticle,directorHandoff,reviewedQuestions} from '../workflow/reader-article.mjs';
import {validateUnits} from '../workflow/question-units.mjs';

function articleExpectation(input){
 const evidenceKeys=[...new Set(input.evidence.map(row=>row.key))];
 return {id:input.id,evidenceKeys,bodyExample:evidenceKeys.slice(0,2).map(key=>'[['+key+']]').join(''),
  citationRule:'article.body 至少引用一段。每对双括号内只写一个本篇 evidenceKeys 中的原键。论文 ID、占位符和其他段号都不能放进双括号。按实际依据选段，示例只说明格式。若需交付 units，refs 逐项写原键，不带括号。'};
}

export function readingContract(task,input){
 if(task===roles.knowledge.fillUnits)return {label:'补知识单元',check:data=>reviewedQuestions(data,input)};
 if(task===roles.knowledge.fillArticle)return {label:'补读者笔记',expect:articleExpectation(input),check:data=>readerArticle(data,input)};
 if(task===roles.director.closeRead)return {label:'论文精读',expect:articleExpectation(input),check:data=>directorHandoff(data,input)};
 if(task===roles.knowledge.catalogHandoff)return {label:'读本归类',expect:{entryIds:input.notes.map(n=>n.id)},check:data=>{
  if(!Array.isArray(data.entries)||data.entries.length!==input.notes.length||input.notes.some(n=>!data.entries.some(e=>e?.id===n.id)))throw Error('需按本单身份交付分类与标签');
  data.entries.forEach(checkClassification);
 }};
 if(task===roles.director.read){
  const ids=input.materials.filter(p=>!p.registeredNote).map(p=>p.id);
  return {label:'论文初读',expect:{requiredNoteIds:ids},check:data=>checkReading(data,input.materials)};
 }
 if(task===roles.knowledge.extract)return {label:'分段精读',expect:{minFindings:1,maxFindings:12},check:data=>checkedFindings(data,input.evidence)};
 if(task===roles.knowledge.index)return {label:'知识登记',expect:{entryIds:input.notes.map(n=>n.id),articles:input.notes.map(articleExpectation)},check:data=>{
  if(!Array.isArray(data.entries)||data.entries.length!==input.notes.length)throw Error('应交 '+input.notes.length+' 条登记，实收 '+(data.entries?.length??0)+' 条');
  for(const n of input.notes){
   const entry=data.entries.find(e=>e?.id===n.id);
   if(!entry)throw Error('缺少登记 '+n.id);
   checkClassification(entry);readerArticle(entry,n);validateUnits(entry.units,n.evidence.map(e=>e.key),n.sourceComparisons);
  }
 }};
}

// Only a malformed receipt gets a repair turn. Connection and authentication errors propagate.
export async function requestReceipt(send,text,contract){
 let instruction=text;
 let inputTokens=0,outputTokens=0;
 for(let attempt=0;;attempt++){
  const out=await send(instruction);
  inputTokens+=out.tokens.input||0;outputTokens+=out.tokens.output||0;
  try{
   let data;
   try{data=JSON.parse(out.answer.replace(/^\s*```(?:json)?\s*/i,'').replace(/\s*```\s*$/,''));}catch{throw Error('回单需要一个有效 JSON 对象');}
   if(!['blocked','decision'].includes(data?.outcome))contract?.check(data);
   return {data,sessionID:out.sessionID,usage:{prompt_tokens:inputTokens,completion_tokens:outputTokens}};
  }catch(e){
   if(!contract||attempt)throw Error((contract?.label||'岗位')+'回单未通过：'+e.message);
   instruction=JSON.stringify({task:'修正本工单的完整回单，沿用刚才供读的材料。仅返回 JSON。',error:e.message,expected:contract.expect,
    ...(e.invalidMarkers?{invalidMarkers:e.invalidMarkers,repair:'保留已核实的引用，逐项核对错误标记。论文 ID 用普通文本，删去占位符。缺少依据的主张标为待核，禁止随意换成其他段号。'}:{})});
  }
 }
}
