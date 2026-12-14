import {modelKey,serviceKey,serviceAddress,serviceTitle} from './model-connections.mjs';

// Keep connection management and model activation distinct. Every "switch" shares the picker path.
export function createModelServices({profiles,connections,presets,choose,configure,remove,refresh,guard}){
 let signature='';
 function element(tag,text,className){
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(className)node.className=className;
  return node;
 }
 return function render(panel,busy){
  const rows=profiles.list(),preferred=profiles.defaultProfile()?.id,active=connections.current();
  const next=JSON.stringify([rows,preferred,busy,rows.map(row=>!!connections.tokenFor(row)),modelKey(active),profiles.temporary()]);
  if(next===signature)return;
  signature=next;
  const expanded=new Set(Array.from(panel.querySelectorAll('details[open]'),node=>node.dataset.id));
  panel.replaceChildren();
  if(profiles.temporary())panel.append(element('p','浏览器未能保存连接目录，本页关闭后改动会丢失。','preference-hint'));
  const services=new Map();
  for(const row of rows){
   const key=serviceKey(row);
   if(!services.has(key))services.set(key,[]);
   services.get(key).push(row);
  }
  function action(parent,label,fn,style){
   const button=element('button',label,style);button.type='button';button.disabled=busy;
   button.onclick=guard(fn);parent.append(button);return button;
  }
  function switchControl(parent,row){
   if(connections.isActive(row)){
    const state=element('span','当前使用','service-active');state.setAttribute('aria-current','true');parent.append(state);
   }else action(parent,connections.tokenFor(row)?'切换使用':'填写密钥并使用',()=>choose(row),'service-switch');
  }
  for(const [key,models] of services){
   const recent=profiles.recent().map(id=>models.find(row=>row.id===id)).find(Boolean);
   const row=models.find(connections.isActive)||recent||models.find(item=>item.id===preferred)||models[0];
   const service=element('section',null,'profile-entry'),heading=element('div',null,'preference-row');
   const title=serviceTitle(row,presets,rows),name=element('div',null,'service-name');
   service.setAttribute('aria-label',title);
   name.append(element('strong',title),element('span',row.model),element('small',serviceAddress(row)));
   heading.append(name);switchControl(heading,row);
   const detail=element('details');detail.dataset.id=models[0].id;
   detail.open=expanded.has(detail.dataset.id);
   detail.append(element('summary','管理连接'),element('small',row.protocol==='chat-completions'?'Chat Completions':'Anthropic Messages'));
   for(const item of models){
    const entry=element('div',null,'preference-row service-model');
    entry.append(element('span',item.model+(item.id===preferred?' · 默认预填':'')));
    const actions=element('div',null,'profile-actions');
    if(item!==row)switchControl(actions,item);
    if(item.id!==preferred)action(actions,'设为默认预填',async()=>{await profiles.setDefault(item.id);refresh();});
    if(actions.childElementCount)entry.append(actions);
    detail.append(entry);
   }
   const actions=element('div',null,'profile-actions');
   action(actions,'配置连接',()=>configure(row));
   action(actions,'移除连接',()=>remove(key));
   detail.append(actions);
   service.append(heading,detail);panel.append(service);
  }
 };
}
