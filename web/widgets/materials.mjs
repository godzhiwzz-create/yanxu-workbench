import {materialFormats} from '../workflow/material-formats.mjs';
import {materialViewers} from './material-viewers.mjs';

function element(tag,text){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 return node;
}

// A source owns its download route and original-file checks. The host owns selection, errors and cancellation.
export function createMaterialList(materials,{source,formats=materialFormats,viewers=materialViewers,title='材料'}){
 const section=element('section'),panel=element('div');
 section.className='job-materials';panel.className='material-preview';panel.hidden=true;
 section.append(element('h3',title));
 let active,controller;
 function close(){
  controller?.abort();controller=undefined;
  active?.setAttribute('aria-expanded','false');active=undefined;
  panel.replaceChildren();panel.hidden=true;
 }
 for(const material of materials){
  if(!material?.name)continue;
  const row=element('div');row.className='material-row';
  const link=element('a','下载');link.href=source.downloadUrl(material);link.download=material.name;
  link.setAttribute('aria-label','下载 '+material.name);
  row.append(element('span',material.name));

  const format=formats.resolve(material.name);
  // Explicit receipt metadata takes precedence over assumptions made by a newer/older client.
  const matches=(material.formatId===undefined||material.formatId===format.id)
   &&(material.kind===undefined||material.kind===format.kind)
   &&(material.mediaType===undefined||material.mediaType===format.mediaType);
  const render=matches&&format.viewer&&viewers.get(format.viewer,format);
  if(render){
   const button=element('button','预览');button.type='button';
   button.setAttribute('aria-label','预览 '+material.name);button.setAttribute('aria-expanded','false');
   button.onclick=async()=>{
    const wasOpen=active===button;close();if(wasOpen)return;
    active=button;button.setAttribute('aria-expanded','true');
    const request=new AbortController(),signal=request.signal;controller=request;
    panel.hidden=false;panel.replaceChildren(element('p','正在读取 '+material.name+'…'));row.after(panel);
    try{
     const open=async()=>{
      signal.throwIfAborted();
      const response=await source.open(material,signal);signal.throwIfAborted();
      if(!response.ok)throw Error('工作台未能读取这份材料。');
      return response;
     };
     const content=await render({material:{...material,formatId:format.id,kind:format.kind,mediaType:format.mediaType},
      open,signal,document:panel.ownerDocument,width:panel.clientWidth});
     signal.throwIfAborted();
     if(!content||typeof content.nodeType!=='number')throw Error('查看器未返回可展示的内容。');
     panel.replaceChildren(content);
    }catch{
     if(!signal.aborted){
      request.abort();panel.replaceChildren(element('p','预览未能打开，可重新预览或下载原件。'));
     }
    }
   };
   row.append(button);
  }else row.append(element('small','下载原件查看'));
  row.append(link);section.append(row);
 }
 return {section,close};
}

export function createJobMaterials(job,{formats=materialFormats,viewers=materialViewers}={}){
 function downloadUrl(material){
  const query=new URLSearchParams({id:job.projectId,job:job.id,attempt:job.attempt,name:material.name});
  const original=new URL('/api/jobs/artifact?'+query,location.origin);
  // Older receipts provide only file names. New receipts may include a verified download route.
  if(material.downloadUrl){
   try{
    const provided=new URL(material.downloadUrl,location.origin);
    if(provided.origin===original.origin&&provided.pathname===original.pathname&&
       [...query].every(([key,value])=>provided.searchParams.getAll(key).length===1&&provided.searchParams.get(key)===value))return provided.href;
   }catch{/* The job still identifies the original artifact. */}
  }
  return original.href;
 }
 const source={downloadUrl,open:(material,signal)=>fetch(downloadUrl(material),{signal,cache:'no-store',mode:'same-origin',redirect:'error'})};
 return createMaterialList(job.materials?.length?job.materials:job.receipt?.artifacts||[],{source,formats,viewers,title:'交付材料'});
}
