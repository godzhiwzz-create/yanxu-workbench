import {canConsult, consultHandoff} from './handoff.mjs';
import {appendCommit} from './commits.mjs';
import {createStore,isUncheckedPreparation} from './store.mjs';
import {preparationOrder,resourcePreparationSummary} from './preparation-order.mjs';
import {openDesk} from './desks.mjs';
import {assertDirectionAllowsWork} from './research-direction.mjs';
import {currentPlanRef,formalPlanMandates} from './plan-mandate.mjs';
export {currentPlanRef,formalPlanMandates};
export function directionAmendment(cp,ref,better){
 if(cp.phase!=='awaiting_approval'||!ref||currentPlanRef(cp)!==ref)throw Error('请核对当前待修订提案的版本。');
 return {amendment:{better,expectedRevision:cp.outputs.plan.revision||1}};
}
const executionPhases=new Set(['delegate','preflight','execute','report','review','maintain','continue']);
export function continuingExecution(cp,ref){
 if(!ref||currentPlanRef(cp)!==ref||!executionPhases.has(cp.phase))return false;
 return cp.database.orders.some(o=>o.id==='W'+cp.round&&o.from==='director'&&o.to==='experiment'&&
  (o.planRef===ref||(!o.planRef&&o.round===cp.round)));
}
// A prepared implementation can be reviewed even when all execution inputs are present.
export function validateDispatch(cp,ref,scope){
 if(!ref||currentPlanRef(cp)!==ref||!['awaiting_data','awaiting_approval'].includes(cp.phase))
  throw Error('方案已变化，请核对当前版本。');
 if(!['prepare','execute'].includes(scope))throw Error('请指明授权范围：准备或执行。');
 if(scope==='execute'&&cp.phase!=='awaiting_approval')throw Error('此方案仍缺实验输入，可先安排准备工单。');
}
// The director interprets the conversation. The host only binds its action to a real turn and plan version.
export function planDecisionContext(cp,question){
 const ref=currentPlanRef(cp);
 if(!ref||!question||!['awaiting_data','awaiting_approval'].includes(cp.phase)&&!continuingExecution(cp,ref))return null;
 const recent=(cp.discussionLog||[]).slice(-3).map(t=>({
  turn:t.id,actor:t.actor||'researcher',question:t.question.slice(0,600),answer:t.answer.slice(0,700),
  samePlan:turnMatchesPlan(cp,t,ref),...(t.dispatchScope?{dispatchScope:t.dispatchScope}:{})
 }));
 const plan=cp.outputs.plan,p=plan.protocol;
 return {ref,proposal:plan.question,...(plan.expectations?.length?{expectations:plan.expectations.slice(0,8)}:{}),...(p?.executor==='paired-values-v1'?{metric:p.metric,better:p.better}:{}),phase:cp.phase,orders:dispatchView(cp)?.rows.map(({role,id,status})=>({role,id,status}))||[],recent,current:{turn:'current',question}};
}
function researcherTurn(turn){return turn.actor===undefined||turn.actor==='researcher';}
function turnMatchesPlan(cp,turn,ref){
 if(!researcherTurn(turn))return false;
 const cursor=cp.commits?.at(-1)?.id;
 return turn.planRef?turn.planRef===ref:!!cursor&&turn.afterCursor===cursor&&turn.phase===cp.phase;
}
export function directorDispatchDecision(context,cp,{planRef,approvalTurn='current',scope='prepare',reason},{operation}={}){
 if(!context?.current?.question?.trim()||context.ref!==planRef)throw Error('负责人派单需要真实的本轮对话和当前方案。');
 if(continuingExecution(cp,planRef)){
  if(scope!=='execute')throw Error('已有本版执行单，请按执行范围接续原单。');
 }else validateDispatch(cp,planRef,scope);
 assertDirectionAllowsWork(cp,scope);
 const history=cp.discussionLog||[];
 if(approvalTurn!=='current'){
  const source=history.find(t=>t.id===approvalTurn);
  if(!source||!turnMatchesPlan(cp,source,planRef))throw Error('参考发言须是同版方案的真实研究者发言。');
 }
 return {source:'director_decision',actor:'director',scope,planRef,sourceTurn:'Q'+(history.length+1),
  quote:context.current.question,...(operation?{operation}:{}),...(approvalTurn!=='current'?{informedByTurn:approvalTurn}:{}),
  ...(reason?.trim()?{reason:reason.trim().slice(0,600)}:{})};
}

