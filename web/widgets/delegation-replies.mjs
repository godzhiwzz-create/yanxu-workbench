// A report remains attached to its issuing operation and question, including in a restored project.
const roles={resources:'资源主管',experiment:'实验主管'};
const views=new WeakMap();

export function renderDelegationReplies(container,projectId,reports,{statusLabel,contextLabel,open,stop,openBoard,mandates=[]}){
 const slots=[...container.querySelectorAll('.job-replies[data-turn]')];
 const slotKey=(operation,turn)=>JSON.stringify([operation,turn]);
 const origins=new Map(slots.filter(slot=>slot.dataset.operation).map(slot=>[slotKey(slot.dataset.operation,slot.dataset.turn),slot]));
 const byRef=new Map(mandates.flatMap(m=>m.reportRefs.map(ref=>[ref,m])));
 const grouped=new Map();
 for(const report of reports){
  const slot=origins.get(slotKey(report.operation,report.turn));
  if(!slot)continue;
  if(!grouped.has(slot))grouped.set(slot,[]);
  grouped.get(slot).push(report);
 }
 for(const slot of slots){
  const records=grouped.get(slot)||[],previous=slot.querySelector('.delegation-replies');
  const seen=new Set();
  const rows=records.filter(r=>{
   const m=byRef.get(r.ref);if(!m)return true;
   if(seen.has(m.ref))return false;seen.add(m.ref);return true;
  });
  if(!rows.length){previous?.remove();continue;}
  const key=JSON.stringify([rows,rows.map(r=>byRef.get(r.ref))]);
  if(previous&&views.get(previous)===key)continue;
  const expanded=new Set([...previous?.querySelectorAll('details[open]')||[]].map(el=>el.dataset.delegationRef));
  const focus=previous?.contains(document.activeElement)?document.activeElement.dataset.control:null;
  const section=document.createElement('section');section.className='delegation-replies';views.set(section,key);
  const drafts=rows.filter(row=>row.workType==='scientific_draft').length;
  const title=drafts===rows.length?'实验目标工单':drafts?'岗位委托':'岗位调查';
  section.setAttribute('aria-label','本次问题的'+title);
  const returned=rows.filter(row=>row.status==='returned').length;
  const pending=rows.filter(row=>['queued','running','stopping'].includes(row.status)).length;
  const heading=document.createElement('strong');heading.textContent=title;
  const counts=document.createElement('span');counts.textContent='已交回 '+returned+' / '+rows.length+(pending?' · '+pending+' 项办理中':'');
  const head=document.createElement('header');head.append(heading);if(!drafts)head.append(counts);section.append(head);
  for(const row of rows){
   const m=byRef.get(row.ref);
   const entry=document.createElement('details');entry.dataset.delegationRef=row.ref;entry.open=expanded.has(row.ref);
   const label=document.createElement('summary');label.dataset.control=row.ref;
   const role=document.createElement('strong');role.textContent=roles[m?.owner||row.role]||row.role;
   const goal=document.createElement('span');goal.textContent=m?.goal||row.goal;
   const state=document.createElement('small');state.textContent=m?.label||row.stageLabel||statusLabel[row.status]||row.status;
   label.append(role,goal,state);
   if(m?.state==='blocked'||row.status==='failed'||row.status==='blocked'){
    const note=document.createElement('small');note.textContent=(m?.gap||row.summary||'').slice(0,160);label.append(note);
   }entry.append(label);
   const source=document.createElement('p');source.className='delegation-origin';source.textContent=contextLabel(row,projectId);
   const body=document.createElement('p');body.textContent=m?.finding||row.summary;
   entry.append(source,body);
   function control(text,id,action){
    const button=document.createElement('button');button.type='button';button.className='citation';button.textContent=text;
    button.dataset.control=id+'-'+row.ref;button.onclick=()=>action(row.ref,button);entry.append(button);
   }
   if(m&&openBoard)control('查看目标与办理记录','mandate',()=>openBoard(m.ref));
   control('查看委托与依据','open',open);
   if(row.canStop)control(row.workType==='scientific_draft'?'撤回拟单':'停止此项调查','stop',stop);
   section.append(entry);
  }
  if(previous)previous.replaceWith(section);else slot.append(section);
  if(focus)[...section.querySelectorAll('[data-control]')].find(el=>el.dataset.control===focus)?.focus({preventScroll:true});
 }
}
