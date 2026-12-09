import {currentPlanRef,dispatchImplementation,dispatchView} from '../workflow/plan-dispatch.mjs';

const roleName={knowledge:'知识主管',resources:'资源主管',experiment:'实验主管',maintenance:'项目维护主管',director:'科研负责人'};
export const prepareScopeText='准备工单涵盖实验实现、设备核对和两岗之间的补件。';
export const runScopeText='科研负责人按当前方向决定何时执行。工单涵盖准备、执行、回报与归档。';
const executors={'paired-values-v1':'本机 CPU 配对复算','local-paired-v1':'本机对照评估',unconfigured:'尚未配置执行器'};
export function frozenPlanFacts(plan,ref=plan?.ref){
 const p=plan?.protocol||{},executor=p.executor||plan?.executor;
 const batch=p.batchId??p.batch;
 const metric=[p.metric,p.unit&&'（'+p.unit+'）',p.better==='higher'?'越高越好':p.better==='lower'?'越低越好':''].filter(Boolean).join(' ');
 return [
  ['方案执行环境',executor==='unconfigured'&&ref?ref+' 待配置执行器':executors[executor]||executor],
  ['输入批次',[batch!=null?'批次 '+batch:null,Number.isSafeInteger(p.rowCount)?p.rowCount+(executor==='paired-values-v1'?' 组配对':' 行'):null].filter(Boolean).join(' · ')],
  ['观测指标',metric]
 ].filter(([,value])=>value);
}
export const dispatchWidgets={
 id:'dispatch',
 select({project,busy,progress,confirm,addData,resolveHold,resumeExecution,openBoard,mandates=[]}){
  const cp=project.cp,ref=currentPlanRef(cp);
  if(!ref||mandates.some(m=>m.kind==='plan'&&m.ref===ref))return [];
  const view=progress?.ref===ref?progress:dispatchView(cp);
  if(!view&&!['awaiting_data','awaiting_approval','role_hold','resource_hold','science_hold'].includes(cp.phase))return [];
  const phase=view?.phase||cp.phase;
  return [{id:(view?'assigned-':'proposal-')+ref,panel:{id:ref,stage:'experiment',kind:'plan',label:ref,state:cp.database?.experiments?.some(e=>e.planRef===ref)?'done':'active',lanes:view?.rows?.filter(r=>r.id).map(r=>({role:roleName[r.role],state:r.label})),version:JSON.stringify([view,phase,busy,cp.handoff])},title:view?'已派单 · '+ref:'实验方案 · '+ref,detail:cp.outputs.plan.question,open:openBoard,renderBody(body){
   let manual;
   function action(label,run,disabled=busy,override=false){
    const btn=document.createElement('button');btn.type='button';btn.className='dispatch-action';btn.textContent=label;btn.disabled=disabled;btn.onclick=run;
    if(override&&!manual){
     manual=document.createElement('details');const title=document.createElement('summary');title.textContent='手动接管';manual.append(title);body.append(manual);
    }
    (override?manual:body).append(btn);
   }
   const spec=frozenPlanFacts(cp.outputs.plan,ref);
   if(spec.length){const facts=document.createElement('p');facts.textContent=spec.map(([,value])=>value).join(' · ');body.append(facts);}
   if(view){
    const rows=document.createElement('dl');
    for(const row of view.rows){
     const role=document.createElement('dt'),state=document.createElement('dd');
     role.textContent=row.role==='experiment'?'实验主管':'资源主管';
     state.textContent=[row.id,row.status==='taken'?'已接单':row.label].filter(Boolean).join(' · ');
     rows.append(role,state);
     if(row.summary){
      const detail=document.createElement('details'),heading=document.createElement('summary'),note=document.createElement('p');
      heading.textContent=row.status==='blocked'?'查看阻碍':'查看回执';note.textContent=row.summary;
      if(row.handoff){
       const h=row.handoff,c=h.consultation;
       note.append(document.createTextNode(' · '+[roleName[h.nextOwner]||h.nextOwner,c?.summary||h.nextAction,(c?.cited||h.evidence||[]).join('，')].filter(Boolean).join(' · ')));
      }
      detail.append(heading,note);state.append(detail);
     }
    }
    body.append(rows);
    const implementation=dispatchImplementation(cp);
    const replay=implementation?.codeLanguage==='javascript';
    const draft=view.rows.some(row=>row.role==='experiment'&&row.hasCode&&row.status==='blocked');
    if(implementation?.code)action(replay?'下载 CPU 复算脚本':draft?'下载实验代码草稿':'下载实验代码',()=>{
     const url=URL.createObjectURL(new Blob([implementation.code],{type:'text/plain;charset=utf-8'}));
     const a=document.createElement('a');a.href=url;a.download=ref.replace('@','-')+(replay?'-replay.mjs':'-experiment.py');a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
   }
   action('打开实验看板',openBoard,false);
   if(busy)return;
   if(['awaiting_data','awaiting_approval'].includes(phase)){
    const ready=view?.rows.every(r=>['delivered','accepted'].includes(r.status));
    const fullGrant=cp.planAuthorization?.planRef===ref&&cp.planAuthorization.scope==='execute';
    if(phase==='awaiting_approval'){
     const note=document.createElement('p');note.textContent=ready?runScopeText:prepareScopeText+runScopeText;body.append(note);
     action(fullGrant?'接续本版实验':'手动执行本版实验',()=>confirm({ref,scope:'execute'}),false,true);
    }
    if(!ready&&!fullGrant)action(view?'重试未完成的准备工单':'仅安排准备工单',()=>confirm({ref,scope:'prepare'}),false,true);
    if(phase==='awaiting_data'){
     if(!view){const note=document.createElement('p');note.textContent=prepareScopeText;body.append(note);}
     if(view?.rows.every(row=>['delivered','accepted'].includes(row.status))){
      const note=document.createElement('p');note.textContent='准备工作已交付。启动本版实验还需要方案指定的输入数据。';body.append(note);
     }
     action('补交实验数据',addData);
    }
   }else if(['role_hold','resource_hold','science_hold'].includes(phase)){
    const hold=cp.handoff;
    if(hold){
     const note=document.createElement('p');
     note.textContent=[roleName[hold.nextOwner]||hold.nextOwner,hold.nextAction,(hold.evidence||[]).join('，'),hold.consultation?.summary].filter(Boolean).join(' · ');body.append(note);
     if(hold.outcome!=='decision'&&!['researcher','human','user'].includes(hold.nextOwner))action('重试未完成的交接',resumeExecution,false,true);
    }
    action('提交补件',resolveHold,false,!['researcher','human','user'].includes(hold?.nextOwner));
   }
   else if(view&&!busy&&['delegate','preflight','execute','report','review','maintain','continue','correction'].includes(phase))action('接续执行工单',resumeExecution,false,true);
  }}];
 }
};
