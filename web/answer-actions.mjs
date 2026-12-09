import {hosted,request} from './host.mjs';

const icons={
 copy:'M8 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zm2-3V4a1 1 0 0 1 1-1h9a2 2 0 0 1 2 2v9',
 thumb:'M7 10v10H3V10h4zm0 0 5-6c1-1 3-1 3 1l-1 4h5a2 2 0 0 1 2 2l-2 7a3 3 0 0 1-3 2h-5l-4-2',
 check:'m5 12 4 4L19 6'
};
function actionButton(label,icon){
 const button=document.createElement('button'),ns='http://www.w3.org/2000/svg';
 button.type='button';button.title=label;button.setAttribute('aria-label',label);
 const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
 svg.setAttribute('aria-hidden','true');svg.setAttribute('viewBox','0 0 24 24');svg.classList.add('icon');
 path.setAttribute('d',icons[icon]);svg.append(path);button.append(svg);
 return button;
}

export async function copyPlainText(text){
 try{await navigator.clipboard.writeText(text);return;}catch{/* Older or restricted browsers can copy a user selection. */}
 const field=document.createElement('textarea'),previous=document.activeElement;
 field.className='sr';field.value=text;field.readOnly=true;
 document.body.append(field);
 try{
  field.focus({preventScroll:true});field.select();
  if(!document.execCommand('copy'))throw Error('浏览器未允许复制，请选中回答正文复制。');
 }finally{field.remove();previous?.focus({preventScroll:true});}
}

function localKey(projectId,turnId){return 'yanxu-answer-feedback/'+encodeURIComponent(projectId)+'/'+encodeURIComponent(turnId);}

export function createAnswerActions(container){
 const projects=new Map();
 let current;
 function sync(state,turnId){
  if(current!==state)return;
  for(const bar of container.querySelectorAll('.answer-actions')){
   if(bar.dataset.project!==state.id||(turnId&&bar.dataset.turn!==turnId))continue;
   paint(bar,state);
  }
 }
 function paint(bar,state){
  const turnId=bar.dataset.turn;
  for(const btn of bar.querySelectorAll('[data-rating]')){
   btn.setAttribute('aria-pressed',String(btn.dataset.rating===state.ratings.get(turnId)));
   btn.setAttribute('aria-disabled',String(state.pending.has(turnId)));
  }
 }
 function load(state){
  if(state.loading)return state.loading;
  state.loading=request('feedback?id='+encodeURIComponent(state.id)).then(({ratings})=>{
   state.ratings=new Map(Object.entries(ratings));state.loaded=true;sync(state);
  }).finally(()=>{state.loading=null;});
  return state.loading;
 }
 function refreshHosted(){
  if(hosted&&current&&!current.pending.size)void load(current).catch(()=>{}); // A click retries a failed read.
 }
 document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible')refreshHosted();
 });
 function localRating(state,turnId){
  const value=localStorage.getItem(localKey(state.id,turnId));
  if(value==='up'||value==='down')state.ratings.set(turnId,value);
  else state.ratings.delete(turnId);
 }
 window.addEventListener('storage',event=>{
  if(hosted||!current||event.storageArea!==localStorage)return;
  for(const bar of container.querySelectorAll('.answer-actions')){
   if(event.key===null||event.key===localKey(current.id,bar.dataset.turn)){
    localRating(current,bar.dataset.turn);paint(bar,current);
   }
  }
 });

 return function answerActions(projectId,turnId,answer){
  if(current?.id!==projectId){
   if(!projects.has(projectId))projects.set(projectId,{id:projectId,ratings:new Map(),pending:new Set(),loaded:false,loading:null});
   current=projects.get(projectId);
   refreshHosted();
  }
  const state=current;
  if(!hosted){try{localRating(state,turnId);}catch{/* Writes report storage failures at the control. */}}
  const bar=document.createElement('div'),note=document.createElement('span');
  bar.className='answer-actions';bar.dataset.project=projectId;bar.dataset.turn=turnId;
  bar.setAttribute('role','group');bar.setAttribute('aria-label','回答操作');
  note.className='answer-action-note';note.setAttribute('role','status');
  let timer;
  const copy=actionButton('复制回答','copy'),copyPath=copy.querySelector('path');
  function announce(message,copied=false){
   clearTimeout(timer);note.textContent=message;
   copyPath.setAttribute('d',copied?icons.check:icons.copy);
   timer=setTimeout(()=>{note.textContent='';copyPath.setAttribute('d',icons.copy);},copied?2200:3600);
  }
  copy.onclick=async()=>{
   try{await copyPlainText(answer);announce('已复制',true);}
   catch{announce('复制失败，请选中回答正文复制。');}
  };
  bar.append(copy);
  for(const [rating,label] of [['up','有用'],['down','无用']]){
   const btn=actionButton(label,'thumb');btn.dataset.rating=rating;
   btn.onclick=async()=>{
    if(state.pending.has(turnId))return;
    state.pending.add(turnId);sync(state,turnId);
    try{
     if(hosted&&(!state.loaded||state.loading))await load(state);
     if(!hosted)localRating(state,turnId);
     const next=state.ratings.get(turnId)===rating?null:rating;
     if(hosted)await request('feedback',{id:projectId,turnId,rating:next});
     else if(next)localStorage.setItem(localKey(projectId,turnId),next);
     else localStorage.removeItem(localKey(projectId,turnId));
     if(next)state.ratings.set(turnId,next);else state.ratings.delete(turnId);
     announce(next?'已标为'+label:'已撤销反馈');
    }catch{announce('反馈未保存，请重试。');}
    finally{state.pending.delete(turnId);sync(state,turnId);}
   };
   bar.append(btn);
  }
  bar.append(note);paint(bar,state);
  return bar;
 };
}
