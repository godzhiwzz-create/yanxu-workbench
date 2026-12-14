import {attachmentLimit,imageByteLimit} from './workflow/chat-attachments.mjs';

const images={png:'image/png',jpeg:'image/jpeg',jpg:'image/jpeg',webp:'image/webp'};
export function imageMime(file){return images[file.name.split('.').at(-1).toLowerCase()]||'';}

export function createComposerFiles({owner,drafts,changed,notify,locked}){
 const input=document.querySelector('#composerFiles'),tray=document.querySelector('#attachmentTray');
 const trigger=document.querySelector('#addMaterial'),menu=document.querySelector('#composerActions');
 const choose=document.querySelector('#pickFiles');
 const files=()=>drafts.get(owner()).files;
 const missing=()=>drafts.get(owner()).missing;
 function update(fields){drafts.change(owner(),fields);refresh();changed();}
 function chip(name,removeItem,action){
  const item=document.createElement('span'),label=document.createElement(action?'button':'span'),remove=document.createElement('button');
  item.className='file-chip';label.textContent=name;label.title=name;
  if(action){label.type='button';label.onclick=action;label.disabled=locked();label.className='file-reselect';}
  remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','移除 '+name);remove.disabled=locked();
  remove.onclick=removeItem;item.append(label,remove);tray.append(item);
 }
 function refresh(){
  tray.replaceChildren();
  const {retry}=drafts.get(owner());
  if(retry)chip('切换到另一份草稿 · '+retry.text.slice(0,18),()=>update({retry:undefined}),()=>{
   drafts.swap(owner());document.querySelector('#question').value=drafts.get(owner()).text;refresh();changed();
  });
  missing().forEach((name,i)=>chip('重新选择 · '+name,()=>update({missing:missing().filter((_,j)=>j!==i)}),()=>input.click()));
  for(const file of files())chip(file.name,()=>update({files:files().filter(f=>f!==file)}));
  tray.hidden=!tray.childElementCount;
 }
 function add(incoming){
  if(locked())return;
  const list=files().slice(),pending=missing().slice(),errors=[];
  for(const file of incoming){
   if(list.some(f=>f.name===file.name&&f.size===file.size&&f.lastModified===file.lastModified))continue;
   const image=imageMime(file),limit=image?imageByteLimit:24*1024*1024;
   if(!image&&!/\.(pdf|md|txt|csv)$/i.test(file.name)){errors.push(file.name+' 的格式暂不支持');continue;}
   if(!file.size||file.size>limit){errors.push(file.name+' 需要在 '+(limit/1024/1024)+' MiB 以内且非空');continue;}
   if(list.length>=attachmentLimit||list.reduce((n,f)=>n+f.size,0)+file.size>48*1024*1024){errors.push('每次最多 12 个附件、合计 48 MiB');break;}
   list.push(file);
   const index=pending.indexOf(file.name);if(index>=0)pending.splice(index,1);
  }
  update({files:list,missing:pending});notify(errors.join('；'));
 }
 function close(focus=false){menu.hidden=true;trigger.setAttribute('aria-expanded','false');if(focus)trigger.focus();}
 const actions=()=>[...menu.querySelectorAll('button')].filter(b=>!b.hidden&&!b.disabled);
 trigger.onclick=()=>{
  if(!menu.hidden){close(true);return;}
  menu.hidden=false;trigger.setAttribute('aria-expanded','true');actions()[0]?.focus();
 };
 menu.addEventListener('keydown',e=>{
  if(e.key==='Escape'){e.preventDefault();close(true);return;}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
  e.preventDefault();const items=actions(),i=items.indexOf(document.activeElement);
  items[e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
 });
 document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target)&&!trigger.contains(e.target))close();});
 document.addEventListener('focusin',e=>{if(!menu.contains(e.target)&&!trigger.contains(e.target))close();});
 choose.onclick=()=>{close(true);input.click();};
 input.onchange=()=>{add([...input.files]);input.value='';};
 const chat=document.querySelector('#chat');
 chat.addEventListener('dragover',e=>{if([...e.dataTransfer.types].includes('Files'))e.preventDefault();});
 chat.addEventListener('drop',e=>{if(e.dataTransfer.files.length){e.preventDefault();add(e.dataTransfer.files);}});
 chat.addEventListener('paste',e=>{if(e.clipboardData?.files.length){e.preventDefault();add(e.clipboardData.files);}});
 return {files,refresh,close,missing};
}
export async function imagePacket(file){
 const preview=new Image(),url=URL.createObjectURL(file);
 try{preview.src=url;await preview.decode();}
 catch{throw Error('无法解码「'+file.name+'」，请检查图片是否完整。');}
 finally{URL.revokeObjectURL(url);}
 const base64=await new Promise((resolve,reject)=>{
  const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.onerror=()=>reject(Error('无法读取 '+file.name));reader.readAsDataURL(file);
 });
 return {kind:'image',name:file.name,mime:imageMime(file),base64};
}
