// View changes must not select a new session or transfer an in-flight run.
export function workspaceRoute(hash){
 if(hash==='#home'||hash.startsWith('#home/')){
  try{return {area:'home',groupId:decodeURIComponent(hash.slice(6))||null};}
  catch{return {area:'home',groupId:null};}
 }
 if(hash==='#knowledge'||hash.startsWith('#knowledge/'))return {area:'knowledge'};
 if(hash==='#experiments')return {area:'experiments'};
 return {area:'chat'};
}

// Only expose directory metadata to the switcher, never checkpoints or transcripts.
export function directoryIndex(directory,rows){
 const visible=directory.groups.filter(g=>!g.archived)
  .sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned));
 const groups=visible.map(({id,name,pinned})=>({id,name,pinned:!!pinned,sessions:[]}));
 const byId=new Map(groups.map(group=>[group.id,group]));
 const loose=[],pinned=[],sessions=[];
 for(const {id,goal} of rows){
  const meta=directory.sessions[id],group=byId.get(meta?.groupId);
  if(meta?.archived||(meta?.groupId&&!group))continue;
  const session={id,title:meta?.name||goal,groupId:group?.id||null,groupName:group?.name||'',pinned:!!meta?.pinned};
  sessions.push(session);
  if(session.pinned)pinned.push(session);
  (group?.sessions||loose).push(session);
 }
 return {groups,loose,pinned,sessions};
}

// The router owns URL/history only. The host supplies workspace commands and views.
export function createWorkspaceNavigation({location,history,show,commands}){
 const current=()=>workspaceRoute(location.hash);
 const sync=()=>show(current());
 function navigate(hash){
  if(hash!==location.hash)history.pushState(null,'',location.pathname+location.search+hash);
  return sync();
 }
 function run(action,id){
  switch(action){
   case 'home':return navigate(id?'#home/'+encodeURIComponent(id):'#home');
   case 'chat':return navigate('');
   case 'knowledge':return current().area==='knowledge'?commands.browse():navigate('#knowledge');
   case 'experiments':return navigate('#experiments');
   default:
    if(!Object.hasOwn(commands,action))throw Error('未知工作区操作 '+action);
    return commands[action](id);
  }
 }
 return {current,sync,run};
}
