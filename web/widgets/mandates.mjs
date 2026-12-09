const archived=new Set(['history','delivered','accepted','stopped']);
const owners={experiment:'实验主管',resources:'资源主管'};
export const mandateWidgets={id:'mandate',select({mandates=[],openBoard,project,receipts=[],openJob,openEvidence}){
 return mandates.map(m=>{
  const jobs=(project.hostJobs||[]).filter(j=>m.jobIds.includes(j.id));
  return {id:m.ref,title:m.goal||m.ref,detail:m.deliverable,panel:{stage:'experiment',kind:'work',label:(owners[m.owner]||m.owner)+' · '+m.label,
   state:archived.has(m.state)?'done':'active',version:[m,jobs.map(j=>[j.id,j.status,j.attempt]),receipts.filter(r=>m.jobIds.includes(r.id)).map(r=>r.receiptRef)]},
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
     const attempts=receipts.filter(r=>r.id===job.id&&r.projectId===project.id&&r.attempt!==job.attempt);
     for(const r of attempts)action((job.title||job.id)+' · 第 '+r.attempt+' 次回执',()=>openJob(job,r.attempt));
     action((job.title||job.id)+' · 第 '+(job.attempt||1)+' 次',()=>openJob(job));
    }
    if(records.childElementCount>1)body.append(records);
   }};
 });
}};
