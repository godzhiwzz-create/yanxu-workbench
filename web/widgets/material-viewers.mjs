import {answerElement} from '../markdown.js';
import {loadPdfReader} from '../literature.js';
import {showPdfPages} from './pdf-pages.mjs';
import {tablePreview} from './table-preview.mjs';

function element(document,tag,text){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 return node;
}

function showTable(view,raw,material,complete){
 const document=view.ownerDocument;
 const preview=complete&&tablePreview(raw,material.mediaType==='text/tab-separated-values'?'\t':',');
 if(!preview){
  view.append(element(document,'p','表格源文件'),element(document,'pre',raw));
  return;
 }
 const scroll=element(document,'div');scroll.className='material-table';scroll.tabIndex=0;scroll.setAttribute('aria-label',material.name);
 const table=element(document,'table'),head=table.createTHead().insertRow(),rows=table.createTBody();
 for(const label of preview.rows[0]){const th=element(document,'th',label);th.scope='col';head.append(th);}
 for(const fields of preview.rows.slice(1)){const tr=rows.insertRow();for(const field of fields)tr.insertCell().textContent=field;}
 scroll.append(table);view.append(scroll);
 if(preview.more)view.append(element(document,'small','显示前 50 条记录'));
 const original=element(document,'details');original.append(element(document,'summary','表格源文件'),element(document,'pre',raw));view.append(original);
}

function textViewer(presentation){
 return async({open,document,signal,material})=>{
  const blob=await (await open()).blob(),limit=96*1024;
  const complete=blob.size<=limit;
  const bytes=await blob.slice(0,limit).arrayBuffer();signal.throwIfAborted();
  const raw=new TextDecoder().decode(bytes,{stream:!complete}),view=element(document,'div');
  if(!complete)view.append(element(document,'p','这里显示开头 96 KiB，下载可查看完整原文。'));
  if(presentation==='markdown'&&complete)view.append(answerElement(raw));
  else if(presentation==='table')showTable(view,raw,material,complete);
  else view.append(element(document,'pre',raw));
  return view;
 };
}

function mediaViewer(tag){
 return async({material,open,signal,document})=>{
  const blob=await (await open()).blob();signal.throwIfAborted();
  const node=element(document,tag),box=element(document,'div'),isVideo=tag==='video';
  box.append(node);
  if(isVideo){node.controls=true;node.playsInline=true;node.preload='metadata';node.setAttribute('aria-label',material.name);}
  else node.alt=material.name;
  const url=URL.createObjectURL(blob.slice(0,blob.size,material.mediaType));
  node.onerror=()=>{if(!signal.aborted)box.replaceChildren(element(document,'p','浏览器无法解码这个文件，可下载原件查看。'));};
  signal.addEventListener('abort',()=>{
   node.onerror=null;
   if(isVideo)node.pause();
   node.removeAttribute('src');
   if(isVideo)node.load();
   URL.revokeObjectURL(url);
  },{once:true});
  node.src=url;return box;
 };
}

const builtins=[
 {id:'text',render:textViewer('text')},{id:'json',render:textViewer('text')},
 {id:'markdown',render:textViewer('markdown')},{id:'table',render:textViewer('table')},
 {id:'image',accepts:f=>f.mediaType.startsWith('image/'),render:mediaViewer('img')},
 {id:'video',accepts:f=>f.mediaType.startsWith('video/'),render:mediaViewer('video')},
 {id:'pdf',accepts:f=>f.mediaType==='application/pdf',async render({material,open,signal,document,width}){
  const blob=await (await open()).blob();signal.throwIfAborted();
  return showPdfPages(blob,material,signal,{ownerDocument:document,clientWidth:width},loadPdfReader);
 }}
];

// An installed viewer receives a scoped original-file reader and an abort signal for its entire lifetime.
export function createMaterialViewers(additions=[]){
 const installed=new Map();
 for(const {id,render,accepts} of [...builtins,...additions]){
  if(typeof id!=='string'||!id.trim()||typeof render!=='function')throw Error('材料查看器需要名称和 render 函数。');
  if(accepts!==undefined&&typeof accepts!=='function')throw Error('查看器 accepts 必须为格式匹配函数。');
  if(installed.has(id))throw Error('材料查看器名称已注册：'+id);
  installed.set(id,{render,accepts});
 }
 return Object.freeze({get(id,format){
  const entry=installed.get(id);
  return entry&&(!entry.accepts||entry.accepts(format))?entry.render:undefined;
 }});
}

export const materialViewers=createMaterialViewers();
