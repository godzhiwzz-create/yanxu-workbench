import {checkNumericClaims,numericReview,reviewedUnit,scopedComparisons} from './numeric-evidence.mjs';

// A unit describes one bounded finding; its refs are keys in the same edition.
export function validateUnits(units,scopeKeys,comparisons=[]){
 const fail=()=>{throw Error('知识单元须逐条给出问题、作者主张、条件、解读、边界和本版有效原文引用');};
 if(!Array.isArray(units)||units.length<1||units.length>6)fail();
 const keys=new Set(scopeKeys),questions=new Set();
 return units.map(unit=>{
  const row={};
  for(const field of ['question','authorClaim','conditions','interpretation','limit']){
   const value=unit?.[field];
   if(typeof value!=='string'||!value.trim()||value.length>(field==='question'?180:480))fail();
   row[field]=value.trim();
  }
  if(questions.has(row.question))fail();questions.add(row.question);
  if(!Array.isArray(unit.refs)||!unit.refs.length||unit.refs.length>6||
     unit.refs.some(key=>key==='reading_note'||!keys.has(key)))fail();
  const review=numericReview(comparisons,unit.refs);
  checkNumericClaims([row.authorClaim,row.interpretation],review.comparisons);
  return {...row,refs:[...new Set(unit.refs)],numericReview:review};
 });
}

const normalize=s=>s.normalize('NFKC').toLowerCase();
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const stop=new Set(['的','了','和','在','是','与','有','吗','能','为什么','是否','什么','怎么','如何','the','is','of','and','what','does']);
function tokens(text){
 return [...new Set([...segmenter.segment(normalize(text))].filter(t=>t.isWordLike&&!stop.has(t.segment)).map(t=>t.segment))];
}
export function rankUnits(query,editions){
 const words=tokens(query);if(!words.length)return [];
 const hits=[];
 for(const {ref,title,units,scopes} of editions){
  for(const unit of units||[]){
   const q=normalize(unit.question),detail=normalize([unit.authorClaim,unit.conditions,unit.interpretation,unit.limit].join(' '));
   let score=0;
   for(const word of words)score+=q.includes(word)?4:detail.includes(word)?2:0;
   if(!score)continue;
   for(const word of words)if(normalize(title).includes(word))score++;
   hits.push({score,ref,title,unit,scopes});
  }
 }
 return hits.sort((a,b)=>b.score-a.score);
}
export function unitSummaries(hits){
 return hits.map(({ref,title,unit,scopes})=>{
  const reading=scopes?reviewedUnit(unit,scopedComparisons(scopes)):unit;
  return {edition:ref,title,...reading,numericReview:reading.numericReview||numericReview(),refs:unit.refs.map(key=>ref+'/'+key)};
 });
}

// Discussion needs a short, high-scoring preview. The directory paginates every match.
export function matchUnits(query,editions,limit=3){
 const hits=rankUnits(query,editions);
 return unitSummaries(hits.slice(0,limit).filter(hit=>hit.score>=hits[0].score/2));
}
