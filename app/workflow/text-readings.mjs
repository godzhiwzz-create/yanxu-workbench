// Units are UTF-16 offsets into the supplied text, matching String.slice(start,end).
export const textKind='使用者提供的阅读文本';
export const maxPassagesPerCall=6;
const width=1200;
const numberName=n=>'passage_'+String(n).padStart(3,'0');
const codeUnitBoundary=(text,end)=>end>0 && end<text.length && /[\uD800-\uDBFF]/u.test(text[end-1])?end-1:end;
const lineBreaks=text=>(text.match(/\n/g)||[]).length;

function sections(body){
 const headings=[...body.matchAll(/^ {0,3}#{1,6}\s+([^\r\n]+)/gm)].map(m=>({start:m.index,title:m[1].trim().slice(0,72)}));
 const result=[];
 let start=0,line=1,heading='',cursor=0;
 while(start<body.length){
  while(cursor<headings.length && headings[cursor].start<=start)heading=headings[cursor++].title;
  const sectionEnd=headings[cursor]?.start??body.length;
  let end=Math.min(sectionEnd,start+width);
  if(end<sectionEnd){
   const window=body.slice(start,end);
   const lastBreak=Math.max(window.lastIndexOf('\n\n'),window.lastIndexOf('\r\n\r\n'));
   const soft=lastBreak>width/3?lastBreak+1:Math.max(window.lastIndexOf('\n'),window.lastIndexOf(' '))+1;
   if(soft>width/3)end=start+soft;
   end=codeUnitBoundary(body,end);
  }
  const text=body.slice(start,end);
  result.push({name:numberName(result.length+1),start,end,line,heading});
  line+=lineBreaks(text);start=end;
 }
 return result;
}
function preview(text,limit){return text.slice(0,codeUnitBoundary(text,Math.min(limit,text.length)));}
function relevance(chunk,tokens,body){
 const heading=chunk.heading.toLowerCase(),passage=body.slice(chunk.start,chunk.end).toLowerCase();
 return tokens.reduce((score,t)=>score+(heading.includes(t)?4:0)+(passage.includes(t)?1:0),0);
}
export async function readingDocument(paper){
 if(![textKind,'PDF 原文文本'].includes(paper.sourceKind))return null;
 const bytes=new TextEncoder().encode(paper.abstract),sum=await crypto.subtle.digest('SHA-256',bytes);
 const sha256=Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('');
 return {sha256,chars:paper.abstract.length,coverage:paper.coverage,sections:sections(paper.abstract)};
}
export function citedPages(question=''){
 const digits='零一二三四五六七八九';
 const pages=new Set();
 for(const match of question.matchAll(/第\s*(\d+|[零一二三四五六七八九十]+)\s*页|\b(?:pages?|p\.)\s*(\d+)\b/giu)){
  const value=match[1]||match[2];
  if(/^\d+$/.test(value))pages.add(Number(value));
  else if(value.length===1&&digits.includes(value))pages.add(digits.indexOf(value));
  else{
   const parts=/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(value);
   if(parts)pages.add(10*(digits.indexOf(parts[1])||1)+digits.indexOf(parts[2]));
  }
 }
 return [...pages];
}
export function readingPreview(paper,doc,index,count,goal){
 const allocation=(total,max)=>Math.min(max,Math.floor(total/count)+(index<total%count?1:0));
 const pages=new Set(citedPages(goal));
 const target=paper.sourceKind==='PDF 原文文本' ? doc.sections.filter(c=>pages.has(Number(c.heading.match(/^PDF 第 (\d+) 页$/u)?.[1]))) : [];
 const targeted=target.length>0;
 const content=targeted?target.map(c=>paper.abstract.slice(c.start,c.end)).join(''):paper.abstract;
 const excerpt=preview(content,allocation(6000,targeted?4800:720));
 const slots=allocation(48,10);
 const tokens=[...new Set(goal.toLowerCase().match(/[a-z0-9]{2,}|[\u3400-\u9fff]{2}/gu)||[])].slice(0,64);
 const ranked=doc.sections.map((c,i)=>({c,i,score:relevance(c,tokens,paper.abstract)+(target.includes(c)?1000:0)}));
 const matched=ranked.filter(r=>r.score>0).sort((a,b)=>b.score-a.score||a.i-b.i).slice(0,slots);
 const remaining=ranked.filter(r=>!matched.includes(r)),available=Math.min(slots-matched.length,remaining.length);
 const candidates=[...matched];
 for(let i=0;i<available;i++)candidates.push(remaining[Math.floor(i*(remaining.length-1)/Math.max(available-1,1))]);
 candidates.sort((a,b)=>a.i-b.i);
 const directory=candidates.map(({c})=>({name:c.name,heading:c.heading||'正文',start:c.start,end:c.end,line:c.line}));
 const coverage=targeted?'按指定页初读 '+[...new Set(target.map(c=>c.heading))].join('、')+'，实收该范围前 '+excerpt.length+' / '+content.length+' 字符；其余分段可点名回读。':excerpt.length===doc.chars?'本次收到的文本已全部进入初读输入。':
  '初读仅提供开头 '+excerpt.length+' / '+doc.chars+' 个 UTF-16 字符及分段目录；其余正文须点名回读。';
 return {id:paper.id,preview:excerpt,coverage,sourceCoverage:paper.coverage,chars:doc.chars,scopeCount:doc.sections.length,
  scopeNames:directory.map(s=>s.name),directory,sha256:doc.sha256};
}
export function storedPassages(paper,receipt,index,ranges=sections(paper.abstract)){
 const body=paper.abstract;
 return Object.fromEntries(ranges.map(({name,start,end,line,heading})=>[name,{
  body:body.slice(start,end),sourceKind:paper.sourceKind,sourceRef:'K1#/sourceRefs/'+index+'/abstract#chars='+start+':'+end,
  anchor:'第 '+line+' 行起，UTF-16 ['+start+', '+end+')',start,end,heading:heading||'正文',versionLabel:'SHA-256 '+receipt.sha256,
  coverage:paper.coverage,limit:'本范围仅覆盖所标原文位置。'
 }]));
}
export function validPassage(name,count){
 if(typeof name!=='string'||!/^passage_[0-9]{3,}$/u.test(name))return false;
 const n=Number(name.slice(8));
 return Number.isSafeInteger(n) && n>=1 && n<=count && name===numberName(n);
}
