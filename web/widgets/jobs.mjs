import {boundAttempt} from './mandates.mjs';
import {request} from '../host.mjs';
import {environmentSpecification} from './environment.mjs';
import {createJobMaterials} from './materials.mjs';

const labels={awaiting_approval:'待科研负责人安排',waiting_dependency:'等待前置作业',queued:'已排队',running:'运行中',stopping:'正在停止',succeeded:'已完成',failed:'未完成',stopped:'已停止',interrupted:'服务中断'};
export function jobLabel(job){
 if(job.status==='waiting_dependency'){
  const dep=job.dependencies?.find(item=>item.status!=='succeeded');
  if(dep?.capability==='python.environment')return '等待项目环境 · '+(labels[dep.status]||dep.status);
 }
 return labels[job.status]||job.status;
}
export const activeJob=job=>['waiting_dependency','queued','running','stopping'].includes(job.status);
const roles={experiment:'实验主管',resources:'资源主管'};
function element(tag,text){const el=document.createElement(tag);if(text!=null)el.textContent=text;return el;}
function section(parent,title,value){
 const row=element('section');row.append(element('h3',title),element('pre',typeof value==='string'?value:JSON.stringify(value,null,2)));parent.append(row);
}
function button(text,click){const b=element('button',text);b.type='button';b.onclick=click;return b;}
const query=(id,job)=>new URLSearchParams({id,job});
export function jobCard(job,open){
 const card=element('article');card.className='experiment-order';card.dataset.hostJob=job.id;
 card.append(element('h4',job.title||job.capability),element('p',[...(job.deliveryTurns||[]),job.attempt&&'第 '+job.attempt+' 次',jobLabel(job),job.status==='running'&&job.progress?.message].filter(Boolean).join(' · ')));
 const controls=element('div');controls.className='experiment-controls';
 controls.append(button('查看作业',()=>open(job,job.historical?job.attempt:undefined)));card.append(controls);return card;
}
function panelJob(job,project,openJob){
 const done=!!job.receiptRef,attempt=job.attempt||1;
 const lanes=[];
 for(const dep of job.dependencies||[]){
  if(dep.capability!=='python.environment')continue;
  const env=project.environmentOrders?.find(o=>o.hostJobId===dep.id);
  lanes.push({role:'资源主管',state:[env?.id,labels[dep.status]||dep.status].filter(Boolean).join(' · ')});
 }
 lanes.push({role:roles[job.owner]||job.owner,state:jobLabel(job)});
 return {id:job.id+'/attempt/'+attempt,title:job.title||job.capability,
  detail:done?jobLabel(job):(job.progress?.message||jobLabel(job)),open:()=>openJob(job,done?attempt:undefined),
  panel:{stage:'experiment',kind:'work',state:done?'done':'active',label:'第 '+attempt+' 次',lanes,version:job.receiptRef||job.updatedAt},
  ...(done?{async renderBody(body,{signal}){
   const params=query(project.id,job.id);params.set('attempt',String(attempt));
   const response=await fetch('/api/jobs/receipt?'+params,{signal,cache:'no-store'});
   if(!response.ok)throw Error('无法读取本次回执');
   const receipt=await response.json();signal.throwIfAborted();
   if(!receipt.materials?.length && !receipt.receipt?.artifacts?.length){body.append(element('p','这次回执没有附加文件。'));return;}
   const view=createJobMaterials(receipt);signal.addEventListener('abort',view.close,{once:true});body.append(view.section);
  }}:{})};
}
export const jobWidgets={id:'host-job',select({project,hosted,openJob,panelReview,receipts=[],mandates=[]}){
 if(!hosted)return [];
 const bound=job=>boundAttempt(mandates,job);
 const jobs=(project.hostJobs||[]).filter(job=>job.capability!=='python.environment'&&!bound(job));
 if(panelReview){
  const items=jobs.map(job=>panelJob(job,project,openJob));
  const seen=new Set(items.map(item=>item.id));
  for(const receipt of receipts){
   if(receipt.capability==='python.environment'||receipt.projectId!==project.id||bound(receipt))continue;
   const item=panelJob(receipt,project,openJob);
   if(!seen.has(item.id)){items.push(item);seen.add(item.id);}
  }
  return items;
 }
 const newestReceipt=jobs.filter(job=>job.receiptRef).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
 return jobs.filter(job=>activeJob(job)||job.status==='awaiting_approval'||job===newestReceipt).map(job=>({
   id:job.id,title:job.title||job.capability,
   detail:job.status==='running'&&job.progress?.message?job.progress.message:jobLabel(job),open:()=>openJob(job)
 }));
}};