// A partial run may save a direction or an order before the final answer is written.
export function allowsResultDelivery(turn){
 if(!turn||turn.outcome==='stopped')return false;
 // Old interrupted records did not distinguish a researcher stop from a failed model response.
 return turn.outcome!=='interrupted'||['response_timeout','response_failed'].includes(turn.interruption);
}
export function needsResultReading(turn,item,evidence={}){
 if(!turn?.finishedAt)return false;
 if(turn.outcome==='partial')return true;
 // The initial answer can cite an earlier measurement while promising a separate review of this mandate.
 if(turn.followUp==='return_result'&&turn.dispatchRef&&turn.dispatchRef===item.draftRef)return true;
 // An attempt may finish between composing "still running" and saving that answer.
 // A citation to this receipt or its verified files is evidence of delivery. Timestamps alone are not.
 if(!Array.isArray(turn.cited))return item.finishedAt>turn.finishedAt;
 const belongs=ref=>typeof ref==='string'&&(ref===item.receiptRef||ref.startsWith(item.receiptRef+'/file-'));
 return !turn.cited.some(ref=>{
  if(belongs(ref))return true;
  const entry=evidence[ref];
  return entry?.kind==='measurement'&&[entry.data?.left,entry.data?.right].some(x=>belongs(x?.evidenceRef));
 });
}
export function interruptedDecisionTurn(cp,{operation,question,answer,hostDecisions=[],pendingTurn,recover=false}){
 if(!operation)return null;
 const record=cp.planAuthorization?.operation===operation?cp.planAuthorization:null;
 const direction=cp.researchDirection?.operation===operation?cp.researchDirection:null;
 const handoff=cp.audit?.findLast(call=>call.directorResolution?.operation===operation)?.directorResolution;
 const next='Q'+((cp.discussionLog||[]).length+1);
 const jobs=hostDecisions.filter(item=>item.operation===operation&&
  (item.decidedInTurn===next||!item.decidedInTurn&&pendingTurn?.id===next));
 const reserved=pendingTurn?.id===next&&pendingTurn.question===question;
 const reviewed=cp.requirementReviews?.some(item=>item.operation===operation&&item.sourceTurn===next);
 const note=cp.archivedEvidence?.[cp.researchNotes?.at(-1)]?.origin;
 const hasNote=note?.operation===operation&&note.turn===next;
 if((record||direction||handoff)?.sourceTurn!==next&&!jobs.length&&!reviewed&&!hasNote&&!(recover&&reserved))return null;
 return {actor:'researcher',operation,question,answer,outcome:'interrupted',
  ...(jobs.length?{hostJobActions:jobs.map(({id,attempt,action,sourceTurn})=>({id,attempt,action,sourceTurn}))}:{}),planRef:record?.planRef??currentPlanRef(cp),
  ...(record?{dispatchDecision:record,dispatchScope:record.scope}:{}),cited:[],supplied:[]};
}

