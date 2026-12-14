// A discussion index and a director's judgement are different kinds of memory.
// Only the source project's execution records can authorize work or prove a measurement.
const clip=(value,n)=>typeof value!=='string'?'':value.length>n?value.slice(0,n-1)+'…':value;
const researcher=t=>!t.actor||t.actor==='researcher';
const idAt=(t,i)=>t.id||'Q'+(i+1);
const records=cp=>(cp.researchNotes||[]).map(ref=>cp.archivedEvidence?.[ref]).filter(Boolean);
const inherited=cp=>(cp.continuation?.refs||[]).map(ref=>cp.archivedEvidence?.[ref]).filter(Boolean);
const digestOf=note=>note&&({
 ref:note.ref,judgement:clip(note.data.judgement,260),counterevidence:clip(note.data.counterevidence,180),
 next:clip(note.data.next,180),evidence:(note.data.evidence||[]).slice(0,4)
});
function selectTurns(cp,limit){
 const log=cp.discussionLog||[],turns=[];
 for(let i=log.length-1;i>=0&&turns.length<limit-1;i--){
  const t=log[i];
  if(researcher(t))turns.unshift({...t,id:idAt(t,i)});
 }
 const first=log.findIndex(researcher);
 if(first>=0&&idAt(log[first],first)!==turns[0]?.id)turns.unshift({...log[first],id:idAt(log[first],first)});
 return turns;
}

export function recentDiscussion(cp,{system=false}={}){
 const recent=[];
 let users=0,includeSystem=system;
 const log=cp.discussionLog||[];
 for(let i=log.length-1;i>=0&&(users<2||includeSystem);i--){
  const t=log[i];
  if(researcher(t)&&users<2){recent.unshift(t);users++;}
  else if(includeSystem&&t.actor==='system'){recent.unshift(t);includeSystem=false;}
 }
 return recent;
}

export function memoryPreview(cp,{resume=true}={}){
 const previous=cp.continuation;
 const notes=cp.researchNotes||[];
 const latest=cp.archivedEvidence?.[notes.at(-1)];
 const turns=resume?selectTurns(cp,10):[];
 if(!turns.length&&(!previous||!resume)&&!latest)return;
 return {
  ...(previous&&resume?{priorDiscussion:{
   goal:clip(previous.goal,200),direction:clip(previous.direction,240),
   latest:previous.latest,questions:inherited(cp).map(({ref,data})=>({ref,question:clip(data.question,110)}))
  }}:{}),
  ...(latest?{latest:digestOf(latest),noteCount:notes.length}:{}),
  ...(turns.length?{researcherIndex:turns.map(t=>({id:t.id,question:clip(t.question,140),...(t.outcome?{outcome:t.outcome}:{})}))}:{}),
  instruction:'仅供追溯，不代表授权或实测证据。需要时按引用回读旧问题和阶段判断。'
 };
}

// A fork copies a bounded, immutable set of discussion excerpts. It never follows
// live pointers back into another project's state or imports its execution authority.
export function continuationSnapshot(source){
 const {cp}=source;
 const items=selectTurns(cp,8).map(t=>{
  const ref='X:prior/'+source.id+'/'+t.id;
  return {ref,kind:'discussion',origin:{project:source.id,turn:t.id},data:{
   title:'接续讨论 '+t.id,question:clip(t.question,4000),answer:clip(t.answer,2400),
   truncated:t.answer?.length>2400,cited:(t.cited||[]).slice(0,8),outcome:t.outcome
  }};
 });
 const excerpts=[...inherited(cp),...items].slice(-8);
 const note=cp.archivedEvidence?.[cp.researchNotes?.at(-1)];
 const latest=note?{
  ref:'X:prior/'+source.id+'/note-'+note.origin.turn,kind:'research-note',
  origin:{project:source.id,turn:note.origin.turn,sourceRef:note.ref},data:note.data
 }:cp.archivedEvidence?.[cp.continuation?.latest?.ref];
 const archivedEvidence=structuredClone(Object.fromEntries([...excerpts,...(latest?[latest]:[])].map(item=>[item.ref,item])));
 // Q1, E1 and W1 are local names. Expose a usable link only when we have
 // copied that exact record, never resolve a prior citation against the fork.
 for(const entry of Object.values(archivedEvidence)){
  const {origin,data}=entry,key=entry.kind==='research-note'?'evidence':'cited';
  const originals=origin.sourceRefs||data[key]||[];
  origin.sourceRefs=originals;
  const resolve=ref=>{
   const prior=/^X:discussion\/(Q[1-9]\d*)$/.test(ref)?'X:prior/'+origin.project+'/'+ref.slice('X:discussion/'.length):ref;
   return Object.hasOwn(archivedEvidence,prior)?prior:null;
  };
  data[key]=originals.map(resolve).filter(Boolean);
  for(const field of ['answer','judgement','counterevidence','next']){
   if(typeof data[field]!=='string')continue;
   data[field]=data[field].replace(/\[([^\]\n]{1,512})\]/g,(label,ref)=>{
    if(!originals.includes(ref)&&!ref.startsWith('X:prior/'))return label;
    const address=resolve(ref);
    return address?'['+address+']':'（原会话引用 '+ref+'）';
   });
  }
 }
 const continuation={project:source.id,serial:source.serial,goal:clip(source.goal,400),
  direction:clip(cp.researchDirection?.direction,400)||cp.continuation?.direction,
  ...(latest?{latest:digestOf(archivedEvidence[latest.ref])}:{}),refs:excerpts.map(item=>item.ref)};
 return {continuation,archivedEvidence};
}

export function searchDiscussion(cp,{query='',offset=0,scope='all'}={}){
 const terms=query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
 const results=[];
 function add(ref,id,actor,question='',answer=''){
  const body=[id,question,answer].join(' ').toLowerCase();
  if(!terms.every(term=>/^q\d+$/.test(term)?term===id.toLowerCase():body.includes(term)))return;
  results.push({ref,actor,question:clip(question,160),preview:clip(answer,160)});
 }
 if(scope==='all'||scope==='current'){
  const turns=cp.discussionLog||[];
  for(let i=turns.length-1;i>=0;i--){
   const t=turns[i],id=idAt(t,i);
   add('X:discussion/'+id,id,t.actor||'researcher',t.question,t.answer);
  }
 }
 if(scope==='all'||scope==='notes')for(const {ref,data,origin} of records(cp).reverse()){
  add(ref,origin.turn,'director',data.judgement,[data.counterevidence,data.next].join(' '));
 }
 if(scope==='all'||scope==='prior'){
  const note=cp.archivedEvidence?.[cp.continuation?.latest?.ref];
  if(note)add(note.ref,note.origin.turn,'prior',note.data.judgement,[note.data.counterevidence,note.data.next].join(' '));
  for(const {ref,origin,data} of inherited(cp).reverse())add(ref,origin.turn,'prior',data.question,data.answer);
 }
 return {items:results.slice(offset,offset+8),nextOffset:offset+8<results.length?offset+8:null};
}
