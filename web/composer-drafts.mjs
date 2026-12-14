// One draft per conversation (or per project group before the first send).
// Browser File handles stay in memory. A tab reload restores labels only.
const prefix='yanxu.composer.v1:';
function empty(){return {text:'',files:[],missing:[]};}
function restore(saved){
 const draft=empty();
 if(typeof saved?.text==='string')draft.text=saved.text;
 if(Array.isArray(saved?.missing))draft.missing=saved.missing.filter(name=>typeof name==='string');
 return draft;
}
function filled(draft){return !!(draft.text||draft.files.length||draft.missing.length);}
export function createComposerDrafts({storage,sensitive=()=>false}){
 const records=new Map();
 const get=key=>{
  if(!records.has(key)){
   let stored;
   try{stored=JSON.parse(storage.getItem(prefix+key));}catch{}
   const draft=restore(stored);
   if(stored?.retry)draft.retry=restore(stored.retry);
   records.set(key,draft);
  }
  return records.get(key);
 };
 function serialize({text,files,missing}){
  return {text:sensitive(text)?'':text,missing:[...missing,...files.map(file=>file.name)].filter(name=>!sensitive(name))};
 }
 function save(key,value){
  records.set(key,value);
  try{
   if(!filled(value)&&!value.retry)storage.removeItem(prefix+key);
   else storage.setItem(prefix+key,JSON.stringify({...serialize(value),retry:value.retry&&serialize(value.retry)}));
  }catch{
   // A stale value is worse than a memory-only draft if storage ran out.
   try{storage.removeItem(prefix+key);}catch{}
  }
 }
 function change(key,fields){save(key,{...get(key),...fields});}
 function move(from,to){
  if(from===to)return;
  save(to,get(from));save(from,empty());
 }
 // Removing a group rehomes its unsent draft, including attachments awaiting reselection.
 function pending(key){
  const {retry,...active}=get(key);
  return [active,retry].filter(item=>item&&filled(item));
 }
 function canDetach(from,to){return pending(to).length+pending(from).length<=2;}
 function detach(from,to){
  const incoming=pending(from);
  if(!incoming.length||!canDetach(from,to))return;
  const [active,retry]=[...pending(to),...incoming];
  save(to,{...active,retry});save(from,empty());
 }
 function take(key){
  const draft=get(key);
  if(draft.missing.length)throw Error('请重新选择标记的附件，或移除后再发送。');
  save(key,empty());
  return draft;
 }
 function recover(key,failed){
  const next=get(key);
  if(!filled(next))save(key,failed);
  else save(key,{...next,retry:{...failed,retry:undefined}});
 }
 function swap(key){
  const {retry,...active}=get(key);
  if(retry)save(key,{...retry,retry:filled(active)?active:undefined});
 }
 return {get,change,move,take,recover,swap,canDetach,detach};
}
