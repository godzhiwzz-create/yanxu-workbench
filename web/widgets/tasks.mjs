const readingLabel=step=>step==='queued'?'排队中':step==='summarize_papers'?'汇总中':'精读中';

// The worker can start before the foreground answer delivers the saved queue.
// At this point we know how many were submitted, not how many are in the catalog.
export function livePaperLabel(project,run,data){
 const batch=data.paperBatch;
 if(!project||!run.op||run.hostId!==project.id||data.op!==run.op||batch?.operation!==run.op||
    batch.state!=='running'||!Array.isArray(batch.requestIds)||!batch.requestIds.length)return '';
 const saved=project.paperBatch;
 if(project.cp?.paperQueue?.length&&(saved?.state==='running'||saved?.operation===run.op))return '';
 return readingLabel(batch.step)+' · '+batch.requestIds.length+' 篇';
}

// The shared catalog only contains published editions. The worker owns progress
// for this conversation. A turn may refer to just one submission in that queue.
export function paperQueueStatus(project,turn){
 const queue=project?.cp?.paperQueue;
 if(!queue?.length)return null;
 const actual=project.paperBatch;
 const other=!!(turn&&actual?.operation&&actual.operation!==turn.operation);
 const waiting=other&&actual.waiting?.find(w=>w.operation===turn.operation);
 const batch=waiting?{...waiting,state:'running',step:'queued',stage:'前一批完成后自动开始'}:other?null:actual;
 const queuedIds=batch?.requestIds?new Set([...batch.requestIds,...(batch.waiting||[]).flatMap(w=>w.requestIds)]):null;
 const submitted=Array.isArray(turn?.paperRequest)?new Set(turn.paperRequest):null;
 const key=row=>row.requestId||'title:'+row.title;
 const rows=(submitted?queue.filter(row=>submitted.has(key(row))):queue).map(row=>({
  title:row.title,status:row.status,error:row.error,
  active:batch?.state==='running'&&batch.activeId===key(row)&&row.status!=='full',
  queued:batch?.state==='running'&&row.status!=='full'&&(!queuedIds||queuedIds.has(key(row)))
 }));
 const total=rows.length;
 if(!total)return null;
 const full=rows.filter(r=>r.status==='full').length,abstract=rows.filter(r=>r.status==='abstract').length;
 const pending=total-full-abstract,issues=rows.filter(r=>r.status==='pending'&&r.error&&!r.active).length;
 const counts=(full+abstract)+' / '+total+' 篇已入库'+(abstract?'（仅摘要 '+abstract+' 篇）':'');
 const state=batch?.state||(full===total?'finished':'pending');
 let title,detail=batch?.stage||'';
 if(state==='running'){
  const step=batch.step;
  const reading=['reader','close_read','extract','write_note','knowledge_units'].includes(step);
  const phase=step==='summarize_papers'?'正在汇总':step==='queued'?'已排队精读':reading?'正在精读':step==='knowledge'?'正在入库':'精读处理中';
  title=phase+' · '+counts;
  if(issues)title+=' · '+issues+' 篇待补';
 }else if(state==='interrupted'||state==='failed'){
  title=(batch.stopRequested?'精读已停止':state==='failed'?'精读受阻':'精读已中断')+' · '+counts;
 }else if(state==='finished'){
  title=pending?'本批精读结束 · '+counts+' · '+pending+' 篇未入库':'入库完成 · '+counts;
 }else{
  title=(other?'已提交精读':'精读待接续')+' · '+counts;
 }
 const label=state==='running'?readingLabel(batch.step):
  state==='interrupted'?(batch.stopRequested?'已停止':'已中断'):state==='failed'?'受阻':pending?'待补':'已入库';
 return {state,title,label,detail,total,full,abstract,pending,issues,rows};
}

// Keep citation diagnostics available in the details, separate from failed tools.
export function historyStatus(failures){
 const tools=failures.filter(e=>e.stage!=='citation_review_failed'&&e.diagnostic?.tool!=='verify_citations').length;
 return [tools?tools+' 次工具异常':'',tools<failures.length?'答复引用待核':''].filter(Boolean).join(' · ');
}

// The queue button stays mounted for live updates. Build the potentially long
// history only on demand, or immediately when restoring an expanded turn.
export function turnHistory({run,elapsed,progress,open,populate}){
 const history=document.createElement('details'),summary=document.createElement('summary');
 history.className='turn-history';history.dataset.run=run;
 summary.textContent='研究过程';
 if(elapsed){
  const time=document.createElement('span');time.textContent='用时 '+elapsed;summary.append(time);
 }
 history.append(summary);
 if(progress)history.append(progress);
 let populated=false;
 function load(){
  if(populated)return;
  populate(history);populated=true;
 }
 if(open){load();history.open=true;}
 else{
  summary.addEventListener('click',load,{once:true});
  history.ontoggle=()=>{if(history.open)load();};
 }
 return history;
}

// Workflow state owns the work. Display preferences belong to this browser and project.
function pendingTasks({project,hosted,openSection,resolveHold,panelReview,busy}){
 if(!project)return [];
 const cp=project.cp,items=[],queue=cp.paperQueue||[];
 const remaining=queue.filter(row=>row.status!=='full').length;
 const status=hosted&&paperQueueStatus(project);
 if(status&&(panelReview||remaining||status.state==='running'))items.push({id:'papers-'+queue.length,title:status.title,section:'library'});
 if(!cp.outputs?.plan&&['role_hold','resource_hold','science_hold'].includes(cp.phase))items.push({id:'hold-'+cp.phase,title:'工单待补件',
  ...(busy?{detail:'当前任务结束后可提交补件。'}:{open:resolveHold})});
 return items.map(({section,...item})=>({...item,panel:section==='library'?{id:'papers',stage:'explore',kind:'papers',state:remaining||project.paperBatch?.state==='running'?'active':'done',label:'知识主管'}:{stage:'experiment',kind:'work',label:'待接续'},open:section?trigger=>openSection(section,trigger):item.open}));
}

export const taskWidgets={
 id:'tasks',
 select:pendingTasks,
 closeLabel:'关闭提醒',
 legacyPlacementKey:(projectId,id)=>'yanxu-task-view:'+projectId+':'+id
};
