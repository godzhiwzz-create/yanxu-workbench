// Providers own facts and actions. The panel owns reading position and project-local presentation preferences.
const stages={explore:'方向探索',experiment:'实验推进',write:'论文写作',project:'项目通用'};
const kinds={plan:'方案',work:'工单',environment:'环境',papers:'论文',evidence:'证据',note:'便签',other:'其他'};
const buckets={current:'当前',archive:'记录',hidden:'已隐藏'};

// Restoring a hidden pin also restores its place among the pinned items.
export function panelPlacement(current,action){
 if(action==='hide')return current==='pinned'?'hidden-pin':'hidden';
 if(action==='restore')return current==='hidden-pin'?'pinned':null;
 return current==='pinned'?null:'pinned';
}

export function panelBucket(item,preference,reading){
 if(preference==='hidden')return 'hidden';
 if(preference==='pinned'||reading)return 'current';
 return item.panel?.state==='done'?'archive':'current';
}

export function collectPanelItems(providers,context,onError){
 const entries=new Map();
 for(const provider of providers){
  try{
   for(const item of provider.select({...context,panelReview:true})){
    if(!item.id||!item.title)throw Error('挂件缺少稳定标识或标题');
    const key=JSON.stringify([provider.id,item.panel?.id||item.id]);
    if(entries.has(key))throw Error('重复的挂件');
    const stage=Object.hasOwn(stages,item.panel?.stage)?item.panel.stage:'project';
    const kind=Object.hasOwn(kinds,item.panel?.kind)?item.panel.kind:'other';
    entries.set(key,{key,item,stage,kind,legacyKeys:['yanxu-widget:'+JSON.stringify([context.project.id,provider.id,item.id]),provider.legacyPlacementKey?.(context.project.id,item.id)].filter(Boolean)});
   }
  }catch(error){onError(provider.id,error);}
 }
 return entries;
}

function el(tag,cls,text){
 const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;
}
function action(label,cls,handler){
 const b=el('button',cls,label);b.type='button';b.onclick=handler;return b;
}
function filter(label,values,changed){
 const s=el('select');s.setAttribute('aria-label',label);
 for(const [key,text] of Object.entries({'':label,...values}))s.add(new Option(text,key));
 s.onchange=changed;return s;
}

