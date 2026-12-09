// The endpoint and protocol determine which page-local credential may be used.
export function serviceKey({provider,base,protocol}){
 return JSON.stringify([provider,new URL(base).href,protocol]);
}

export function modelGroups(profiles,presets,query=''){
 const catalog=new Map(),saved=profiles.list();
 const modelKey=row=>JSON.stringify([serviceKey(row),row.model]);
 for(const row of saved)catalog.set(modelKey(row),row);
 for(const row of saved){
  const preset=presets[row.provider];
  if(!preset?.base||serviceKey(row)!==serviceKey({...preset,provider:row.provider}))continue;
  for(const model of preset.models||[]){
   const entry={provider:row.provider,base:row.base,protocol:row.protocol,model};
   if(!catalog.has(modelKey(entry)))catalog.set(modelKey(entry),entry);
  }
 }
 const term=query.trim().toLowerCase(),groups=new Map(),seen=new Set();
 function add(label,row){
  if(!row||seen.has(modelKey(row)))return;
  seen.add(modelKey(row));
  if(!groups.has(label))groups.set(label,[]);
  groups.get(label).push(row);
 }
 if(!term){
  for(const id of profiles.favorites())add('收藏',saved.find(row=>row.id===id));
  for(const id of profiles.recent())add('最近使用',saved.find(row=>row.id===id));
 }
 for(const row of catalog.values()){
  const label=presets[row.provider].name;
  if([label,row.provider,row.model,row.base].some(value=>value.toLowerCase().includes(term)))add(label,row);
 }
 return groups;
}

export function createModelPicker({dialog,query,list,profiles,presets,current,connected,choose,guard}){
 function button(label){
  const node=document.createElement('button');node.type='button';node.textContent=label;return node;
 }
 function render(){
  list.replaceChildren();
  for(const [label,rows] of modelGroups(profiles,presets,query.value)){
   const section=document.createElement('section'),heading=document.createElement('h3');
   heading.textContent=label;section.append(heading);list.append(section);
   for(const row of rows){
    const line=document.createElement('div');line.className='picker-row';
    const pick=button(''),name=document.createElement('strong'),detail=document.createElement('small');
    name.textContent=row.model;
    const active=current();
    const selected=!!active&&serviceKey(active)===serviceKey(row)&&active.model===row.model;
    if(selected)pick.setAttribute('aria-current','true');
    detail.textContent=[presets[row.provider].name,new URL(row.base).host,selected?'当前使用':connected(row)?'':'需填写密钥'].filter(Boolean).join(' · ');
    pick.className='picker-choice';pick.append(name,detail);pick.onclick=guard(()=>choose(row));
    const favorite=profiles.favorites().includes(row.id);
    const star=button(favorite?'★':'☆');star.className='picker-star';star.setAttribute('aria-pressed',String(favorite));
    star.setAttribute('aria-label','收藏 '+row.model);
    star.onclick=guard(async()=>{
     const id=row.id||await profiles.save(row);
     await profiles.toggleFavorite(id);render();
     Array.from(list.querySelectorAll('[data-profile]')).find(el=>el.dataset.profile===id)?.focus();
    });
    if(row.id)star.dataset.profile=row.id;
    line.append(pick,star);section.append(line);
   }
  }
  if(!list.childElementCount){
   const empty=document.createElement('p');empty.textContent=query.value.trim()?'没有匹配的模型':'连接一个服务商后，即可在这里切换模型。';
   list.append(empty);
  }
 }
 query.oninput=render;
 dialog.addEventListener('keydown',event=>{
  const choices=Array.from(list.querySelectorAll('.picker-choice'));
  if(!choices.length)return;
  if(event.target===query&&event.key==='Enter'){event.preventDefault();choices[0].click();return;}
  if(!['ArrowDown','ArrowUp'].includes(event.key))return;
  event.preventDefault();const index=choices.indexOf(document.activeElement);
  const next=index<0?(event.key==='ArrowDown'?0:choices.length-1):(index+(event.key==='ArrowDown'?1:-1)+choices.length)%choices.length;
  choices[next].focus();
 });
 return {open(){query.value='';render();dialog.showModal();query.focus();},refresh(){if(dialog.open)render();}};
}
