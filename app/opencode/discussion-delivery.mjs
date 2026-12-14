import {checkAnswerCitations} from './answer-citations.mjs';

const paperRef=ref=>/^(?:X:(?:read|library)\/|L\d+:[^@/]+@\d+\/)/u.test(ref);
const readingTools=new Set(['project_state','lookup','search_papers','read_paper','read_paper_figure',
 'list_saved_evidence','read_evidence','search_discussion','queue_papers','describe_tool']);

// A bad reference in a literature overview need not discard independent,
// supported findings. No new inference, substitute source or model call here.
// Null sends unattributed answers and operational turns to the regular review.
export function deliverDiscussion(input,log=[]){
 const checked=checkAnswerCitations(input);
 if(!checked.problem)return checked;
 const sources=[...input.supplied,...checked.rechecked];
 const readingOnly=log.every(entry=>{
  const name=entry.split(' · ')[0];
  if(name==='record_direction')return ['discuss','prepare'].includes(input.checkpoint.researchDirection?.mode);
  return readingTools.has(name);
 });
 if(!readingOnly||!sources.length||!sources.every(paperRef)||!checked.cited.length)return null;
 const inspect=answer=>checkAnswerCitations({...input,answer,policy:{requireEvidence:false}});
 const parts=checked.answer.split(/(\n[ \t]*\n+|\n(?=[ \t]*(?:[-*+] |\d+[.)] |#|>)))/u);
 const kept=parts.map(part=>{
  if(!part.includes('[')||!inspect(part).problem)return part;
  const lines=part.split('\n');
  if(lines.length>2&&/^\s*\|/.test(lines[0])&&/^\s*\|[\s:|-]+$/.test(lines[1])&&
     !inspect(lines[0]).problem){
   const rows=lines.slice(2).filter(line=>!inspect(line).problem);
   return rows.length?[lines[0],lines[1],...rows].join('\n'):'';
  }
  // A single newline can separate two independently attributed claims.
  // Never transfer a broken trailing citation to the preceding text.
  return lines.filter(line=>{
   if(!line.includes('['))return false;
   const block=inspect(line);
   return !block.problem&&block.cited.length;
  }).join('\n');
 }).join('').trim();
 if(!kept)return null;
 const result=checkAnswerCitations({...input,answer:kept});
 if(result.problem||!result.cited.length||!result.cited.every(paperRef))return null;
 return {...result,problem:checked.problem,provisional:true,
  answer:result.answer+'\n\n另有部分论据还没核实，暂不据此下结论。'};
}
