export class SidebarError extends Error {
 constructor(code,message){super(message);this.code=code;}
}
const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(id);
const operations={createGroup:['name'],updateGroup:['name','pinned','archived'],deleteGroup:[],updateSession:['groupId','pinned','name','archived']};
const invalid=()=>{throw new SidebarError('invalid_request','请核对侧栏操作、项目名称和会话编号。');};
const missing=()=>{throw new SidebarError('not_found','侧栏项目或会话已不存在，请刷新后重试。');};

export function activeSidebarGroup(directory,id){
 return directory.groups.some(group=>group.id===id&&!group.archived);
}

export function applySidebarChange(directory,change,sessionExists){
 const {groups,sessions}=directory;
 const {op,id,name,pinned,groupId,archived}=change;
 if(!validId(id)||typeof op!=='string'||!Object.hasOwn(operations,op))invalid();
 const allowed=['id','op',...operations[op]];
 if(Object.keys(change).some(k=>!allowed.includes(k))||(op.startsWith('update')&&Object.keys(change).length<=2))invalid();
 if((op==='createGroup'||name!==undefined)&&(typeof name!=='string'||!name.trim()||name.trim().length>100))invalid();
 if(archived!==undefined&&typeof archived!=='boolean')invalid();
 if(pinned!==undefined&&typeof pinned!=='boolean')invalid();
 if(op==='updateSession'){
  if(!sessionExists)missing();
  if(groupId!=null){
   if(!validId(groupId))invalid();
   if(!activeSidebarGroup(directory,groupId))missing();
  }
  const old=Object.hasOwn(sessions,id)?sessions[id]:{groupId:null,pinned:false};
  const entry={groupId:groupId===undefined?old.groupId:groupId,pinned:pinned??old.pinned};
  if(name||old.name)entry.name=name?.trim()||old.name;
  if(archived??old.archived)entry.archived=true;
  const next={...sessions,[id]:entry};
  if(entry.groupId===null&&!entry.pinned&&!entry.name&&!entry.archived)delete next[id];
  return {groups,sessions:next};
 }
 const group=groups.find(g=>g.id===id);
 if(op==='createGroup'){
  if(group&&group.name!==name.trim())throw new SidebarError('invalid_request','此项目编号已被使用，请换一个编号。');
  return group?directory:{groups:[...groups,{id,name:name.trim(),pinned:false}],sessions};
 }
 if(op==='updateGroup'){
  if(!group)missing();
  return {groups:groups.map(g=>g===group?{id,name:name?.trim()??g.name,pinned:pinned??g.pinned,...((archived??g.archived)?{archived:true}:{})}:g),sessions};
 }
 if(!group)return directory;
 const remaining={...sessions};
 for(const [key,entry] of Object.entries(sessions)){
  if(entry.groupId!==id)continue;
  if(entry.pinned||entry.archived||entry.name)remaining[key]={...entry,groupId:null};else delete remaining[key];
 }
 return {groups:groups.filter(g=>g!==group),sessions:remaining};
}