export function createWorkPanel({providers,onError}){
 const main=document.querySelector('main');
 const trigger=action('工作面板','work-trigger',()=>toggle(!open));
 trigger.hidden=true;trigger.setAttribute('aria-controls','workPanel');
 document.getElementById('evidence').before(trigger);
 const panel=el('section','work-panel');panel.id='workPanel';panel.hidden=true;panel.setAttribute('aria-label','工作面板');
 const head=el('header','work-head'),heading=el('h2',null,'工作面板'),projectTitle=el('p','work-project');
 const dismiss=action('收起','work-dismiss',()=>toggle(false));head.append(heading,dismiss);
 const tabs=el('div','work-tabs'),buttons=new Map();
 for(const [key,title] of Object.entries(buckets)){
  const b=action(title,'',()=>{tab=key;expanded=null;entries.scrollTop=0;draw();});buttons.set(key,b);tabs.append(b);
 }
 const filters=el('div','work-filters');filters.id='workFilters';filters.hidden=true;
 const filterButton=action('筛选','work-filter-toggle',()=>{
  filters.hidden=!filters.hidden;filterButton.setAttribute('aria-expanded',String(!filters.hidden));
 });
 filterButton.setAttribute('aria-expanded','false');filterButton.setAttribute('aria-controls',filters.id);tabs.append(filterButton);
 function filterChanged(){expanded=null;entries.scrollTop=0;draw();}
 const stageFilter=filter('全部阶段',stages,filterChanged),kindFilter=filter('全部类型',kinds,filterChanged);
 filters.append(stageFilter,kindFilter);
 const entries=el('div','work-list'),empty=el('p','work-empty');
 const grip=el('div','work-grip');grip.tabIndex=0;grip.setAttribute('role','separator');grip.setAttribute('aria-label','调整工作面板宽度');grip.setAttribute('aria-orientation','vertical');
 panel.append(grip,head,projectTitle,tabs,filters,entries,empty);main.append(panel);
 const mounted=new Map(),sessionPreferences=new Map(),readingPositions=new Map();
 const sections={pinned:el('h3','work-group','已固定'),current:el('h3','work-group','跟进中')};
 // Tabs, filters and outer-card reading position stay with each project during this visit.
 // Closing or switching always disposes the underlying file viewer.
 function rememberReading(){
  if(id&&open)readingPositions.set(id,{tab,stage:stageFilter.value,kind:kindFilter.value,expanded,expandedFrom,
   filterOpen:!filters.hidden,scrollTop:entries.scrollTop});
 }
 function recallReading(){
  const read=readingPositions.get(id);
  tab=read?.tab||'current';expanded=read?.expanded||null;expandedFrom=read?.expandedFrom||tab;
  stageFilter.value=read?.stage||'';kindFilter.value=read?.kind||'';
  filters.hidden=!read?.filterOpen;filterButton.setAttribute('aria-expanded',String(!filters.hidden));
  return read?.scrollTop||0;
 }
 let id=null,storeKey='',prefs={},open=false,tab='current',expanded=null,entriesByKey=new Map(),expandedFrom='current';

 function persist(){
  sessionPreferences.set(id,prefs);
  try{localStorage.setItem(storeKey,JSON.stringify(prefs));}catch{/* Private browsing. */}
 }
 function preference(key){
  const value=prefs.positions?.[key];
  return value==='hidden-pin'?'hidden':value==='hidden'||value==='pinned'?value:null;
 }
 function setPosition(key,action){
  prefs.positions||={};
  const value=panelPlacement(prefs.positions[key],action);
  if(value)prefs.positions[key]=value;else delete prefs.positions[key];
  if(action==='hide'&&expanded===key)expanded=null;
  if(action==='restore'){
   const entry=entriesByKey.get(key);
   tab=panelBucket(entry.item,preference(key),false);
  }
  persist();draw();
  if(action==='hide')buttons.get('hidden').focus({preventScroll:true});
  if(action==='restore')mounted.get(key)?.pin.focus({preventScroll:true});
 }
 function setWidth(value){
  const n=Math.round(Math.max(305,Math.min(580,value)));
  main.style.setProperty('--work-width',n+'px');
  grip.setAttribute('aria-valuemin','305');grip.setAttribute('aria-valuemax','580');grip.setAttribute('aria-valuenow',String(n));return n;
 }
 grip.onkeydown=e=>{
  if(!['ArrowLeft','ArrowRight','Home'].includes(e.key))return;
  e.preventDefault();prefs.width=setWidth(e.key==='Home'?380:(Number(grip.getAttribute('aria-valuenow'))+(e.key==='ArrowLeft'?20:-20)));persist();
 };
 grip.onpointerdown=e=>{if(e.button===0){grip.setPointerCapture(e.pointerId);e.preventDefault();}};
 grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))setWidth(panel.getBoundingClientRect().right-e.clientX);};
 grip.onpointerup=e=>{if(grip.hasPointerCapture(e.pointerId)){grip.releasePointerCapture(e.pointerId);prefs.width=Number(grip.getAttribute('aria-valuenow'));persist();}};
 function toggle(next){
  if(!next)rememberReading();
  open=next;prefs.open=next;persist();
  const offset=next?recallReading():0;
  if(next&&expanded&&(!entriesByKey.has(expanded)||panelBucket(entriesByKey.get(expanded).item,preference(expanded),false)!==tab))expanded=null;
  if(!open)expanded=null;
  draw();if(open)entries.scrollTop=offset;
  (open?dismiss:trigger).focus({preventScroll:true});
 }
 panel.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();toggle(false);}};
 function remove(record){record.controller?.abort();record.article.remove();}
 function clear(){for(const record of mounted.values())remove(record);mounted.clear();}
 function createRow(key){
  const article=el('article','work-card');
  const meta=el('div','work-meta'),type=el('span','work-kind'),stage=el('span');
  meta.append(type,stage);
  const summary=action('','work-title',()=>{
   if(tab==='hidden')return;
   expanded=expanded===key?null:key;expandedFrom=tab;draw();
  });
  const detail=el('p','work-detail'),lanes=el('dl','work-lanes'),body=el('div','work-body');
  const footer=el('footer','work-actions'),link=action('查看详情','work-link',async e=>{
   try{await entriesByKey.get(key)?.item.open?.(e.currentTarget);}catch(error){onError('工作面板',error);}
  });
  const pin=action('固定','',()=>setPosition(key,'pin'));
  const hide=action('隐藏','',()=>setPosition(key,preference(key)==='hidden'?'restore':'hide'));
  footer.append(link,pin,hide);article.append(meta,summary,detail,lanes,body,footer);
  return {article,summary,detail,type,stage,lanes,body,footer,link,pin,hide};
 }
 function updateRow(row,{key,item,stage,kind}){
  const settings=item.panel||{},where=preference(key),isExpanded=expanded===key;
  row.article.dataset.state=settings.state||'active';row.article.dataset.kind=kind;
  row.article.classList.toggle('work-pinned',where==='pinned');
  row.type.textContent=kinds[kind];row.stage.textContent=[stages[stage],settings.label].filter(Boolean).join(' · ');
  row.summary.textContent=item.title;
  row.summary.disabled=tab==='hidden';
  row.summary.classList.toggle('work-can-expand',!row.summary.disabled);
  row.summary.setAttribute('aria-expanded',String(isExpanded));
  row.detail.textContent=item.detail||'';row.detail.hidden=!isExpanded||!item.detail;
  row.footer.hidden=tab!=='hidden'&&!isExpanded;
  const laneKey=JSON.stringify(settings.lanes||[]);
  if(row.laneKey!==laneKey){
   row.lanes.replaceChildren();
   for(const lane of settings.lanes||[])row.lanes.append(el('dt',null,lane.role),el('dd',null,lane.state));
   row.laneKey=laneKey;
  }
  row.lanes.hidden=!isExpanded||!row.lanes.childElementCount;
  row.link.hidden=!item.open||tab==='hidden';row.pin.hidden=tab==='hidden';
  row.pin.textContent=where==='pinned'?'取消固定':'固定';row.pin.setAttribute('aria-pressed',String(where==='pinned'));
  row.hide.textContent=where==='hidden'?'恢复显示':'隐藏';
  // Only replace a visible body when its source changes. A poll of a different item must not stop its video.
  const version=isExpanded&&item.renderBody?JSON.stringify([settings.version??[item.title,item.detail],key]):null;
  if(version!==row.version){
   row.controller?.abort();row.controller=null;row.body.replaceChildren();row.body.hidden=version===null;row.version=version;
   if(version!==null){
    row.controller=new AbortController();const {signal}=row.controller;
    try{Promise.resolve(item.renderBody(row.body,{placement:'panel',signal})).catch(()=>{if(!signal.aborted)row.body.textContent='详情暂时无法读取，可收起后重新打开。';});}
    catch(error){onError('工作面板',error);}
   }
  }
 }
 function draw(){
  panel.hidden=!open||!id;main.classList.toggle('work-open',!panel.hidden);
  trigger.hidden=!id;trigger.setAttribute('aria-expanded',String(!panel.hidden));
  const selected=[],count={current:0,archive:0,hidden:0};
  for(const entry of entriesByKey.values()){
   const {key,item,stage,kind}=entry;
   const bucket=panelBucket(item,preference(key),key===expanded&&expandedFrom==='current');
   count[bucket]++;
   if(bucket===tab&&(!stageFilter.value||stageFilter.value===stage)&&(!kindFilter.value||kindFilter.value===kind))selected.push(entry);
  }
  trigger.textContent=count.current?'工作面板 · '+count.current:'工作面板';
  for(const [key,b] of buttons){
   b.textContent=buckets[key]+(count[key]?' '+count[key]:'');b.setAttribute('aria-pressed',String(key===tab));
   b.hidden=key==='hidden'&&!count.hidden&&tab!=='hidden';
  }
  const activeFilters=[stages[stageFilter.value],kinds[kindFilter.value]].filter(Boolean);
  filterButton.textContent=activeFilters.length?'筛选 · '+activeFilters.length:'筛选';
  filterButton.title=activeFilters.join(' · ')||'按阶段或内容类型筛选';
  if(!open){clear();return;}
  const shown=new Set(selected.map(x=>x.key));
  for(const [key,row] of mounted)if(!shown.has(key)){remove(row);mounted.delete(key);}
  selected.sort((a,b)=>Number(preference(b.key)==='pinned')-Number(preference(a.key)==='pinned'));
  const groups=new Set(tab==='current'?selected.map(e=>preference(e.key)==='pinned'?'pinned':'current'):[]);
  for(const [name,section] of Object.entries(sections))if(!groups.has(name))section.remove();
  let next=entries.firstChild,group=null;
  function place(node){
   if(node!==next)entries.insertBefore(node,next);
   next=node.nextSibling;
  }
  for(const entry of selected){
   const name=preference(entry.key)==='pinned'?'pinned':'current';
   if(tab==='current'&&group!==name){group=name;place(sections[name]);}
   let row=mounted.get(entry.key);
   if(!row){row=createRow(entry.key);mounted.set(entry.key,row);}
   updateRow(row,entry);
   place(row.article);
  }
  empty.hidden=selected.length>0;
  empty.textContent=stageFilter.value||kindFilter.value?'这个筛选下暂无条目。':{current:'暂无正在办理或已固定的事项。',archive:'已结束的工作会出现在这里。',hidden:'没有已隐藏的事项。'}[tab];
 }
 return context=>{
  const project=context.project;
  let offset;
  if(id!==(project?.id||null)){
   rememberReading();
   clear();id=project?.id||null;storeKey='yanxu-work-panel:'+id;
   try{prefs=sessionPreferences.get(id)||JSON.parse(localStorage.getItem(storeKey))||{};}catch{prefs={};}
   if(typeof prefs!=='object'||Array.isArray(prefs))prefs={};
   open=prefs.open===true;offset=recallReading();setWidth(Number(prefs.width)||380);
  }
  projectTitle.textContent=project?.goal||'';
  entriesByKey=project?collectPanelItems(providers,context,onError):new Map();
  // Import explicit preferences from the earlier chat/side widget controls once per card.
  for(const {key,legacyKeys} of entriesByKey.values()){
   if(Object.hasOwn(prefs.positions||{},key)||prefs.imported?.[key])continue;
   try{
    const previous=legacyKeys.map(k=>localStorage.getItem(k)).find(v=>v!=null);
    if(!previous)continue;
    if(previous==='hidden')(prefs.positions||={})[key]='hidden';
    if(previous==='side')(prefs.positions||={})[key]='pinned';
    (prefs.imported||={})[key]=true;persist();
   }catch{}
  }
  if(expanded&&!entriesByKey.has(expanded))expanded=null;
  // A task that completed outside the panel goes to its normal archive.
  if(offset!==undefined&&expanded&&panelBucket(entriesByKey.get(expanded).item,preference(expanded),false)!==tab)expanded=null;
  draw();if(open&&offset!==undefined)entries.scrollTop=offset;
 };
}
