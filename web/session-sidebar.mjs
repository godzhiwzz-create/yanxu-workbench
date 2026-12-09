const ns='http://www.w3.org/2000/svg';
const collapseKey='yanxu-collapsed-project-groups';

function element(tag,className,text){
 const node=document.createElement(tag);
 if(className)node.className=className;
 if(text!==undefined)node.textContent=text;
 return node;
}
function icon(name){
 const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
 svg.setAttribute('class','icon');svg.setAttribute('aria-hidden','true');
 use.setAttribute('href','#i-'+name);svg.append(use);return svg;
}
function control(title,action,className,iconName){
 const btn=element('button',className);btn.type='button';btn.onclick=action;
 if(iconName){btn.append(icon(iconName));btn.setAttribute('aria-label',title);btn.title=title;}
 else btn.textContent=title;
 return btn;
}

export function createSessionSidebar({nav,pinnedNav,addGroup,dialog,change,newSession,openSession}){
 let directory={groups:[],sessions:{}}, rows=[],currentId,busy,ready,lastView='',returnFocus,working=false;
 let folded=new Set();
 try{folded=new Set(JSON.parse(localStorage.getItem(collapseKey)||'[]'));}catch{}
 function fold(groupId,closed){
  if(closed)folded.add(groupId);else folded.delete(groupId);
  try{localStorage.setItem(collapseKey,JSON.stringify([...folded]));}catch{}
 }
 function restoreFocus(key){
  const selector='[data-focus="'+CSS.escape(key)+'"]';
  (nav.querySelector(selector)||pinnedNav.querySelector(selector))?.focus({preventScroll:true});
 }
 function contextMenu(row,kind,id){
  const open=event=>{event.preventDefault();actions(kind,id,row.querySelector('[aria-haspopup="dialog"]'));};
  row.addEventListener('contextmenu',open);
  row.addEventListener('keydown',event=>{if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')open(event);});
 }
 function moreButton(kind,id,title,shortcut=false){
  const more=control((shortcut?'置顶入口 · ':'')+title+'的操作',()=>actions(kind,id,more),'directory-icon row-action','more');
  more.setAttribute('aria-haspopup','dialog');more.dataset.focus='more-'+(shortcut?'shortcut':kind)+'-'+id;return more;
 }
 function sessionRow(session,shortcut=false){
  const {id}=session,meta=directory.sessions[id],goal=meta?.name||session.goal,row=element('li','directory-row session-row');
  const go=control(goal,()=>openSession(id),'session-link');
  go.replaceChildren(element('span','directory-label',goal));go.title=goal;go.disabled=busy;
  if(meta?.pinned)go.prepend(pin());
  if(currentId===id){row.classList.add('is-current');go.setAttribute('aria-current','page');}
  if(shortcut){
   const parent=directory.groups.find(g=>g.id===meta.groupId);
   go.title=(parent?.name||'独立会话')+' · '+goal;
   go.setAttribute('aria-label','打开置顶会话「'+goal+'」');
  }
  go.dataset.focus=(shortcut?'shortcut-':'session-')+id;row.append(go,moreButton('session',id,goal,shortcut));contextMenu(row,'session',id);return row;
 }
 function pin(){
  const mark=element('span','directory-pin');mark.append(icon('pin'),element('span','sr','已置顶'));return mark;
 }
 function groupEntry(group,sessions){
  const item=element('li','directory-group'),row=element('div','directory-row group-row'),id=group.id;
  const closed=folded.has(id),toggle=control(group.name,()=>{
   fold(id,!folded.has(id));paint();restoreFocus('group-'+id);
  },'group-toggle');
  const children=element('ul','directory-children');children.id='group-chats-'+id;
  toggle.setAttribute('aria-expanded',String(!closed));toggle.setAttribute('aria-controls',children.id);
  toggle.dataset.focus='group-'+id;toggle.title=group.name;
  toggle.replaceChildren(icon('chevron'),icon('folder'),element('span','directory-label',group.name));
  if(group.pinned)toggle.append(pin());
  const add=control('在'+group.name+'中新建会话',()=>start(id),'directory-icon row-action','plus');
  add.disabled=busy;row.append(toggle,add,moreButton('group',id,group.name));item.append(row,children);contextMenu(row,'group',id);
  children.hidden=closed;
  if(!closed){
   if(sessions.length)children.append(...sessions.map(session=>sessionRow(session)));
   else children.append(element('li','directory-empty','暂无会话'));
  }
  return item;
 }
 function start(id){
  if(busy)return;
  fold(id,false);newSession(id);
 }
 function paint(){
  const signature=JSON.stringify([directory,rows.map(({id,goal})=>[id,goal]),currentId,busy,ready,[...folded]]);
  if(lastView===signature)return;
  lastView=signature;
  const key=document.activeElement?.dataset.focus;
  const activeGroups=directory.groups.filter(g=>!g.archived);
  const hiddenGroups=new Set(directory.groups.filter(g=>g.archived).map(g=>g.id));
  const visible=rows.filter(({id})=>!directory.sessions[id]?.archived&&!hiddenGroups.has(directory.sessions[id]?.groupId));
  const pinned=visible.filter(row=>directory.sessions[row.id]?.pinned);
  pinnedNav.hidden=!pinned.length;pinnedNav.replaceChildren();
  if(pinned.length){
   const shortcuts=element('ul');shortcuts.append(...pinned.map(row=>sessionRow(row,true)));
   pinnedNav.append(element('h2','','已置顶'),shortcuts);
  }
  const groups=activeGroups.slice().sort((a,b)=>Number(b.pinned)-Number(a.pinned));
  const buckets=new Map(groups.map(g=>[g.id,[]])),loose=[];
  for(const row of visible.slice().sort((a,b)=>Number(!!directory.sessions[b.id]?.pinned)-Number(!!directory.sessions[a.id]?.pinned))){
   (buckets.get(directory.sessions[row.id]?.groupId)||loose).push(row);
  }
  const list=element('ul','directory-groups');list.append(...groups.map(group=>groupEntry(group,buckets.get(group.id))));
  nav.replaceChildren(list);
  if(loose.length){
   const label=element('h2','', '独立会话'),sessions=element('ul','directory-loose');
   sessions.setAttribute('aria-label','独立会话');sessions.append(...loose.map(session=>sessionRow(session)));nav.append(label,sessions);
  }
  addGroup.disabled=!ready;
  if(key)restoreFocus(key);
 }
 function render(state){
  ({directory,rows,currentId,busy,ready}=state);paint();
 }
 function dismiss(){dialog.close();}
 function frame(title,anchor,menu=false){
  returnFocus=anchor?.dataset.focus;
  dialog.replaceChildren(element('h2','',title));dialog.firstChild.id='directoryTitle';
  dialog.classList.toggle('is-menu',menu);dialog.style.removeProperty('left');dialog.style.removeProperty('top');
  if(!dialog.open)dialog.showModal();
 }
 function positionMenu(anchor){
  const bounds=anchor.getBoundingClientRect(),width=dialog.offsetWidth,height=dialog.offsetHeight;
  dialog.style.left=Math.max(8,Math.min(innerWidth-width-8,bounds.right-width))+'px';
  const top=bounds.bottom+4+height<=innerHeight?bounds.bottom+4:bounds.top-height-4;
  dialog.style.top=Math.max(8,top)+'px';
 }
 function menuItem(text,fn){dialog.append(control(text,fn,'directory-command'));}
 function actions(kind,id,anchor){
  const group=kind==='group'?directory.groups.find(g=>g.id===id):null;
  const title=group?.name||directory.sessions[id]?.name||rows.find(row=>row.id===id)?.goal;
  if(!title)return;
  const pinned=group?group.pinned:directory.sessions[id]?.pinned;
  frame(title,anchor,true);
  if(group&&!busy)menuItem('新建会话',()=>{dismiss();start(id);});
  menuItem(pinned?'取消置顶':'置顶'+(group?'项目':'会话'),()=>submit({op:group?'updateGroup':'updateSession',id,pinned:!pinned}));
  if(group){
   menuItem('重命名项目',()=>editName(group,anchor));
   menuItem('移除项目分组',()=>{
    frame('移除项目分组',anchor);
    dialog.append(element('p','', '「'+group.name+'」下的会话将回到独立会话，研究记录会保留。'));
    footer(dialog,'移除分组',()=>submit({op:'deleteGroup',id}));
   });
  }else{
   menuItem('重命名会话',()=>editName({id,name:title},anchor,true));
   if(directory.groups.some(g=>!g.archived))menuItem('移动会话…',()=>move(id,anchor));
  }
  dialog.append(element('hr','directory-divider'));
  menuItem(group?'归档项目':'归档会话',()=>{
   frame(group?'归档项目':'归档会话',anchor);
   dialog.append(element('p','',group?'项目和其中的会话将从日常列表收起，可在「设置 → 已归档」恢复。':'会话可在「设置 → 已归档」恢复。后台工作按原计划继续。'));
   footer(dialog,'归档',()=>submit({op:group?'updateGroup':'updateSession',id,archived:true}));
  });
  positionMenu(anchor);dialog.querySelector('button')?.focus();
 }
 function footer(container,label,action){
  const buttons=element('div','buttons'),cancel=control('取消',dismiss),confirm=control(label,action);
  if(!action)confirm.type='submit';
  buttons.append(cancel,confirm);container.append(buttons);
 }
 function editName(group,anchor,session=false){
  frame(session?'重命名会话':group?'重命名项目':'新建项目',anchor);
  const form=element('form'),label=element('label','',session?'会话名称':'项目名称'),input=element('input');
  input.required=true;input.maxLength=100;input.autocomplete='off';input.value=group?.name||'';
  input.oninput=()=>input.setCustomValidity('');
  label.append(input);form.append(label);footer(form,group?'保存':'创建项目');dialog.append(form);
  form.onsubmit=event=>{
   event.preventDefault();const name=input.value.trim();
   if(!name){input.setCustomValidity('请输入名称');input.reportValidity();return;}
   const id=group?.id||crypto.randomUUID();
   void submit({op:session?'updateSession':group?'updateGroup':'createGroup',id,name},()=>{if(!group)fold(id,false);paint();restoreFocus((session?'session-':'group-')+id);});
  };
  input.focus();input.select();
 }
 function move(id,anchor){
  frame('移动会话',anchor);
  const form=element('form'),label=element('label','','目标项目'),select=element('select');
  for(const [value,text] of [['','独立会话'],...directory.groups.filter(g=>!g.archived).map(g=>[g.id,g.name])]){
   const option=element('option','',text);option.value=value;select.append(option);
  }
  select.value=directory.sessions[id]?.groupId||'';
  label.append(select);form.append(label);footer(form,'移动');dialog.append(form);select.focus();
  form.onsubmit=event=>{
   event.preventDefault();const groupId=select.value||null;
   void submit({op:'updateSession',id,groupId},()=>{if(groupId)fold(groupId,false);paint();restoreFocus('session-'+id);});
  };
 }
 async function submit(command,after){
  if(working)return;working=true;dialog.setAttribute('aria-busy','true');
  const buttons=[...dialog.querySelectorAll('button')];for(const btn of buttons)btn.disabled=true;
  try{
   await change(command);
   dismiss();
   if(after)after();else if(returnFocus){
    restoreFocus(returnFocus);
    if(returnFocus.startsWith('more-shortcut-')&&document.activeElement===document.body){
     restoreFocus('session-'+command.id);
     if(document.activeElement===document.body&&directory.sessions[command.id]?.groupId)restoreFocus('group-'+directory.sessions[command.id].groupId);
    }
   }
   if(!document.activeElement||document.activeElement===document.body)addGroup.focus();
  }catch(error){
   let alert=dialog.querySelector('[role=alert]');
   if(!alert){alert=element('p');alert.setAttribute('role','alert');dialog.append(alert);}
   alert.textContent=error.message;
  }finally{working=false;dialog.removeAttribute('aria-busy');for(const btn of buttons)btn.disabled=false;}
 }
 addGroup.onclick=()=>editName(null,addGroup);
 dialog.addEventListener('click',event=>{
  if(working||event.target!==dialog)return;
  const rect=dialog.getBoundingClientRect();
  if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dismiss();
 });
 dialog.addEventListener('keydown',event=>{
  if(!dialog.classList.contains('is-menu')||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  const items=[...dialog.querySelectorAll('.directory-command:not(:disabled)')];
  if(!items.length)return;
  event.preventDefault();
  const i=items.indexOf(document.activeElement);
  const next=event.key==='Home'?0:event.key==='End'?items.length-1:(i+(event.key==='ArrowUp'?-1:1)+items.length)%items.length;
  items[next].focus();
 });
 dialog.addEventListener('cancel',event=>{if(working)event.preventDefault();});
 window.addEventListener('resize',()=>{if(dialog.open&&dialog.classList.contains('is-menu')&&!working)dismiss();});
 return {render};
}
