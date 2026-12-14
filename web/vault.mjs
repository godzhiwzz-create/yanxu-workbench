import {mountKnowledgeUI} from './knowledge-ui.js';
import {browserVault,readerNode} from '../app/workflow/vault.mjs';
import {hosted,request} from './host.mjs';

const isVault=()=>location.hash==='#knowledge'||location.hash.startsWith('#knowledge/');
export function createVault({projects,saveReaderProject,defaultCatalog,onProject,getQueue}){
 let local,opened=false,timer;
 const source=hosted?{
  catalog:()=>request('library'),
  async note(ref){
   const n=await request('library?ref='+encodeURIComponent(ref));
   if(/^[a-f0-9]{64}$/.test(n.original||''))n.pdfUrl='/originals/'+n.original+'.pdf';
   return n;
  },
  scope:(ref,key)=>request('library?'+new URLSearchParams({ref,scope:key}))
 }:{
  catalog:()=>{local=browserVault(projects());return local.catalog();},
  async note(ref){
   // Browser bookmarks keep the origin tuple; hosted citations use its SHA-256.
   const hash=await globalThis.crypto?.subtle?.digest('SHA-256',new TextEncoder().encode(ref));
   const publishedRef=hash&&Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
   return local.note(ref,publishedRef);
  },
  scope:(ref,key)=>local.scope(ref,key)
 };
 async function readerProject(id){
  const p=hosted?await request('project?id='+encodeURIComponent(id)):projects().find(p=>p.id===id);
  if(!p?.cp)throw Error('找不到保存这份笔记的项目。');return p;
 }
 source.readerNotes=async(note,id)=>{
  const node=readerNode(await readerProject(id),note.origin);
  return [...(node.humanAnnotations||[]),...(node.human_annotations||[])];
 };
 source.attachReaderNote=async(note,id,attachment)=>{
  const p=structuredClone(await readerProject(id)),node=readerNode(p,note.origin);
  const existing=node.humanAnnotations||[];
  if(existing.some(item=>item.title===attachment.title&&item.body===attachment.body))return;
  node.humanAnnotations=[...existing,attachment];
  await saveReaderProject(p);
 };
 function hrefFor(ref,view={}){
  const params=new URLSearchParams();
  if(ref)params.set('ref',ref);
  if(view.topic)params.set('topic',view.topic);
  if(view.section)params.set('section',view.section);
  return params.size?'#knowledge/'+params:'#knowledge';
 }
 const ui=mountKnowledgeUI(document.getElementById('vault'),{source,onOpenProject:onProject,
  hrefFor,onSelect:(ref,view)=>{const hash=hrefFor(ref,view);if(location.hash===hash)void ui.show(ref,view);else location.hash=hash;},
  storageKey:'yanxu.vault.saved.'+(hosted?'host':'browser')});
 function syncQueue(){if(opened&&getQueue)ui.setQueue(getQueue());}
 function refresh(){if(opened&&!document.hidden){syncQueue();void ui.refreshCatalog();}}
 document.addEventListener('visibilitychange',refresh);
 return {isVault,refresh,syncQueue,revealQueue:ui.revealQueue,browse(){ui.browse();void ui.refreshCatalog(true);},async route(){
  const visible=isVault(),entering=visible&&!opened;opened=visible;
  clearInterval(timer);
  if(visible&&hosted)timer=setInterval(refresh,12000);
  if(visible){
   syncQueue();
   const params=new URLSearchParams(location.hash.slice(11));
   await ui.show(params.get('ref'),{refresh:entering,...(entering&&defaultCatalog?{onlySaved:defaultCatalog()==='saved'}:{}),topic:params.get('topic'),section:params.get('section')});
  }
 }};
}
