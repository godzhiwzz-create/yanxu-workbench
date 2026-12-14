// Receipts belong to a job attempt and its original conversation. Rendering them has no execution side effects.
export const receiptDeliveryKey=item=>JSON.stringify([item.receiptRef,item.operation||'']);
const controlKey=(item,control)=>control+receiptDeliveryKey(item);
const roles={resources:'资源主管',experiment:'实验主管'};
const outcomes={succeeded:'已完成',failed:'未完成',interrupted:'已中断',stopped:'已停止'};
const duration=ms=>ms<1000?ms+' 毫秒':ms<60000?(ms/1000).toFixed(1)+' 秒':(ms/60000).toFixed(1)+' 分钟';
export function turnTimingSummary(timing){
 if(!timing||!Number.isFinite(timing.coveredMs))return '';
 const names={materialsMs:'资料查阅与归档',resourcesMs:'环境办理',experimentMs:'实验编制与核验'};
 const rows=Object.entries(names).filter(([key])=>Number.isFinite(timing[key])).map(([key,label])=>label+' '+duration(timing[key]));
 return rows.join(' · ')+'。这些环节有工作发生的总时长为 '+duration(timing.coveredMs)+'，并行时段只计一次。';
}
function updateTiming(article,item){
 if(!item.timing)return;
 let details=article.querySelector('.job-reply-timing');
 if(!details){
  details=document.createElement('details');details.className='job-reply-timing';details.dataset.receipt=controlKey(item,'timing');
  const summary=document.createElement('summary');summary.textContent='执行用时';details.append(summary,document.createElement('p'));article.querySelector('.job-reply-details').append(details);
 }
 const fields=[['排队至开工','queueMs'],['其中等待前置作业','dependencyWaitMs'],['作业执行','executionMs']];
 if(item.operation)fields.push(['完成至原回执首次可见确认','receiptToVisibleMs']);
 if(item.reviewState)fields.push(['完成至开始本次解读','receiptToReviewStartMs'],['本次解读','reviewMs']);
 details.lastChild.textContent=fields.map(([label,key])=>label+' '+(Number.isFinite(item.timing[key])?duration(item.timing[key]):'未记录')).join(' · ');
}
export function receiptSlot(turn,index){
 const slot=document.createElement('div');
 slot.className='job-replies';slot.setAttribute('aria-live','polite');
 if(turn){slot.dataset.turn=turn.id||'Q'+(index+1);if(turn.operation)slot.dataset.operation=turn.operation;}
 return slot;
}
function updateReading(article,item,readResult){
 const prior=article.querySelector('.job-reply-reading');
 const state=item.interpretation||item.reviewState||'';
 if(prior?.dataset.state===state)return;
 prior?.remove();
 if(!item.operation||!(item.canReview??(item.owner==='experiment'&&item.status==='succeeded')))return;
 const line=document.createElement('div');line.className='job-reply-reading';line.dataset.state=state;
 if(item.interpretation){
  const label=document.createElement('strong');const ownerReport=item.interpretationScope==='mandate_report';label.textContent=item.interpretationScope==='mandate_review'?'科研负责人 · 原单验收':ownerReport?'实验主管 · 实测回报':'科研负责人 · 回执解读';
  const text=document.createElement('p');text.textContent=item.interpretation;const scope=document.createElement('small');scope.textContent=(ownerReport||item.interpretationScope==='mandate_review')?'详见原工单的回报与证据引用。':'依据本次作业回执。模型尚未核对原始材料及跨次对照。';line.append(label,text,scope);
 }else if(item.reviewState==='reading'){
  line.textContent='科研负责人正在阅读回执…';
 }else{
  const read=document.createElement('button');read.type='button';read.className='citation';
  read.dataset.receipt=controlKey(item,'read');
  read.textContent=item.reviewState?'重新解读回执':'请负责人解读';read.onclick=()=>readResult(item);line.append(read);
 }
 article.append(line);
}
export function renderJobReplies(container,projectId,receipts,openJob,readResult,mandates=[]){
 const slots=[...container.querySelectorAll('.job-replies')];
 const other=slots.find(slot=>!slot.dataset.turn);
 if(!other)return;
 const operations=new Map(slots.filter(s=>s.dataset.operation).map(s=>[s.dataset.operation,s]));
 const turns=new Map(slots.filter(s=>s.dataset.turn).map(s=>[s.dataset.turn,s]));
 const existing=new Map([...container.querySelectorAll('[data-receipt-ref]')].map(el=>[el.dataset.deliveryKey,el]));
 const byDraft=new Map(mandates.flatMap(m=>(m.reportRefs||[]).map(ref=>[ref,m])));
 // Group earlier receipts only within the same discussion. An independent
 // retry of a shared job is not a supplement to its earlier mandate.
 const mandateFor=item=>{
  const mandate=byDraft.get(item.draftRef);
  return mandate&&JSON.stringify([mandate.ref,item.operation||item.sourceTurn]);
 };
 const newest=new Map();
 for(const item of receipts){
  const mandate=mandateFor(item);
  if(item.projectId!==projectId||!mandate||item.capability==='python.environment')continue;
  const prior=newest.get(mandate);
  if(!prior||item.finishedAt>prior.finishedAt||item.finishedAt===prior.finishedAt&&item.attempt>prior.attempt)newest.set(mandate,item);
 }
 for(const item of receipts){
  if(item.projectId!==projectId)continue;
  const slot=(item.operation?operations.get(item.operation):turns.get(item.decidedInTurn||item.sourceTurn))||other;
  let dest=slot;
  const latest=newest.get(mandateFor(item));
  if(item.capability==='python.environment'||latest&&latest.receiptRef!==item.receiptRef){
   dest=slot.querySelector(':scope > .execution-receipts');
   if(!dest){
    dest=document.createElement('details');dest.className='execution-receipts';
    dest.dataset.receipt='group'+JSON.stringify([projectId,slot.dataset.turn||'',slot.dataset.operation||'']);
    dest.append(document.createElement('summary'));slot.append(dest);
   }
  }
  const found=existing.get(receiptDeliveryKey(item));
  if(found){existing.delete(receiptDeliveryKey(item));if(found.parentElement!==dest)dest.append(found);updateReading(found,item,readResult);updateTiming(found,item);continue;}
  const article=document.createElement('article');article.className='job-reply';
  article.dataset.receiptRef=item.receiptRef;article.dataset.deliveryKey=receiptDeliveryKey(item);
  const speaker=document.createElement('p');speaker.className='job-reply-by';
  speaker.textContent=(roles[item.owner]||item.owner)+' · '+(slot===other?'项目作业回执':'作业回执');
  const title=document.createElement('p');title.className='job-reply-title';
  title.textContent=item.title+' · '+(outcomes[item.status]||item.status);
  article.append(speaker,title);
  const lines=(item.values||[]).map(point=>point.name+' = '+point.value);
  if(item.execution){
   const {environmentRef,runtimeName,runtimeVersion,pythonVersion}=item.execution;
   const runtime=[runtimeName||(pythonVersion?'Python':''),runtimeVersion||pythonVersion].filter(Boolean).join(' ');
   lines.unshift('实际环境 '+environmentRef+(runtime?' / '+runtime:''));
  }
  if(item.delivery){
   const {declaredCount,publishedCount,reportedGeneratedCount}=item.delivery;
   const counts=[];
   if(Number.isInteger(declaredCount))counts.push('约定 '+declaredCount+' 份');
   if(Number.isInteger(publishedCount))counts.push('已发布 '+publishedCount+' 份');
   if(Number.isInteger(reportedGeneratedCount))counts.push('程序自报生成 '+reportedGeneratedCount+' 份');
   else if(publishedCount>0)counts.push('生成总数未核实');
   if(counts.length)lines.push('附加文件：'+counts.join('，'));
  }
  const full=document.createElement('details');full.className='job-reply-details';full.dataset.receipt=controlKey(item,'details');
  const toggle=document.createElement('summary');toggle.textContent='回执详情';full.append(toggle);
  for(const issue of item.resultOverview?.issues||[]){const note=document.createElement('p');note.textContent=issue.path+' · '+issue.message;(issue===item.resultOverview.issues[0]?article:full).append(note);}
  if(item.reason){const reason=document.createElement('p');reason.textContent=item.reason;article.append(reason);}
  if(lines.length){const detail=document.createElement('p');detail.className='job-reply-values';detail.textContent=lines.join(' · ');full.append(detail);}
  const see=document.createElement('button');see.type='button';see.className='citation';
  see.dataset.receipt=controlKey(item,'attempt');
  see.textContent='查看第 '+item.attempt+' 次回执'+(item.fileCount?'与 '+item.fileCount+' 份材料':'');
  see.onclick=()=>openJob(item,item.attempt);
  full.append(see);article.append(full);updateReading(article,item,readResult);updateTiming(article,item);dest.append(article);
 }
 for(const item of existing.values())item.remove();
 for(const group of container.querySelectorAll('.execution-receipts')){
  const count=group.querySelectorAll('[data-receipt-ref]').length;
  if(count)group.firstChild.textContent='本轮办理回执 · '+count+' 条';else group.remove();
 }
}
