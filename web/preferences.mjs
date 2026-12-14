export function createPreferences({state,change,configureModel,renderProfiles,hosted=false,modules=[]}){
 const el=id=>document.getElementById(id);
 const dialog=el('preferences'),list=el('archiveList'),status=el('archiveStatus');
 const pages=new Map();
 const refreshers=[],searchEntries=[];
 const layout=dialog.querySelector('.preferences-layout'),query=el('settingQuery'),results=el('settingResults');
 let active='general',lastList='',saving=false;
 function register(id,button,panel){
  if(pages.has(id))throw Error('重复的设置分类：'+id);
  pages.set(id,{button,panel});button.onclick=()=>{query.value='';search();section(id);};
 }
 function section(id){
  active=id;
  for(const [key,{button,panel}] of pages){
   if(key===active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
   panel.hidden=key!==active;
  }
  dialog.querySelector('.settings-scroll').scrollTop=0;status.textContent='';refresh();
 }
 register('general',el('generalSection'),el('generalPreferences'));
 register('appearance',el('appearanceSection'),el('appearancePreferences'));
 register('model',el('modelSection'),el('modelPreferences'));
 register('archive',el('archiveSection'),el('archivePreferences'));
 for(const {page='generalPreferences',label,fields} of modules){
  const panel=el(page);
  const sectionId=[...pages].find(([,entry])=>entry.panel.contains(panel))[0];
  const heading=document.createElement('h4');heading.textContent=label;panel.append(heading);
  for(const field of fields){
   const row=document.createElement(field.action?'div':'label'),text=document.createElement('span');
   row.className='preference-row';text.textContent=field.label;
   const control=document.createElement(field.action?'button':field.choices?'select':'input');
   if(!field.action)control.setAttribute('aria-label',field.label);
   if(field.action){control.type='button';control.textContent=field.actionLabel;control.onclick=()=>{field.action();refresh();};}
   else if(field.choices){
    for(const [value,label] of field.choices)control.add(new Option(label,value));
    control.onchange=()=>{field.change(control.value);refresh();};
   }else{control.type='checkbox';control.onchange=()=>field.change(control.checked);}
   refreshers.push(()=>{
    control.disabled=Boolean(field.disabled?.());
    if(field.choices)control.value=field.value();
    else if(!field.action)control.checked=field.value();
   });
   searchEntries.push({sectionId,title:field.label,keywords:[label,field.actionLabel,...(field.choices||[]).map(([,name])=>name)].filter(Boolean).join(' '),control});
   row.append(text,control);panel.append(row);
   if(field.hint){const hint=document.createElement('p');hint.className='preference-hint';hint.textContent=field.hint;panel.append(hint);}
   if(field.notice){
    const notice=document.createElement('p');notice.className='preference-hint';notice.setAttribute('role','status');panel.append(notice);
    refreshers.push(()=>{
     const message=field.notice();notice.hidden=!message;
     if(notice.textContent!==message)notice.textContent=message;
    });
   }
  }
 }
 searchEntries.push({sectionId:'model',title:'添加服务商',keywords:'配置模型 模型与连接 API Key 服务 地址 测试 默认',control:el('configureModel')},
  {sectionId:'archive',title:'已归档',keywords:'项目 会话 恢复 数据与归档',control:el('archiveHeading')});
 searchEntries.push({sectionId:'model',title:'配置读图模型',keywords:'视觉 图片 PDF 图像识别',control:el('configureVision')});
 function search(){
  const term=query.value.trim().toLowerCase();
  layout.hidden=!!term;results.hidden=!term;results.replaceChildren();
  if(!term)return;
  for(const item of searchEntries){
   const category=pages.get(item.sectionId).button.textContent;
   if(![item.title,item.keywords,category].join(' ').toLowerCase().includes(term))continue;
   const result=document.createElement('button');result.type='button';result.textContent=item.title+' · '+category;
   result.onclick=()=>{query.value='';search();section(item.sectionId);(item.control.disabled?pages.get(item.sectionId).button:item.control).focus();};
   results.append(result);
  }
  if(!results.childElementCount)results.textContent='没有匹配的设置。';
 }
 query.oninput=search;
 function restoring(value){
  saving=value;
  if(value)list.setAttribute('aria-busy','true');else list.removeAttribute('aria-busy');
  for(const button of list.querySelectorAll('button'))button.disabled=value;
 }
 async function restore(op,id){
  if(saving)return;
  restoring(true);status.textContent='正在恢复…';
  try{await change({op,id,archived:false});}
  catch(error){status.textContent=error.message;return;}
  finally{restoring(false);}
  refresh();
  if(dialog.open&&active==='archive'){
   const {directory}=state();
   const parent=op==='updateSession'&&directory.groups.find(g=>g.id===directory.sessions[id]?.groupId&&g.archived);
   status.textContent=parent?'会话已恢复到「'+parent.name+'」。恢复该项目后即可在侧栏看到。':'已恢复。';
   (list.querySelector('button')||el('archiveSection')).focus();
  }
 }
 function refresh(){
  if(!dialog.open)return;
  const {directory,projects,model,busy,ready}=state();
  el('currentModel').textContent=(model?'当前使用 · '+model:'当前页面尚未连接模型')+(busy?' · 当前回复结束后可切换':'');
  el('configureModel').disabled=busy;
  if(active==='model')renderProfiles(el('profileList'));
  for(const update of refreshers)update();
  if(active!=='archive')return;
  const groups=directory.groups.filter(g=>g.archived).map(g=>[g.id,g.name]);
  const sessions=Array.from(projects.values()).filter(p=>directory.sessions[p.id]?.archived)
   .map(p=>[p.id,directory.sessions[p.id].name||p.goal]);
  const signature=JSON.stringify([groups,sessions,ready]);
  if(lastList===signature)return;
  lastList=signature;list.replaceChildren();
  if(!ready||!groups.length&&!sessions.length){
   const p=document.createElement('p');p.textContent=ready?'暂无已归档的项目或会话。':'正在读取目录…';list.append(p);return;
  }
  for(const [label,items,op] of [['项目',groups,'updateGroup'],['会话',sessions,'updateSession']]){
   if(!items.length)continue;
   const heading=document.createElement('h4');heading.textContent=label;list.append(heading);
   for(const [id,title] of items){
    const row=document.createElement('div'),name=document.createElement('span'),button=document.createElement('button');
    row.className='preference-row';name.textContent=title;button.type='button';button.textContent='恢复';button.disabled=saving;
    button.setAttribute('aria-label','恢复'+label+'「'+title+'」');button.onclick=()=>restore(op,id);
    row.append(name,button);list.append(row);
   }
  }
 }
 function open(){dialog.showModal();query.value='';search();section(active);pages.get(active).button.focus();}
 el('closePreferences').onclick=()=>dialog.close();
 el('configureModel').onclick=configureModel;
 function backupNotice(message){
  const notice=el('backupResult');
  notice.textContent=message;
  if(active==='archive'&&!layout.hidden)notice.scrollIntoView({block:'nearest'});
 }
 return {open,refresh,backupNotice,openModels(){if(!dialog.open)dialog.showModal();query.value='';search();section('model');el('modelSection').focus();}};
}
