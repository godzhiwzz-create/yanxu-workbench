import {currentWorkAlerts} from './workflow/work-progress.mjs';
import {experimentBoard,delegationStatusLabel,delegationContext} from './workflow/experiment-board.mjs';
import {completedIndependentExperiments} from './workflow/discussion-facts.mjs';
import {mandateJobs,boundAttempt} from './widgets/mandates.mjs';
import {activeJob,jobCard} from './widgets/jobs.mjs';
import {environmentCard} from './widgets/environment.mjs';
import {hosted,request} from './host.mjs';
import {runScopeText,prepareScopeText,frozenPlanFacts} from './widgets/dispatch.mjs';

const roleNames={experiment:'实验主管',resources:'资源主管',director:'科研负责人',knowledge:'知识主管',maintenance:'项目维护主管',researcher:'研究者',user:'研究者'};
const nameOf=role=>role==='human'?'研究者':roleNames[role]||role;
const orderType={prepare:'准备工单',execute:'执行工单'};
const timeFormat=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

function node(tag,text,className){
 const element=document.createElement(tag);
 if(text)element.textContent=text;
 if(className)element.className=className;
 return element;
}
function button(label,action,key){
 const element=node('button',label);element.type='button';element.dataset.control=key;
 element.onclick=()=>action(element);
 return element;
}
function details(key,label){
 const element=node('details');element.dataset.section=key;
 const summary=node('summary',label);summary.dataset.control=key;element.append(summary);
 return element;
}
function holdText(hold){
 return [hold.reason,hold.nextOwner&&'接手岗位 · '+nameOf(hold.nextOwner),hold.summary||hold.nextAction].filter(Boolean).join('。');
}

