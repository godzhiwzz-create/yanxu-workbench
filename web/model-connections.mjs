// Connection identity belongs to the UI. The transport receives only a request configuration.
export function serviceKey({provider,base,protocol,connectionId}){
 return JSON.stringify([provider,new URL(base).href,protocol,connectionId||null]);
}
export function modelKey(row){return row&&JSON.stringify([serviceKey(row),row.model]);}
export function serviceAddress(row){
 const url=new URL(row.base);
 return url.host+url.pathname.replace(/\/$/,'');
}
export function serviceTitle(row,presets,rows){
 const name=presets[row.provider].name;
 const number=row.connectionNumber;
 return number&&(number>1||rows.some(item=>item.provider===row.provider&&item.connectionNumber!==number))
  ?name+' · 连接 '+number:name;
}

// Never use a default profile or a credential for another connection as a fallback.
export function createModelConnections(profiles,onChange){
 const keys=new Map(),turns=new Map();
 let active=null,config=null;
 const tokenFor=row=>keys.get(serviceKey(row))?.token;
 const isActive=row=>!!active&&modelKey(row)===modelKey(active);
 const containsSecret=(text,field=false)=>[...keys.values()].some(({token:key})=>key&&(text===key||(!field||key.length>=12)&&text.includes(key)));
 const transport=({base,protocol,provider,model},token)=>({base,protocol,provider,model,token,researchRun:true});
 // Store only the originating profile and an opaque generation, never a second copy of a key.
 function bindTurn(projectId,op){
  if(active)turns.set(op,{projectId,row:active,generation:keys.get(serviceKey(active)).generation});
 }
 function automaticReview({projectId,operation}){
  const bound=turns.get(operation);
  if(!bound||bound.projectId!==projectId)return null;
  const credential=keys.get(serviceKey(bound.row));
  if(credential?.generation!==bound.generation||!profiles.list().some(row=>row.id===bound.row.id))return null;
  return transport(bound.row,credential.token);
 }
 function activate(row,token){
  if(isActive(row)&&config.token===token)return;
  active=row;
  config=transport(row,token);
  onChange(config);
 }
 function prune(){
  const retained=new Set(profiles.list().map(serviceKey));
  for(const key of keys.keys())if(!retained.has(key))keys.delete(key);
  if(active&&!profiles.list().some(isActive)){
   active=null;config=null;onChange(null);
  }
 }
 async function save(fields,{use=true}={}){
  const {token}=fields;
  if(!token)throw Error('请先为选中的连接填写密钥。');
  if([fields.base,fields.model].some(value=>containsSecret(value,true)))throw Error('地址或模型名中包含已配置的密钥。');
  const id=await profiles.save(fields,{use});
  const saved=profiles.list().find(row=>row.id===id);
  if(!saved)throw Error('该连接已被移除，请重新配置。');
  const key=serviceKey(saved);
  if(keys.get(key)?.token!==token)keys.set(key,{token,generation:Symbol()});
  if(use)activate(saved,token);
  else if(active&&key===serviceKey(active))activate(active,token);
  return saved;
 }
 async function select(row){
  const token=tokenFor(row);
  if(!token)return false;
  await save({...row,token});
  return true;
 }
 return {save,select,tokenFor,bindTurn,automaticReview,isActive,containsSecret,prune,current:()=>active};
}

// Once-only access is bound to both the conversation and its selected connection.
// A lost acknowledgement can still mean acceptance. Never replay that grant.
export async function admitWithReview(send,payload,permissions,connection){
 const {id,action}=payload;
 if(action!=='talk'||!connection||permissions.get(id)!==connection)return send(payload);
 let consumed=true;
 try{return await send({...payload,reviewAfterClose:true});}
 catch(error){
  if(['stale_project','project_busy'].includes(error.code))consumed=false;
  throw error;
 }finally{
  if(consumed&&permissions.get(id)===connection)permissions.delete(id);
 }
}
