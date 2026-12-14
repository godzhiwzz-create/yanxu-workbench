import {serviceKey} from './model-connections.mjs';

// Keep account labels stable when an earlier connection disappears. Migrate old rows in list order.
function connectionNumber(rows,entry,stored){
 const key=serviceKey(entry);
 let highest=0,taken=false;
 for(const row of rows){
  if(row.provider!==entry.provider)continue;
  if(serviceKey(row)===key)return row.connectionNumber;
  highest=Math.max(highest,row.connectionNumber);
  if(stored===row.connectionNumber)taken=true;
 }
 return Number.isSafeInteger(stored)&&stored>0&&stored<1e9&&!taken?stored:highest+1;
}

// Connection metadata may survive a reload. Credentials live only in this page.
export function createModelProfiles(storage,providers,storageKey='yanxu.model-profiles'){
 let rows=[],defaultId=null,recent=[],favorites=[],temporary=false;
 function metadata({provider,base,model,protocol,connectionId}){
  const url=new URL(base);
  if(!Object.hasOwn(providers,provider)||typeof model!=='string'||!model.trim()||
   !['chat-completions','anthropic-messages'].includes(protocol)||url.search||url.hash||url.username||url.password||
   !(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('模型连接信息无效。');
  if(connectionId!==undefined&&(typeof connectionId!=='string'||!/^[-0-9a-f]{36}$/i.test(connectionId)))throw Error('连接编号无效。');
  return {provider,base:url.href,model:model.trim(),protocol,...(connectionId?{connectionId}:{})};
 }
 function reload(){
  if(temporary)return;
  try{
   const saved=JSON.parse(storage.getItem(storageKey));
   const next=[];
   for(const row of saved?.rows||[]){
    try{
     if(typeof row.id!=='string'||next.some(other=>other.id===row.id))continue;
     const entry={id:row.id,...metadata(row)};
     next.push({...entry,connectionNumber:connectionNumber(next,entry,row.connectionNumber)});
    }catch{}
   }
   rows=next;
   const ids=new Set(rows.map(row=>row.id));
   const valid=value=>Array.isArray(value)?[...new Set(value.filter(id=>ids.has(id)))]:[];
   recent=valid(saved?.recent).slice(0,5);favorites=valid(saved?.favorites);
   defaultId=rows.some(row=>row.id===saved?.defaultId)?saved.defaultId:rows[0]?.id;
  }catch{temporary=true;}
 }
 reload();
 function update(edit){
  const commit=()=>{reload();return edit();};
  return globalThis.navigator?.locks? navigator.locks.request(storageKey,commit):commit();
 }
 function persist(){try{storage.setItem(storageKey,JSON.stringify({rows,defaultId,recent,favorites}));temporary=false;}catch{temporary=true;}}
 function save(config,{use=false}={}){
  const fields=metadata(config);
  if(config.token&&Object.values(fields).some(value=>value===config.token||(config.token.length>=12&&value.includes(config.token))))
   throw Error('模型名称或地址中含有密钥，请使用单独的密钥输入框。');
  return update(()=>{
   const existing=rows.find(row=>row.connectionId===fields.connectionId&&Object.keys(fields).every(k=>row[k]===fields[k]));
   const id=existing?.id||crypto.randomUUID();
   if(!existing){rows.push({id,...fields,connectionNumber:connectionNumber(rows,fields)});defaultId??=id;}
   if(use)recent=[id,...recent.filter(old=>old!==id)].slice(0,5);
   if(!existing||use)persist();
   return id;
  });
 }
 return {reload,temporary:()=>temporary,list:()=>rows.slice(),defaultProfile:()=>rows.find(row=>row.id===defaultId),save,
  recent:()=>recent.slice(),favorites:()=>favorites.slice(),
  markUsed(id){return update(()=>{if(rows.some(row=>row.id===id)){recent=[id,...recent.filter(old=>old!==id)].slice(0,5);persist();}});},
  toggleFavorite(id){return update(()=>{if(rows.some(row=>row.id===id)){favorites=favorites.includes(id)?favorites.filter(old=>old!==id):[...favorites,id];persist();}});},
  setDefault(id){return update(()=>{if(rows.some(row=>row.id===id)){defaultId=id;persist();}});},
  removeService(matches){return update(()=>{
   rows=rows.filter(row=>!matches(row));const ids=new Set(rows.map(row=>row.id));
   recent=recent.filter(id=>ids.has(id));favorites=favorites.filter(id=>ids.has(id));
   if(!ids.has(defaultId))defaultId=rows[0]?.id;persist();
  });},
  remove(id){return update(()=>{rows=rows.filter(row=>row.id!==id);recent=recent.filter(old=>old!==id);favorites=favorites.filter(old=>old!==id);if(defaultId===id)defaultId=rows[0]?.id;persist();});}
 };
}
