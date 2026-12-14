// A view over the same navigation contract as the sidebar. No storage or API calls.
function node(tag,className,text){
 const el=document.createElement(tag);
 el.className=className;
 if(text!==undefined)el.textContent=text;
 return el;
}
function icon(name){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 const use=document.createElementNS(svg.namespaceURI,'use');
 svg.setAttribute('class','icon');svg.setAttribute('aria-hidden','true');
 use.setAttribute('href','#i-'+name);svg.append(use);
 return svg;
}

export function createProjectHome(root,run){
 const get=selector=>root.querySelector(selector);
 const search=get('input'),heading=get('h1'),list=get('.home-list'),add=get('.home-add'),back=get('.home-back');
 let model,group,signature='';
 function row(name,symbol,detail,action,pinned){
  const button=node('button','home-row');
  button.type='button';button.onclick=action;
  button.append(icon(symbol),node('span','home-name',name));
  if(pinned)button.append(icon('pin'),node('span','sr','已置顶'));
  if(detail)button.append(node('small','home-detail',detail));
  button.append(icon('chevron'));
  return button;
 }
 function section(title,rows){
  if(!rows.length)return;
  const block=node('section','home-block');
  block.append(node('h2','',title),...rows);list.append(block);
 }
 function paint(){
  const {index,busy,currentId,ready}=model;
  const term=search.value.trim().toLocaleLowerCase();
  const matches=text=>text.toLocaleLowerCase().includes(term);
  list.replaceChildren();
  if(!ready){list.append(node('p','home-empty','目录尚未就绪，请返回对话检查连接。'));return;}
  if(!group)section('项目',index.groups.filter(g=>matches(g.name)).map(g=>
   row(g.name,'folder',g.sessions.length+' 个会话',()=>run('home',g.id),g.pinned)));
  const sessions=group?group.sessions:term?index.sessions:index.loose;
  section(group||term?'会话':'独立会话',sessions.filter(s=>matches(s.title)).map(s=>{
   const hint=s.id===currentId?(busy?'进行中':'当前会话'):busy?'只读预览':term&&!group?s.groupName:'';
   return row(s.title,'chat',hint,()=>run('session',s.id),s.pinned);
  }));
  if(!list.childElementCount){
   const text=term?'没有匹配的项目或会话':group?'这个项目还没有会话':'还没有研究项目';
   list.append(node('p','home-empty',text));
   if(!term&&!group){
    const start=node('button','home-start','直接开始新对话');
    start.disabled=busy;start.onclick=()=>run('new');list.append(start);
   }
  }
 }
 search.oninput=paint;
 search.onkeydown=event=>{
  if(event.key==='Enter'&&!event.isComposing&&search.value.trim())list.querySelector('button')?.click();
 };
 back.onclick=()=>run('home');
 add.onclick=()=>group?run('new',group.id):run('create',add);
 function render(state,groupId){
  const next=JSON.stringify([groupId,state.index.groups,state.index.loose,state.busy,state.currentId,state.ready]);
  if(signature===next)return;
  signature=next;
  const selected=state.index.groups.find(g=>g.id===groupId);
  if(selected?.id!==group?.id){search.value='';root.scrollTop=0;}
  group=selected;model=state;
  heading.textContent=group?.name||'我的研究';
  back.hidden=!group;
  search.placeholder=group?'搜索项目内会话':'搜索项目或会话';
  search.setAttribute('aria-label',search.placeholder);
  add.lastElementChild.textContent=group?'新对话':'新建项目';
  add.disabled=!state.ready||!!group&&state.busy;
  paint();
 }
 return {render,reset(){search.value='';root.scrollTop=0;signature='';}};
}