const roles=['experiment','resources'];
const plans={experiment:'准备实验实现与测量代码',resources:'核对本机设备、资源余量和执行条件'};
function orderId(ref,role){return (role==='experiment'?'WP':'RP')+ref.slice(1).replace('@','-');}
export function dispatchView(cp){
 const ref=currentPlanRef(cp);
 if(!ref)return null;
 const orders=cp.database.orders;
 const rows=roles.map(role=>{
  const prep=orders.find(o=>o.id===orderId(ref,role));
  const execution=orders.find(o=>o.id===(role==='experiment'?'W':'R')+cp.round && o.planRef===ref);
  const o=execution||prep;
  if(!o)return {role,status:'waiting',label:'待派单'};
  const error=cp.dispatchErrors?.[o.id];
  const labels=execution?{issued:'已安排执行',taken:role==='experiment'?'正在推进本版实验':'正在核对或执行本批任务',delivered:'已提交回执',accepted:'已验收'}:
   {issued:'已安排准备',taken:role==='experiment'?'正在编写实验代码':'正在查询设备与执行条件',delivered:role==='experiment'?'已交付实验代码':'已提交资源核对结果',accepted:'已验收'};
  const draft=!execution&&(cp.preparationDrafts?.[o.id]||(isUncheckedPreparation(o)?o.report:null));
  let label=error?'待接续':labels[o.status];
  if(draft)label=draft.verification?.syntax==='failed'?'草稿语法有误 · 待重交 · 未运行':'草稿待语法核验 · 未运行';
  else if(!execution&&!error&&o.report?.verification?.syntax==='passed')label='代码已通过语法检查 · 未运行';
  const handoff=cp.preparationHandoffs?.[o.id]||o.report?.resumedFrom;
  let summary=o.report?.summary||'';
  if(!execution&&role==='resources'&&o.report)summary=resourcePreparationSummary(o.report.device);
  if(execution&&o.report?.executionReceipt&&Array.isArray(o.report.observation?.rows))
   summary=o.report.executionReceipt.executor+' 已封存 '+o.report.observation.rows.length+' 行观测。';
  if(execution&&o.report?.rawRef)summary='逐项回报已关联 '+o.report.rawRef+' 的原始观测。';
  return {role,id:o.id,...(handoff?{handoff}:{}),status:error||draft?'blocked':o.status,label,summary:error||draft?.verification?.reason||summary,hasCode:!!(draft?.code||prep?.report?.code)};
 });
 return rows.some(r=>r.id)?{ref,rows,phase:cp.phase}:null;
}
export function dispatchReceipt(cp,scope){
 const ref=currentPlanRef(cp);
 const mandate=formalPlanMandates(cp).find(item=>item.ref===ref);
 if(!mandate)return '本版方案尚待派发。';
 if(mandate.archiveRef){
  const archive=cp.database.experiments.find(record=>record.id===mandate.archiveRef);
  const observation=cp.database.orders.find(order=>order.id===archive.rawRef)?.report?.observation;
  return ref+' 已归档为 '+archive.id+'。'+(Array.isArray(observation?.rows)?'已封存 '+observation.rows.length+' 行观测。':'')+(archive.summary||'');
 }
 if(mandate.state==='blocked'){
  const hold=cp.handoff||mandate.orderRefs.map(id=>cp.preparationHandoffs?.[id]).find(Boolean);
  const reason=hold?.reason||mandate.orderRefs.map(id=>cp.dispatchErrors?.[id]).find(Boolean);
  return ref+' 暂缓。'+(reason||'需要核对办理记录。')+(hold?.nextAction?' '+hold.nextAction:'');
 }
 if(scope==='prepare'&&mandate.state==='waiting')return ref+' 已完成准备。实验设计和资源核对结果已保存，实测结果待交付。';
 return ref+' 由实验主管持续办理。'+mandate.objective;
}
export function dispatchImplementation(cp){
 const ref=currentPlanRef(cp);
 if(!ref)return null;
 const id=orderId(ref,'experiment');
 return cp.preparationDrafts?.[id]??cp.database.orders.find(o=>o.id===id)?.report;
}

export function dispatchCode(cp){return dispatchImplementation(cp)?.code;}

