const archived=new Set(['history','delivered','accepted','stopped']);
const owners={experiment:'实验主管',resources:'资源主管'};
// Render only the attempts selected by workMandates. A previous dashboard
// snapshot can still be read via the persisted per-draft bindings.
export function mandateJobs(mandate,jobs){
 const rows=[];
 for(const job of jobs){
  if(!mandate.jobIds.includes(job.id))continue;
  const matches=mandate.jobAttempts?.filter(a=>a.id===job.id)??
   job.draftAttempts?.filter(a=>mandate.reportRefs.includes(a.draftRef))??[job];
  const seen=new Set();
  for(const item of matches){
   if(item.attempt==null||seen.has(item.attempt))continue;
   seen.add(item.attempt);
   const selected=item.attempt===job.attempt?job:{
    id:job.id,projectId:job.projectId,title:job.title,capability:job.capability,owner:job.owner,
    attempt:item.attempt,status:item.status,receiptRef:item.receiptRef,historical:true
   };
   const turns=[...new Set(matches.filter(m=>m.attempt===item.attempt).map(m=>m.turn).filter(Boolean))];
   rows.push({...selected,deliveryTurns:turns});
  }
 }
 return rows;
}
export function boundAttempt(mandates,job){
 return mandates.some(m=>m.jobAttempts?m.jobAttempts.some(a=>a.id===job.id&&a.attempt===job.attempt):m.jobIds.includes(job.id));
}

export const mandateWidgets={id:'mandate',select({mandates=[],openBoard,project,openJob,openEvidence}){
 return mandates.map(m=>{
  const jobs=mandateJobs(m,project.hostJobs||[]);
  return {id:m.ref,title:m.goal||m.ref,detail:m.deliverable,panel:{stage:'experiment',kind:'work',label:(owners[m.owner]||m.owner)+' · '+m.label,
   state:archived.has(m.state)?'done':'active',version:[m,jobs.map(j=>[j.id,j.status,j.attempt,j.receiptRef])]},
   open:()=>openBoard(m.ref),renderBody(body){
    if(m.plan){const p=document.createElement('p');p.textContent=m.plan;body.append(p);}
    if(m.finding){const p=document.createElement('p');p.textContent=m.finding;body.append(p);}
    for(const value of [m.gap,m.nextAction])if(value){const note=document.createElement('p');note.textContent=value;body.append(note);}
    const records=document.createElement('details'),heading=document.createElement('summary');heading.textContent='办理记录';records.append(heading);
    function action(label,run){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=e=>run(e.currentTarget);records.append(b);}
    for(const id of m.orderIds)action('岗位记录 · '+id,trigger=>openEvidence(id,trigger));
    for(const id of m.archiveIds)action('实验归档 · '+id,trigger=>openEvidence(id,trigger));
    if(m.reportRefs.length)action('查看主管委托与回执',()=>openBoard(m.ref));
    if(m.environmentIds.length)action('环境与自检 · '+m.environmentIds.join('、'),()=>openBoard(m.ref));
    for(const job of jobs){
     const label=[job.title||job.id,...job.deliveryTurns,'第 '+(job.attempt||1)+' 次'].join(' · ');
     action(label,()=>openJob(job,job.historical?job.attempt:undefined));
    }
    if(records.childElementCount>1)body.append(records);
   }};
 });
}};
