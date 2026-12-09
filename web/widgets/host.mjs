// Each provider selects zero or more items for the active conversation.
export function createWidgetHost({providers,chat,side,list,closed,hiddenItems,afterMove,onError}){
 const preferences=new Map(),mounted=new Map();
 let projectId;
 function element(tag,text){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  return node;
 }
 function control(row,label,run){
  const button=element('button',label);
  button.type='button';button.onclick=run;row.append(button);return button;
 }
 function keyFor(provider,id){
  return 'yanxu-widget:'+JSON.stringify([projectId,provider.id,id]);
 }
 function position(record){
  const {key,provider,item}=record;
  let value=preferences.get(key);
  if(value===undefined){
   try{
    value=localStorage.getItem(key);
    if(value===null&&provider.legacyPlacementKey)value=localStorage.getItem(provider.legacyPlacementKey(projectId,item.id));
   }catch{}
  }
  if(['side','chat','hidden'].includes(value))return value;
  return item.defaultPlacement==='side'?'side':'chat';
 }
 function visibility(){
  chat.hidden=!chat.childElementCount;
  closed.hidden=!hiddenItems.childElementCount;
  side.hidden=!list.childElementCount&&closed.hidden;
 }
 function move(record,to){
  preferences.set(record.key,to);
  try{localStorage.setItem(record.key,to);}catch{}
  paint(record);
  visibility();
  afterMove?.(to,record.row.querySelector('.widget-title'));
 }
 function paint(record){
  const {row,item,provider}=record;
  record.controller?.abort();
  row.replaceChildren();
  const where=position(record);
  if(where==='hidden'){
   row.append(element('span',item.title));
   control(row,'恢复到侧栏',()=>move(record,'side'));
   hiddenItems.append(row);return;
  }
  const title=item.open?control(row,item.title,async event=>{
   try{await item.open(event.currentTarget);}catch(error){onError(provider.id,error);}
  }):element('span',item.title);
  if(!item.open)row.append(title);
  title.className='widget-title';
  if(item.detail){
   title.title=item.detail;
   if(where==='chat')title.append(element('small',item.detail));
  }
  control(row,where==='side'?'移回对话':'移到侧栏',()=>move(record,where==='side'?'chat':'side'));
  control(row,provider.closeLabel||'关闭挂件',()=>move(record,'hidden'));
  (where==='side'?list:chat).append(row);
  if(item.renderBody){
   const body=element('div');body.className='widget-body';row.append(body);
   record.controller=new AbortController();
   try{item.renderBody(body,{placement:where,signal:record.controller.signal});}
   catch(error){record.controller.abort();body.remove();onError(provider.id,error);}
  }
 }
 function clear(){
  for(const {controller,row} of mounted.values()){controller?.abort();row.remove();}
  mounted.clear();
 }
 const ids=new Set();
 for(const provider of providers){
  if(!provider?.id||ids.has(provider.id)||typeof provider.select!=='function')throw Error('挂件注册需要唯一标识和 select 函数');
  ids.add(provider.id);
 }
 return function update(context){
  if(projectId!==context.project?.id)closed.open=false;
  clear();projectId=context.project?.id;
  if(projectId)for(const provider of providers){
   try{
    for(const item of provider.select(context)){
     if(typeof item?.id!=='string'||!item.id||typeof item.title!=='string'||!item.title)throw Error('挂件实例缺少标识或标题');
     const key=keyFor(provider,item.id);
     if(mounted.has(key))throw Error('同一类型的挂件实例标识重复');
     const row=element('div');row.className='widget-row';
     row.setAttribute('role','group');row.setAttribute('aria-label',item.title);
     const record={provider,item,key,row};mounted.set(key,record);paint(record);
    }
   }catch(error){onError(provider.id,error);}
  }
  visibility();
 };
}
