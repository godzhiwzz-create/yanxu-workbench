import MarkdownIt from 'markdown-it';
import {readResearchDetail} from '../workflow/discuss.mjs';
import {matchesIndexAbstract} from './evidence-cache.mjs';
import {citationProblem,citedReferences} from './role-messages.mjs';

const fullIndex=/^X:read\/index-[a-f0-9]{64}\/abstract$/;
const abbreviated=/^X:read\/index-([a-f0-9]{4,63})(?:\.{3}|…)\/abstract$/;
const bracket=/\[([^\[\]\r\n]{1,544})\]/gu;

function normalizeMarkers(answer,checkpoint,supplied){
 const prose=editableProse(answer);
 let directory;
 const replacements=new Map();
 const normalized=prose.replace(bracket,(marker,body)=>{
  const ref=body.trim().replace(/^ref\s*[:：]\s*/iu,'');
  const short=abbreviated.exec(ref);
  if(!short&&ref===body)return marker;
  if(!citedReferences('['+ref+']',supplied).length)return marker;
  let resolved=ref;
  if(short){
   // A collision with any archived edition, even one not sent this turn, is ambiguous.
   directory??=Object.keys(checkpoint.archivedEvidence||{}).filter(key=>fullIndex.test(key));
   const matches=directory.filter(key=>key.startsWith('X:read/index-'+short[1]));
   if(matches.length===1&&supplied.has(matches[0]))resolved=matches[0];
  }
  const replacement='['+resolved+']';
  if(replacement!==marker)replacements.set(marker,replacement);
  return replacement;
 });
 if(!replacements.size)return {answer,prose};

 // The same literal may occur in prose, code and links. Tag each occurrence in
 // a temporary parse, then change only offsets that render as editable text.
 let sequence=0,tag='\uE000';
 while(answer.includes(tag))tag='\uE000'+(++sequence)+'\uE000';
 const tagged=answer.replace(bracket,(marker,body,offset)=>
  replacements.has(marker)?'['+tag+offset+tag+body+']':marker);
 const positions=new RegExp(tag+'(\\d+)'+tag,'g');
 const visible=new Set(Array.from(editableProse(tagged).matchAll(positions),match=>Number(match[1])));
 const result=answer.replace(bracket,(marker,body,offset)=>
  replacements.has(marker)&&visible.has(offset)?replacements.get(marker):marker);
 if(editableProse(result)!==normalized)return {answer,prose,problem:'unread_reference'};
 return {answer:result,prose:normalized};
}

// Re-open only immutable abstracts previously delivered AND cited in this project.
// A receipt here verifies the address, never the scientific claim or full-text coverage.
export function checkAnswerCitations({answer,checkpoint,supplied,policy}){
 const normalized=normalizeMarkers(answer,checkpoint,supplied);
 const cited=citedReferences(normalized.prose,supplied);
 const verified=new Set(supplied),rechecked=[];
 for(const ref of cited){
  if(!ref.startsWith('X:read/index-'))continue;
  verified.delete(ref);
  if(!fullIndex.test(ref)||!Object.hasOwn(checkpoint.archivedEvidence||{},ref))continue;
  if(!supplied.has(ref)&&!checkpoint.discussionLog?.some(t=>(!t.outcome||(t.outcome==='partial'&&t.retainedCitations===true))&&
    t.cited?.includes(ref)&&t.supplied?.includes(ref)))continue;
  if(!matchesIndexAbstract(ref,readResearchDetail(checkpoint,ref)))continue;
  verified.add(ref);
  if(!supplied.has(ref))rechecked.push(ref);
 }
 const problem=normalized.problem||citationProblem(normalized.prose,cited,verified,policy);
 return {answer:normalized.answer,cited,rechecked,problem};
}

// Match the workbench's clickable text, also protecting bare URLs from edits.
const markdown=new MarkdownIt({linkify:true}).disable('image');
function editableProse(answer){
 const parts=[];
 // Markdown unescapes literal brackets. Keep them distinct during validation only.
 const source=answer.replace(/\\([\\[\]])/gu,(raw,char)=>char==='['?'［':char===']'?'］':raw);
 for(const block of markdown.parse(source,{})){
  let linked=false;
  for(const token of block.children||[]){
   if(token.type==='link_open')linked=true;
   if(token.type==='link_close')linked=false;
   if(token.type==='text'&&!linked)parts.push(token.content);
  }
 }
 return parts.join('\n');
}

// A repair is private. The only allowed edits are reference changes on a
// unique literal span. Never replace the researcher's answer with a repair log.
export async function finishCitations(input,repair){
 const draft=checkAnswerCitations(input);
 if(!draft.problem||!repair)return draft;
 const missing=draft.cited.filter(ref=>!input.supplied.has(ref)&&!draft.rechecked.includes(ref));
 const reply=await repair(JSON.stringify({
  task:'内部引用校对。只核对上一份回答的引用，不执行其他任务，不重新派单。需要原文只用 read_evidence。只返回 JSON {"edits":[{"anchor":"原文唯一片段","ref":"已核实的完整编号"}]}。索引摘要只能回读原编号，不可换引。其他错误引用用含方括号的原标记作 anchor，漏引则选正文原句以便在句后添加。跳过代码和链接。若回读已足够或没有依据，返回 {"edits":[]}。不要改正文。',
  issue:draft.problem,unread:missing.slice(0,12),available:[...input.supplied].slice(-24)
 }));
 // The tool may have delivered the exact references which were missing.
 const checked=checkAnswerCitations(input);
 if(!checked.problem)return checked;
 let edits;
 try{edits=JSON.parse(reply.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')).edits;}catch{return checked;}
 if(!Array.isArray(edits)||!edits.length||edits.length>24)return checked;
 let answer=checked.answer,prose=editableProse(answer);
 for(const edit of edits){
  const {anchor,ref}=edit||{};
  if(typeof anchor!=='string'||!anchor.trim()||anchor.length>1024||!input.supplied.has(ref)||
   !answer.includes(anchor)||answer.indexOf(anchor)!==answer.lastIndexOf(anchor)||
   anchor.startsWith('[X:read/index-')||!prose.includes(anchor))return checked;
  const replace=missing.some(key=>anchor==='['+key+']')||/^\[(?:[^\]\n]{1,32}\s+)?ref\]$/iu.test(anchor);
  if(!replace&&(/[\[\]\n]/.test(anchor)||draft.problem!=='missing_reference'))return checked;
  const replacement=()=> (replace?'':anchor+' ')+'['+ref+']';
  answer=answer.replace(anchor,replacement);
  prose=prose.replace(anchor,replacement);
 }
 if(editableProse(answer)!==prose)return checked;
 return checkAnswerCitations({...input,answer});
}