// Persist both orders before either worker starts; subsequent updates always use the latest store.
export async function preparePlan({project,ref,invoke,inspect,checkPythonSyntax,save,signal,authorization}){
 const cp=project.cp;
 validateDispatch(cp,ref,authorization?.scope??'prepare');
 if(authorization){
  const director=authorization.source==='director_decision'&&authorization.actor==='director'&&
   /^Q[1-9]\d*$/.test(authorization.sourceTurn)&&!!authorization.quote?.trim();
  if(authorization.planRef!==ref||authorization.scope==='execute'&&authorization.source!=='plan_control'&&!director)
   throw Error('执行工单需要绑定本版方案的负责人决定或研究者操作。');
 }
 signal?.throwIfAborted();
 const plan=cp.outputs.plan;
 const ids=roles.map(role=>orderId(ref,role));
 function change(edit){
  const before={...cp},store=createStore(cp.database);edit(store);cp.database=store.snapshot();
  if(cp.database.events.length!==before.database.events.length)appendCommit(before,cp,'dispatch');
  return save();
 }
 if(authorization)cp.planAuthorization={...authorization};
 await change(store=>roles.forEach((role,i)=>{
  const id=ids[i],existing=store.getOrder(id);
  const originalGrant=existing?existing.authorization:authorization;
  openDesk('director',store).issue({id,to:role,round:cp.round,planRef:ref,goal:plans[role],...(originalGrant?{authorization:originalGrant}:{})});
 }));
 async function work(role,i){
  const id=ids[i];
  const order=cp.database.orders.find(o=>o.id===id),legacy=isUncheckedPreparation(order);
  if(['delivered','accepted'].includes(order.status)&&!legacy)return;
  try{
   signal?.throwIfAborted();
   const previousBlock=cp.dispatchErrors?.[id]||cp.preparationDrafts?.[id]?.verification?.reason;
   await change(store=>{
    if(cp.dispatchErrors)delete cp.dispatchErrors[id];
    if(legacy){
     (cp.preparationDrafts??={})[id]={...order.report,codeLanguage:'python'};
     store.resumeUncheckedPreparation(id);
    }else openDesk(role,store).take(id);
   });
   let report=cp.preparationDrafts?.[id];
   if(!report||report.verification?.syntax==='failed'){
    const device=role==='resources'?await inspect(plan):undefined;
    signal?.throwIfAborted();
    const blocked=cp.preparationHandoffs?.[id];
    if(canConsult(blocked) && !blocked.consultation?.resolved){
     // A sibling may have finished after this worker asked for its device or code report.
     const sibling=cp.database.orders.find(o=>ids.includes(o.id)&&o.to===blocked.nextOwner&&o.report);
     if(sibling){
      const source=sibling.id+(sibling.report.device?'/device':'/report');
      blocked.evidence=[source,...blocked.evidence.filter(item=>item!==source)];
     }
     const consultation=await consultHandoff(cp,blocked,invoke);
     signal?.throwIfAborted();
     blocked.consultation=consultation;
     await save();
     if(!consultation.resolved)throw Error(consultation.summary);
    }
    const handoff=preparationOrder(order,cp,device,previousBlock,blocked);
    if(report)handoff.request.input.previousCode=report.code;
    report=handoff.report(await invoke(handoff.request));
    signal?.throwIfAborted();
   }
   if(report.codeLanguage==='python'){
    (cp.preparationDrafts??={})[id]=report;
    try{
     report.verification=checkPythonSyntax?await checkPythonSyntax(report.code,signal):
      {syntax:'unchecked',reason:'当前宿主未提供 Python 语法检查器。可导出备份，在有 Python 3 的本机工作台恢复后接续。',executed:false};
    }catch(error){
     if(error.code==='invalid_python')report.verification={syntax:'failed',reason:error.message,executed:false};
     throw error;
    }
    signal?.throwIfAborted();
    if(report.verification.syntax!=='passed')throw Error(report.verification.reason+' 草稿已保存，本单等待语法核验。');
   }
   await change(store=>{
    if(cp.preparationHandoffs?.[id]){
     report.resumedFrom=cp.preparationHandoffs[id];delete cp.preparationHandoffs[id];
    }
    openDesk(role,store).deliver(id,report);
    if(cp.preparationDrafts)delete cp.preparationDrafts[id];
   });
  }catch(error){
   if(error.handoff && !signal?.aborted)(cp.preparationHandoffs??={})[id]={...error.handoff,orderId:id,planRef:ref};
   (cp.dispatchErrors??={})[id]=signal?.aborted?'已停止，可接续':error.message;
   if(cp.database.orders.some(o=>o.id===id&&['issued','taken'].includes(o.status))){
    await change(store=>store.recordInterruption(id,role));
   }else await save();
   throw error;
  }
 }
 // Finish independent work before resolving dependencies. Never rerun a delivered sibling.
 // A restored dependency is likewise dispatched only after new sibling evidence has arrived.
 function recoveryFor(error){
  if(error?.code==='invalid_python')return 'syntax';
  if(canConsult(error?.handoff))return error.handoff.nextOwner;
  return null;
 }
 const deferred=ids.map(id=>{
  const hold=cp.preparationHandoffs?.[id];
  return canConsult(hold)?hold.nextOwner:null;
 });
 const results=await Promise.allSettled(roles.map((role,i)=>deferred[i]?undefined:work(role,i)));
 const failures=[];
 for(const [i,role] of roles.entries()){
  let failure=results[i].reason,recovery=deferred[i]||recoveryFor(failure);
  const tried=new Set();
  while(recovery&&!tried.has(recovery)){
   signal?.throwIfAborted();
   tried.add(recovery);
   try{await work(role,i);failure=null;break;}
   catch(error){failure=error;recovery=recoveryFor(error);}
  }
  if(failure)failures.push(failure);
 }
 if(failures.length)throw failures[0];
 return dispatchView(cp);
}