export function createJobInspector({projectId,changed}){
 const dialog=document.getElementById('hostJobBox'),body=dialog.querySelector('.job-details'),actions=dialog.querySelector('.job-actions'),error=dialog.querySelector('[role=status]');
 let displayed=null,version=0,timer,materials;
 dialog.addEventListener('close',()=>{clearTimeout(timer);materials?.close();displayed=null;version++;});
 function show(job){
  const same=displayed?.id===job.id&&displayed?.fingerprint===job.fingerprint;
  const scroll=same?body.scrollTop:0;
  materials?.close();materials=undefined;
  displayed=job;body.replaceChildren();actions.replaceChildren();error.textContent='';
  dialog.querySelector('h2').textContent=job.title||job.manifest?.title||job.capability;
  body.append(element('p',[roles[job.owner]||job.owner,jobLabel(job),job.attempt?'第 '+job.attempt+' 次尝试':''].filter(Boolean).join(' · ')));
  const spec=job.manifest,receipt=job.receipt;
  function folded(label){
   const details=element('details');details.append(element('summary',label));body.append(details);return details;
  }
  if(job.deliveryTurns?.length)body.append(element('p','交付给 '+job.deliveryTurns.join('、')));
  const decision=job.decisions?.findLast(d=>(d.attempt??job.attempt)===job.attempt&&
   ['run','retry','resume','verify','repair'].includes(d.action))??(job.attempt===1?job.authorization?.decision:null);
  if(decision?.actor==='director')body.append(element('p',['科研负责人安排执行',decision.sourceTurn,decision.reason].filter(Boolean).join(' · ')));
  if(receipt){
   if(receipt.reason)body.append(element('p',receipt.reason));
   if(job.status==='succeeded'&&(job.materials?.length||receipt.artifacts?.length)){
    materials=createJobMaterials(job);body.append(materials.section);
   }
   section(folded('完整运行回执'),'第 '+job.attempt+' 次尝试',receipt);
  }else if(job.progress?.message)body.append(element('p',job.progress.message));
  const scope=receipt?folded('本次执行的代码与授权范围'):body;
  if(spec&&['python.experiment','python.diagnostic'].includes(job.capability)){
   if(job.status==='awaiting_approval')scope.append(element('p','本机将以当前系统账号运行以下代码。程序可以使用该账号可访问的文件和网络。'));
   section(scope,'执行范围',[spec.environmentRef==='system'?'本机 Python':'项目环境 '+spec.environmentRef,...(spec.accelerator&&spec.accelerator!=='cpu'?['使用本机 '+spec.accelerator.toUpperCase()+' 作业时段']:[]),'最长 '+spec.timeoutSeconds+' 秒','收取 result.json'+(spec.outputs?.length?'、'+spec.outputs.join('、'):'')].join(' · '));
   section(scope,'输入 · input.json',spec.input);section(scope,job.capability==='python.diagnostic'?'诊断代码':'实验代码',spec.code);
  }else if(spec)section(scope,'本次授权范围',spec);
  const dependencies=job.dependencies||[];
  for(const dep of dependencies){
   const manifest=dep.manifest;
   if(dep.capability==='python.environment'&&manifest){
    const group=element('section');
    group.append(element('h3','所需环境 '+manifest.environmentRef+' · '+(labels[dep.status]||dep.status)),environmentSpecification(manifest.spec));
    scope.append(group);
   }
  }
  if(job.historical){body.scrollTop=scroll;return;}
  let manual;
  function control(action,label,bundle){
   const b=button(label,async()=>{
    b.disabled=true;const ticket=version;
    try{
     const args={projectId:job.projectId,id:job.id};
     if(action!=='stop')args.fingerprint=job.fingerprint;
     if(action!=='approve')args.expectedAttempt=job.attempt;
     if(bundle){
      args.expectedAttempt=job.attempt;
      args.dependencies=bundle.map(({id,fingerprint,attempt})=>({id,fingerprint,expectedAttempt:attempt}));
     }
     await request('jobs/'+action,args);
     if(ticket!==version)return;
     await changed(job.projectId);await refresh(ticket);
    }catch(e){if(ticket===version){error.textContent=e.message;b.disabled=false;}}
   });
   if(action==='stop')actions.append(b);
   else{
    if(!manual){manual=element('details');manual.append(element('summary','手动接管'));actions.append(manual);}
    manual.append(b);
   }
  }
  if(['awaiting_approval','waiting_dependency'].includes(job.status)){
   const pending=dependencies.filter(dep=>dep.status==='awaiting_approval');
   if(pending.length&&pending.every(dep=>dep.capability==='python.environment'&&dep.manifest?.spec)){
    control('approve',job.status==='awaiting_approval'?'授权环境和本次作业':'授权所需环境并接续作业',pending);
   }
   if(job.status==='awaiting_approval')control('approve',pending.length?'仅授权本次作业':'授权这份作业并运行');
  }
  if(['failed','stopped','interrupted'].includes(job.status))control('retry','按原范围重试');
  if(['awaiting_approval','waiting_dependency','queued','running'].includes(job.status))control('stop','停止这份作业');
  body.scrollTop=scroll;
 }
 // An authorized attempt can stop being the current one while the user
 // opens or refreshes the inspector. Keep its original question and receipt.
 async function lookup(job,attempt){
  const params=query(job.projectId,job.id);
  if(attempt===undefined){
   const current=await request('jobs/detail?'+params);
   if(!job.deliveryTurns)return current;
   if(!job.attempt||job.attempt===current.attempt)return {...current,deliveryTurns:job.deliveryTurns};
   attempt=job.attempt;
  }
  params.set('attempt',attempt);
  const receipt=await request('jobs/receipt?'+params);
  return {...receipt,historical:true,deliveryTurns:job.deliveryTurns||(job.operation&&job.sourceTurn?[job.sourceTurn]:[])};
 }
 async function refresh(ticket){
  clearTimeout(timer);const before=displayed;
  if(!before||projectId()!==before.projectId||!dialog.open)return;
  try{
   const job=await lookup(before);
   if(version!==ticket||!dialog.open)return;
   if(JSON.stringify(job)!==JSON.stringify(displayed))show(job);
  }catch(e){if(version===ticket)error.textContent=e.message;}
  if(ticket===version&&dialog.open&&activeJob(displayed))timer=setTimeout(()=>refresh(ticket),1000);
 }
 return async function open(job,attempt){
  const ticket=++version,id=projectId();clearTimeout(timer);
  if(!id||id!==job.projectId)return;
  materials?.close();
  const detail=await lookup(job,attempt);
  if(ticket!==version||projectId()!==id)return;
  show(detail);if(!dialog.open)dialog.showModal();
  if(activeJob(detail))timer=setTimeout(()=>refresh(ticket),1000);
 };
}