export function createExperimentBoard({context,act,onProgress,openEvidence,authorizeEnvironment,openJob,stopEnvironment,stopDelegation}){
 const panel=document.getElementById('experimentBoard'),content=document.getElementById('experimentContent'),notice=document.getElementById('experimentStatus');
 let generation=0,timer,stamp,signature,shownId,latest,pendingReveal;
 function message(text){
  notice.hidden=!text;notice.textContent=text;
 }
 function orderCard(order){
  const box=details('order-'+order.id,[order.id,orderType[order.kind]||'工单',order.label].filter(Boolean).join(' · '));box.className='experiment-order';box.dataset.order=order.id;
  if(order.goal)box.append(node('h4',order.goal));
  const meta=[order.planRef,order.parentId&&'来自工单 '+order.parentId].filter(Boolean).join(' · ');
  if(meta)box.append(node('p',meta,'experiment-order-meta'));
  if(order.summary)box.append(node('p',order.summary,'experiment-receipt'));
  if(order.hold)box.append(node('p',holdText(order.hold),'experiment-hold'));
  if(order.refs?.length||['delivered','accepted'].includes(order.status)){
   const refs=details('evidence-'+order.id,'查看工单与依据');
   refs.append(button('工单 '+order.id,trigger=>openEvidence(order.id,trigger),'order-'+order.id));
   for(const ref of order.refs||[])refs.append(button(ref,trigger=>openEvidence(ref,trigger),'ref-'+order.id+'-'+ref));
   box.append(refs);
  }
  return box;
 }
 function reportCard(report,ctx,label=report.goal){
   const row=details('report-'+report.ref,label);
   row.className='experiment-order';
   row.append(node('p',nameOf(report.from)+' 委托 · '+(report.stageLabel||delegationStatusLabel[report.status]||report.status)));
   if(report.execution==='background')row.append(node('p',delegationContext(report,ctx.project.id),'experiment-order-meta'));
   row.append(node('p',report.summary,'experiment-receipt'));
   if(hosted&&report.canStop)row.append(button(report.workType==='scientific_draft'?'撤回拟单':'停止此项调查',()=>stopDelegation(report.ref),'stop-'+report.ref));
   row.append(button(report.execution==='background'?'查看委托与依据':'查看完整回执',trigger=>openEvidence(report.ref,trigger),'ref-'+report.ref));
   return row;
 }
 function laneCard(lane,plan,environments,ctx,running,jobs){
  const assigned=jobs.filter(job=>job.owner===lane.role);
  const card=details('lane-'+lane.role,nameOf(lane.role));card.className='experiment-lane';
  card.dataset.role=lane.role;card.dataset.active=String(lane.active);
  const summary=card.firstChild;
  const count=lane.orders.length+assigned.length+(lane.reports||[]).length+(lane.role==='resources'?environments.length:0);
  if(!count&&!lane.sessionId)return null;
  summary.append(node('span',count+' 条记录','ledger-count'));
  if(lane.sessionId){
   const identity=details('session-'+lane.role,'独立子会话');
   identity.className='experiment-session';identity.append(node('code',lane.sessionId));card.append(identity);
  }
  const current=[],previous=[];
  for(const order of lane.orders)(!plan||order.planRef===plan.ref?current:previous).push(order);
  for(const job of assigned)card.append(jobCard(job,openJob));
  for(const order of current.slice().reverse())card.append(orderCard(order));
  if(lane.role==='resources')for(const order of environments.slice().reverse()){
   card.append(environmentCard(order,{busy:running,stopping:ctx.stopping,canStop:ctx.busy&&ctx.environmentTask,approve:hosted?authorizeEnvironment:null,stop:stopEnvironment}));
  }
  const reports=(lane.reports||[]).slice().reverse();
  let olderReports;
  for(const [index,report] of reports.entries()){
   const row=reportCard(report,ctx);
   if(index<3)card.append(row);
   else{
    if(!olderReports){olderReports=details('reports-'+lane.role,'此前委托（'+(reports.length-3)+'）');card.append(olderReports);}
    olderReports.append(row);
   }
  }
  if(!current.length&&!assigned.length&&!lane.reports?.length&&!lane.active&&!(lane.role==='resources'&&environments.length))card.append(node('p','本轮尚未派单。','experiment-empty'));
  if(previous.length){
   const history=details('previous-'+lane.role,'此前工单（'+previous.length+'）');
   for(const order of previous.slice().reverse())history.append(orderCard(order));
   card.append(history);
  }
  return card;
 }
 function render(model,ctx){
  const key=JSON.stringify([ctx.project?.id,ctx.busy,ctx.stopping,ctx.experimentTask,ctx.environmentTask,ctx.project?.lastRun?.state,model]);
  if(key===signature&&!pendingReveal)return;
  signature=key;
  const open=new Set([...content.querySelectorAll('details[open]')].map(d=>d.dataset.section));
  const focus=content.contains(document.activeElement)?document.activeElement.dataset.control:null;
  const page=document.createDocumentFragment(),header=node('header',null,'experiment-intro');
  const {plan,authorization,decision,progress}=model;
  const running=ctx.busy||model.active;
  const experimentRunning=running&&!ctx.environmentTask&&(ctx.experimentTask||model.lanes.some(lane=>lane.active));
  const topic=model.direction?.topic||ctx.project?.goal;
  const heading=topic||plan?.question||'尚未选择研究会话';
  header.append(node('p',model.direction?'当前研究方向':'当前会话','experiment-eyebrow'),node('h1',heading.length>64?heading.slice(0,63)+'…':heading));
  if(heading.length>64){const full=details('research-topic','完整研究问题');full.append(node('p',heading));header.append(full);}
  if(model.direction?.limits){
   const scope=details('direction-limits','研究范围');scope.append(node('p',model.direction.limits));header.append(scope);
  }
  const environments=model.environmentOrders||[];
  const jobs=(model.hostJobs||[]).filter(job=>!environments.some(order=>order.hostJobId===job.id));
  const mandates=model.mandates||[], bound=(key,id)=>mandates.some(m=>m[key].includes(id));
  const otherJobs=jobs.filter(j=>!boundAttempt(mandates,j));
  const completed=completedIndependentExperiments(otherJobs);
  if(!ctx.project)header.append(node('p','在对话中提出研究问题，或打开已有会话查看实验。','experiment-empty'));
  else if(!plan&&!environments.length&&!jobs.length&&!model.lanes.some(lane=>lane.active||lane.reports?.length))header.append(node('p','负责人提出实验方案后，可以在这里查看分工、授权和回执。','experiment-empty'));
  const records=node('section',null,'board-records');
  if(plan){
   const planDetail=details('plan-'+plan.ref,'实验方案 · '+plan.ref);
   planDetail.className='board-disclosure';
   if(plan.question)planDetail.append(node('h3',plan.question));
   const scope=authorization?(authorization.source==='director_decision'?'科研负责人派单':'已安排')+' · '+(authorization.scope==='execute'?'本版准备、执行与归档':'本版准备'):'待科研负责人安排';
   planDetail.append(node('p',scope,'experiment-scope'));
   const facts=frozenPlanFacts(plan);
   if(facts.length){
    const list=node('dl',null,'experiment-plan-facts');
    for(const [label,value] of facts){const item=node('div');item.append(node('dt',label),node('dd',value));list.append(item);}
    planDetail.append(list);
   }
   if(plan.protocol?.boundary||plan.expectations?.length||plan.requirements?.length){
    const frozen=details('frozen-'+plan.ref,'查看验收条件与事前预期');
    if(plan.protocol?.boundary)frozen.append(node('p',plan.protocol.boundary));
    for(const [title,rows,field] of [['验收条件',plan.requirements,'question'],['事前预期',plan.expectations,'expect']]){
     const texts=(rows||[]).map(r=>typeof r==='string'?r:r[field]).filter(Boolean);
     if(texts.length){frozen.append(node('h4',title));const ul=node('ul');for(const text of texts)ul.append(node('li',text));frozen.append(ul);}
    }
    planDetail.append(frozen);
   }
   records.append(planDetail);
  }
  page.append(header);
  if(!ctx.project){content.replaceChildren(page);return;}
  const alertsNow=currentWorkAlerts(progress);
  if(alertsNow.length){
   const alerts=node('section',null,'board-alerts');
   const first=alertsNow[0],heading=node('h2',nameOf(first.role)+' · '+(first.label||'需要接续'));
   alerts.append(heading);
   const cause=first.reason||first.nextAction;
   const reason=node('p',cause==='fetch failed'?'网络请求未成功，请展开查看记录和接续建议。':cause);alerts.append(reason);
   const more=details('blockers',(alertsNow.every(issue=>issue.state==='blocked')?'阻塞详情':'查看待跟进事项')+(alertsNow.length>1?' · '+alertsNow.length+' 项':''));
   for(const issue of alertsNow){
    const row=node('section');row.append(node('h3',[nameOf(issue.role),issue.label].filter(Boolean).join(' · ')));
    if(issue.reason)row.append(node('p',issue.reason));
    if(issue.nextAction)row.append(node('p',issue.nextAction));
    const job=(model.hostJobs||[]).find(job=>job.id===issue.ref);
    if(job)row.append(button('查看作业',()=>openJob(job),'blocked-job-'+job.id));
    else if(model.lanes.some(lane=>lane.orders.some(order=>order.id===issue.ref)||lane.reports?.some(report=>report.ref===issue.ref))){
     row.append(button('查看原工单',trigger=>openEvidence(issue.ref,trigger),'blocked-ref-'+issue.id));
    }else if(issue.ref)row.append(node('small',issue.ref));
    more.append(row);
   }
   alerts.append(more);page.append(alerts);
  }
  const mandateSection=node('section',null,'board-records mandate-list');
  if(mandates.length){mandateSection.append(node('h2','目标工单'));page.append(mandateSection);}
  if(progress?.roles.length){
   const group=node('section',null,'board-team');group.append(node('h2','岗位进度'));
   const list=node('ul'),idle=node('ul');
   for(const role of progress.roles){
    const row=node('li');row.dataset.state=role.state;
    row.append(node('span',nameOf(role.role)),node('span',role.label,'team-state'));
    if(role.at&&Number.isFinite(Date.parse(role.at))){
     const time=node('time','更新于 '+timeFormat.format(new Date(role.at)));time.dateTime=role.at;row.append(time);
    }
    (role.state==='idle'?idle:list).append(row);
   }
   if(list.childElementCount)group.append(list);
   if(idle.childElementCount){
    const fold=details('idle-roles','空闲岗位 · '+idle.childElementCount);
    fold.className='idle-roles';fold.append(idle);group.append(fold);
   }
   page.append(group);
  }
  const last=ctx.project?.lastRun;
  const interrupted=['stopped','failed','interrupted'].includes(last?.state)&&['advance','confirm_plan'].includes(last.action);
  function control(container,label,cmd,disabled=false){
   const btn=button(label,()=>act(cmd,plan?.ref),'action-'+cmd);btn.disabled=disabled;container.append(btn);
  }
  const needsRetry=plan&&model.lanes.some(lane=>lane.orders.some(order=>order.planRef===plan.ref&&order.status==='blocked'));
  if(decision||model.hold||experimentRunning&&plan||interrupted&&plan||needsRetry){
   const bar=node('section',null,'experiment-decision'),desc=node('div'),actions=node('div',null,'experiment-controls');
   const hold=model.hold;
   if(decision&&!experimentRunning){
    const heading={authorize:'方案已就绪',input:plan?.ref+' 待补实验输入',decision:'待科研负责人裁定'};
    desc.append(node('h2',heading[decision.kind]||'当前进度'),node('p',decision.text));
    if(decision.kind==='authorize'){
     desc.append(node('p',authorization?runScopeText:prepareScopeText+runScopeText,'experiment-scope'));
     const manual=details('manual-'+plan.ref,'手动接管');actions.append(manual);
     control(manual,'执行本版实验','execute',running);
     if(!authorization)control(manual,'仅安排准备工单','prepare',running);
    }else if(decision.kind==='input'){
     if(!authorization&&plan)desc.append(node('p',prepareScopeText,'experiment-scope'));
     control(actions,'补交实验数据','data',running);
     if(!authorization&&plan){const manual=details('manual-'+plan.ref,'手动接管');actions.append(manual);control(manual,'仅安排准备工单','prepare',running);}
    }else if(hold&&['role_hold','resource_hold','science_hold'].includes(model.phase))control(actions,'手动提交补件','resolve',running);
    else control(actions,'返回对话讨论','chat');
    if((interrupted||needsRetry)&&authorization&&['awaiting_data','awaiting_approval'].includes(model.phase))
     control(actions,'重试未完成的工单',authorization.scope,running);
   }else if(experimentRunning&&plan){
    desc.append(node('h2','正在办理实验工单'));
    if(hold)desc.append(node('p',holdText(hold)));
    if(ctx.busy)control(actions,ctx.stopping?'正在停止…':'停止本轮任务','stop',ctx.stopping);
   }else if(hold){
    desc.append(node('h2','待处理的交接'),node('p',holdText(hold)));
    control(actions,'重试本次交接',['awaiting_data','awaiting_approval'].includes(model.phase)?authorization?.scope||'prepare':'resume',running);
   }else if((interrupted||needsRetry)&&plan){
    desc.append(node('h2',needsRetry?'工单待接续':'上次任务已中断'));
    if(['delegate','preflight','execute','report','review','maintain','continue','correction'].includes(model.phase))control(actions,'接续已授权工单','resume',running);
    else if(authorization&&['awaiting_data','awaiting_approval'].includes(model.phase))control(actions,'接续已授权工单',authorization.scope,running);
    else control(actions,'返回对话','chat');
   }
   if(desc.childElementCount){
    bar.append(desc,actions);
    const controls=details('execution-actions','派单与执行操作');controls.className='board-disclosure';
    controls.append(bar);records.append(controls);
   }
  }
  const closed=details('past-mandates','已结束的目标工单');closed.className='board-disclosure';
  for(const m of mandates){
   const card=details('mandate-'+m.ref,m.goal||m.ref);card.className='board-disclosure mandate';
   card.dataset.mandate=m.ref;
   card.firstChild.append(node('span',nameOf(m.owner)+' · '+m.label,'ledger-count'));
   if(m.plan)card.append(node('p','方案 · '+m.plan));
   if(m.deliverable)card.append(node('p','交付 · '+m.deliverable));
   if(m.ref===plan?.ref)for(const part of [...records.children])card.append(part);
   if(m.finding)card.append(node('p',m.finding));
   if(m.gap)card.append(node('p','限制 · '+m.gap));
   if(m.nextAction)card.append(node('p',m.nextAction));
   if(m.deliveryRef)card.append(button('回读实测依据',trigger=>openEvidence(m.deliveryRef,trigger),'delivery-'+m.ref));
   const steps=details('steps-'+m.ref,'办理记录');
   for(const lane of model.lanes){
    for(const order of lane.orders)if(m.orderIds.includes(order.id))steps.append(orderCard(order));
    for(const report of lane.reports)if(m.reportRefs.includes(report.ref))steps.append(reportCard(report,ctx,report.ref===m.ref?(m.kind==='scientific'?'委托、拟案与审阅':'调查委托与答复'):report.goal));
   }
   for(const id of m.orderIds){
    if(!model.lanes.some(lane=>lane.orders.some(order=>order.id===id)))
     steps.append(button('归档与登记 · '+id,trigger=>openEvidence(id,trigger),'mandate-order-'+id));
   }
   for(const env of environments)if(m.environmentIds.includes(env.id)){
    const item=environmentCard(env,{busy:running,stopping:ctx.stopping,canStop:ctx.busy&&ctx.environmentTask,approve:hosted?authorizeEnvironment:null,stop:stopEnvironment});
    // Two goals may reuse the same environment. Preserve independent disclosure and focus.
    for(const el of item.querySelectorAll('[data-section]'))el.dataset.section=m.ref+'-'+el.dataset.section;
    for(const el of item.querySelectorAll('[data-control]'))el.dataset.control=m.ref+'-'+el.dataset.control;
    steps.append(item);
   }
   for(const job of mandateJobs(m,jobs))steps.append(jobCard(job,openJob));
   for(const id of m.archiveIds)steps.append(button('查看归档 · '+id,trigger=>openEvidence(id,trigger),'mandate-archive-'+id));
   if(steps.childElementCount>1)card.append(steps);
   (['accepted','delivered','history','stopped'].includes(m.state)?closed:mandateSection).append(card);
  }
  if(closed.childElementCount>1)mandateSection.append(closed);
  records.prepend(node('h2','方案与其他记录'));
  const independent=details('independent-ledger','独立委托与执行记录');independent.className='board-disclosure';
  const otherEnvs=environments.filter(e=>!bound('environmentIds',e.id));
  for(const lane of model.lanes){
   const remaining={...lane,orders:lane.orders.filter(o=>!bound('orderIds',o.id)),reports:(lane.reports||[]).filter(r=>!bound('reportRefs',r.ref))};
   const row=laneCard(remaining,plan,otherEnvs,ctx,running,otherJobs);if(row)independent.append(row);
  }
  if(independent.childElementCount>1)records.append(independent);
  if(completed.length){
   const done=details('independent-experiments','已完成的独立实验 · '+completed.length+' 项');
   done.className='board-disclosure';
   for(const job of completed)done.append(button(job.title+' · 查看回执',()=>openJob(job,job.attempt),'independent-'+job.id));
   records.append(done);
  }
  if(model.handoffs.length){
   const trail=details('handoffs','交接记录 · '+model.handoffs.length+' 条');trail.className='experiment-trail board-disclosure';
   const list=node('ol');let old;
   for(const [i,row] of model.handoffs.slice().reverse().entries()){
    const item=node('li'),summary=node('div');
    item.dataset.event=row.id;
    summary.append(node('span',[nameOf(row.from),nameOf(row.to)].filter(Boolean).join(' → '),'experiment-transfer'),node('span',[row.orderId,row.label].filter(Boolean).join(' · ')));
    if(row.detail||row.refs?.length){
     const receipt=details('handoff-'+row.id,'核对内容');receipt.className='experiment-handoff-detail';
     if(row.detail)receipt.append(node('p',row.detail));
     for(const ref of row.refs||[])receipt.append(button(ref,trigger=>openEvidence(ref,trigger),'handoff-'+row.id+'-'+ref));
     summary.append(receipt);
    }
    item.append(summary);
    if(row.at&&Number.isFinite(Date.parse(row.at))){const time=node('time',timeFormat.format(new Date(row.at)));time.dateTime=row.at;item.append(time);}
    if(i<6)list.append(item);else{
     if(!old){old=details('older-events','更早的交接（'+(model.handoffs.length-6)+'）');old.append(node('ol'));}
     old.lastChild.append(item);
    }
   }
   trail.append(list);if(old)trail.append(old);records.append(trail);
  }
  if(model.archives.length){
   const archives=details('archives','归档实验 · '+model.archives.length+' 项');archives.className='experiment-archives board-disclosure';
   for(const item of model.archives){
    const row=node('div');row.append(button(item.id,trigger=>openEvidence(item.id,trigger),'archive-'+item.id));
    if(item.summary)row.append(node('span',item.summary));archives.append(row);
   }
   records.append(archives);
  }
  if(records.childElementCount>1)page.append(records);content.replaceChildren(page);
  for(const item of content.querySelectorAll('details'))item.open=open.has(item.dataset.section);
  if(focus)Array.from(content.querySelectorAll('[data-control]')).find(x=>x.dataset.control===focus)?.focus({preventScroll:true});
  if(pendingReveal?.id===ctx.project?.id){
   const card=[...content.querySelectorAll('[data-mandate]')].find(c=>c.dataset.mandate===pendingReveal.ref);
   if(card){
    pendingReveal=null;
    for(let el=card;el;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;
    card.querySelector(':scope > details[data-section^="steps-"]')?.setAttribute('open','');
    card.firstChild.focus({preventScroll:true});card.scrollIntoView({block:'nearest'});
   }
  }
 }
 async function poll(id,version){
  try{
   const board=await request('experiment-board?id='+encodeURIComponent(id));
   if(version!==generation)return;
   latest=board;onProgress?.(id,board);message('');render(board,context());
  }catch{
   if(version===generation)message('看板暂时无法同步，正在重新连接工作台。');
  }finally{
   if(version===generation)timer=setTimeout(()=>poll(id,version),(context().busy||latest?.active||latest?.lanes.some(lane=>lane.active)||latest?.hostJobs?.some(activeJob))?750:3500);
  }
 }
 function sync(){
  const ctx=context(),visible=!panel.hidden&&!document.hidden;
  const next=visible?JSON.stringify([ctx.project?.id,ctx.project?.serial,ctx.busy,ctx.stopping,ctx.experimentTask,ctx.environmentTask,ctx.workers]):null;
  if(next===stamp)return;
  stamp=next;clearTimeout(timer);const version=++generation;
  if(!visible)return;
  const id=ctx.project?.id;
  if(shownId!==id){latest=null;signature=null;message('');panel.scrollTop=0;shownId=id;}
  if(!hosted||!latest||!ctx.busy)latest=experimentBoard(ctx.project,{workers:ctx.workers||[],active:ctx.busy});
  render(latest,ctx);
  if(hosted&&id)void poll(id,version);
 }
 document.addEventListener('visibilitychange',sync);
 return {sync,reveal(ref){pendingReveal={id:context().project?.id,ref};stamp=undefined;},reload(){stamp=undefined;sync();}};
}
