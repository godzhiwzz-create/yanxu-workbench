import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {deliveryAt} from '../workflow/work-mandates.mjs';
import {goalExecutionScope} from './goal-authority.mjs';
import {visualSession} from './material-reading.mjs';
import {WorkbenchError} from './workbench-errors.mjs';
import {currentWorkAlerts,projectWorkProgress} from '../workflow/work-progress.mjs';
import '../workflow/model-transport.js';

const empty=()=>({state:'off',objective:'',criterion:'',note:'',updatedAt:null});
const brief=(text,limit)=>typeof text==='string'?text.trim().slice(0,limit):'';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pausedNote='已暂停自动推进。已启动的作业可在实验看板查看或停止。';
const textField=max=>z.string().trim().min(1).max(max);

// Preserve the same primary connection, without replaying foreground history. A secondary reader is never delegated.
export function primaryGoalModel(model,id){
 const {base,token,model:name,protocol,provider,imageInput}=model;
 const connection={base,token,model:name,protocol,...(typeof provider==='string'?{provider}:{})};
 if(imageInput?.routing==='auto'&&visualSession(model,id))
  connection.imageInput={projectId:id,session:imageInput.session,routing:'auto'};
 return connection;
}

export function registerGoalTool(server,cycle,project,manage,refreshBackground,hostJobs){
 if(manage&&!cycle){
  server.directorTool('manage_research_goal','研究者在当前发言委托你按目标持续推进、暂停或恢复时调用。start 可附上你从讨论中归纳的 objective。普通科研问题沿用正常对话。',{
   action:z.enum(['start','pause','resume']),objective:textField(600).optional()
  },manage);
 }
 if(!cycle)return;
 server.directorTool('update_research_goal','首次按研究者原意归纳 objective 和 criterion。引用文献、核对记录或实测用 evidence（默认），纯文字产物可选 text。证据型目标验收整个方向时省略 requirementItems，只验部分条目时填其编号，独立阶段成果填 []（如先汇报已读五篇）。目标、验收范围和交付类型沿用首次登记。能立即办理用 continue，已委托等回报用 wait，缺外部条件用 blocked。完成时用 complete，证据型附本轮回读的 refs，文字型在答复中交正文。',{
  objective:textField(600).optional(),criterion:textField(600).optional(),decision:z.enum(['continue','wait','blocked','complete']),
  completionMode:z.enum(['evidence','text']).optional(),requirementItems:z.array(z.number().int().positive()).max(12).optional(),
  note:textField(700),refs:z.array(textField(512)).max(12).optional()
 },args=>{
  const previous=cycle.report||cycle;
  const objective=args.objective||previous.objective,criterion=args.criterion||previous.criterion;
  const completionMode=args.completionMode||previous.completionMode||'evidence';
  const requirementItems=args.requirementItems===undefined?previous.requirementItems:[...new Set(args.requirementItems)].sort((a,b)=>a-b);
  if(!criterion)throw Error('请在 criterion 写明判断目标完成的条件。');
  if(previous.criterion&&(previous.objective!==objective||previous.criterion!==criterion||completionMode!==(previous.completionMode||'evidence')||
   JSON.stringify(previous.requirementItems)!==JSON.stringify(requirementItems)))
   throw Error('目标、验收条件、关联条目与交付类型已登记。请沿用原约定更新办理决定；变更研究方向需另设目标。');
  const direction=project.cp.researchDirection,revision=direction?.revision||1;
  const requirements=direction?.requirements||[];
  const requirementRevision=requirementItems?.length?(previous.requirementRevision??revision):undefined;
  if(requirementRevision!==undefined&&requirementRevision!==revision)throw Error('已绑定的方向条目来自另一版本。请按新方向另设目标。');
  if(requirementItems?.some(id=>!requirements.some(row=>row.item===id)))throw Error('目标关联的条目不在当前方向内。请回读方向中的验收项编号。');
  if(!previous.criterion){
   const definition={objective,criterion,completionMode,requirementItems,requirementRevision};
   cycle.registerDefinition?.(definition);
   Object.assign(cycle,definition);
  }
  if(args.refs?.some(ref=>!server.supplied.has(ref)))throw Error('先回读对应证据，再登记此次结论。');
  if(args.decision==='complete'&&completionMode==='evidence'&&
     !args.refs?.some(ref=>!/^X:(?:prior|research-note|discussion)\//.test(ref)))
   throw Error('完成证据型目标需要本轮已回读的依据。请将对应引用放入 refs。');
  if(args.decision==='complete'){
   refreshBackground?.();
   // A model can still use tools after reporting completion. Recheck against
   // the persisted project immediately before releasing the goal.
   const check=current=>checkDelivery(current,cycle.source,hostJobs,{revision,requirementItems,completionMode,refs:args.refs});
   check(project);
   cycle.checkDelivery=check;
  }
  cycle.report={objective,criterion,completionMode,requirementItems,requirementRevision,decision:args.decision,note:args.note,refs:args.refs||[]};
  return {recorded:true,decision:args.decision};
 });
}

function checkDelivery(project,source,hostJobs,{revision,requirementItems,completionMode,refs}){
 const used=new Set(refs);
 if(completionMode==='evidence'||requirementItems?.length){
  const direction=project.cp.researchDirection;
  if((direction?.revision||1)!==revision)throw Error('验收期间研究方向已变更，请按当前版重新核对。');
  const requirements=direction?.requirements||[];
  const selected=requirementItems?requirements.filter(item=>requirementItems.includes(item.item)):requirements;
  if(requirementItems&&selected.length!==requirementItems.length)throw Error('原方向的验收项已变更，请重新核对。');
  const missing=selected.filter(item=>{
   const review=project.cp.requirementReviews?.findLast(r=>r.projectId===project.id&&r.revision===revision&&r.item===item.item);
   for(const ref of review?.refs||[])used.add(ref);
   return review?.status!=='supported';
  });
  if(missing.length)throw Error('当前方向仍有未验收项 '+missing.map(r=>r.item).join('、')+'。按已取得的依据逐项复核，或登记尚缺的部分。');
 }
 checkMandates(project,source,hostJobs,used,completionMode==='evidence'&&requirementItems===undefined);
}

// The same project may contain independent work. Only follow commissions of
// this goal, including a first dispatch that preceded creation of its goal ID.
function checkMandates(project,source,hostJobs,used,wholeGoal){
 const evidence=project.cp.archivedEvidence||{};
 const requested=source?.turn&&project.cp.discussionLog?.find(t=>t.id===source.turn&&t.followUp==='pursue_goal');
 const orders=Object.values(evidence).filter(e=>e?.origin?.workType==='scientific_draft'&&
  (!e.origin.projectId||e.origin.projectId===project.id));
 const byRoot=new Map(),commissioned=new Set(),required=new Set();
 for(const entry of orders){
  const key=entry.origin.mandateRef||entry.ref;
  byRoot.set(key,entry);
  if((source?.id&&entry.origin.goalSource?.id===source.id)||requested?.dispatchRef===entry.ref)commissioned.add(key);
 }
 if(!commissioned.size)return;
 const measurement=step=>hostJobs?.receiptForDraft?.(project.id,step.ref,step.data.stage==='approved'?step.data.jobId:null);
 // Follow immutable source pointers and both sides of a derived measurement.
 // The set also bounds traversal of cyclic references from imported records.
 for(const linked of used){
  if(typeof linked!=='string')continue;
  const item=evidence[linked];
  if(item?.origin?.sourceRef)used.add(item.origin.sourceRef);
  if(item?.kind==='measurement'){
   for(const side of [item.data?.left,item.data?.right])if(side?.evidenceRef)used.add(side.evidenceRef);
  }
  const [kind,id,jobId,attempt]=linked.split('/');
  const receipt=kind==='X:host-job'&&id===project.id;
  for(const entry of orders){
   if(receipt?entry.data.jobId!==jobId:entry.ref!==linked)continue;
   const key=entry.origin.mandateRef||entry.ref;
   if(!commissioned.has(key))continue;
   const bound=receipt&&measurement(entry);
   if(!bound||bound.attempt===Number(attempt))required.add(key);
  }
 }
 for(const key of commissioned){
  const root=evidence[key],latest=byRoot.get(key);
  // Partial reports can stand on independent evidence. A whole-goal verdict
  // cannot silently omit its own formal commission by citing a different row.
  const version=root?.origin.directionRevision;
  const applicable=version==null||version===(project.cp.researchDirection?.revision||1);
  if(!required.has(key)&&!(wholeGoal&&applicable&&root?.origin.mandate))continue;
  if(!root)throw Error('原科研委托无法回查，请核对 '+key+' 后再验收。');
  const last=measurement(latest);
  const outcome=last?deliveryAt(root,latest,last).outcome:root.data.outcome;
  const acceptedStep=outcome?.sourceRef||root.data.deliveryReports?.[outcome?.receiptRef]?.sourceRef||key;
  if(outcome?.state!=='accepted'||acceptedStep!==latest.ref||
     (hostJobs?.receiptForDraft&&(!last||last.status!=='succeeded'||last.receiptRef!==outcome.receiptRef)))
   throw Error('目标的实测委托尚未完成原单验收。请沿 '+key+' 核对最新步骤 '+latest.ref+'，收取原岗回报并验收，或给出阶段判断和缺口。');
 }
}

function signals(project,operation){
 const cp=project.cp;
 const orders=(cp.database?.orders||[]).map(o=>[o.id,o.status]);
 const reports=Object.values(cp.archivedEvidence||{}).filter(e=>e?.origin?.execution==='background'&&
  !['queued','running'].includes(e.data?.status)).map(e=>[e.ref,e.data.status,e.data.stage,Object.keys(e.data.deliveryReports||{}),e.data.outcome?.state,e.data.outcome?.receiptRef]);
 const jobs=(project.hostJobs||[]).filter(j=>!['queued','running','waiting_dependency','stopping'].includes(j.status))
  .map(j=>[j.id,j.attempt,j.status]);
 const board=projectWorkProgress(project),alerts=currentWorkAlerts(board),{roles}=board;
 const pending=roles.some(r=>['active','waiting'].includes(r.state))||
  Object.values(cp.archivedEvidence||{}).some(e=>e?.origin?.execution==='background'&&['queued','running','issued','stopping'].includes(e.data?.status));
 const readings=(cp.paperQueue||[]).map(r=>[r.key||r.title,r.status]);
 // Recording a summary must never wake its author in a self-sustaining loop.
 const evidence=Object.keys(cp.archivedEvidence||{}).filter(ref=>!ref.startsWith('X:research-note/')).sort();
 // Compare the closing snapshot without this cycle's own reviews to the opening
 // snapshot. Earlier decisions for the same item still belong to that comparison.
 const reviews=new Map(),externalReviews=new Map();
 for(const review of cp.requirementReviews||[]){
  if(review.projectId!==project.id||review.revision!==(cp.researchDirection?.revision||1))continue;
  const decision=[review.status,[...(review.refs||[])].sort(),review.coverage];
  reviews.set(review.item,decision);
  if(operation&&review.operation!==operation)externalReviews.set(review.item,decision);
 }
 // Uploaded documents have content-based IDs. A fetched full text can also add
 // an original to an existing paper. Paired observations may change in place.
 const materials=(project.papers||[]).map(p=>[p.id,p.original]);
 const events=digest({orders,reports,jobs,evidence,alerts:alerts.map(a=>a.id),readings,
  batch:project.paperBatch?.state||null,materials,experiment:cp.experiment??null});
 const cursor=rows=>digest([events,[...rows].sort(([a],[b])=>a-b)]);
 const wake=cursor(reviews);
 const progress=digest([wake,cp.phase,
  cp.database?.experiments?.length,cp.database?.knowledge?.length,cp.commits?.length]);
 return {wake,externalWake:operation?cursor(externalReviews):wake,progress,alerts,pending};
}

function pauseReason(error){
 const message=String(error?.message||'');
 if(/401|403|认证|密钥|API.?key|credential/i.test(message))return '模型连接未通过认证，更新模型设置后可恢复目标。';
 if(/timeout|timed.out|超时|未及时/i.test(message))return '等待模型或工具回报超时。可先查看已交回的工单，再恢复目标。';
 if(/fetch|network|socket|connect|连接|模型地址|模型参数|OpenCode/i.test(message))return '工作台或模型连接中断，恢复连接后可继续目标。';
 if(/sqlite|ENOSPC|EACCES|保存|存储/i.test(message))return '研究记录未能保存，请检查数据目录后恢复。';
 return '负责人未能完成本轮办理。可在研究过程核对工具回执，恢复后继续。';
}
function scope(project){
 const dir=project.cp.researchDirection;
 return JSON.stringify(dir?[dir.revision||1,dir.mode,dir.limits]:null);
}
function inScope(project,row,grant){
 const direction=project.cp.researchDirection;
 // Starting a goal and recording its first direction can happen in either order in the same turn.
 return row.scope===scope(project)||(row.scope==='null'&&direction?.revision===1&&grant.originOperation&&
  direction.operation===grant.originOperation&&direction.sourceTurn===row.sourceTurn);
}

export function createGoalRunner({getProject,getGoal,setGoal,isBusy,runCycle,stopCycle}){
 const grants=new Map(),inflight=new Set();
 let closed=false;
 const read=id=>getGoal(id);
 function save(id,row){setGoal(id,{...row,updatedAt:new Date().toISOString()});}
 function status(id){
  const row=read(id);
  if(!row)return empty();
  const {objective,criterion,note,updatedAt}=row;
  if(!grants.has(id)&&['active','waiting','blocked'].includes(row.state))
   return {state:'paused',objective,criterion,note:'工作台连接已结束，恢复目标后可继续。',updatedAt};
  return {state:row.state,objective,criterion,note,updatedAt};
 }
 function revoke(id){
  const grant=grants.get(id);if(!grant)return;
  grants.delete(id);clearTimeout(grant.timer);
  if(grant.operation)stopCycle(id,grant.operation);
 }
 function schedule(id){
  const grant=grants.get(id);
  if(closed||!grant||grant.timer||grant.running||isBusy(id))return;
  grant.timer=setTimeout(()=>{
   grant.timer=null;
   const task=tick(id,grant).catch(error=>{
    if(grants.get(id)!==grant)return;
    revoke(id);const row=read(id);if(row)save(id,{...row,state:'paused',note:pauseReason(error)});
   }).finally(()=>inflight.delete(task));inflight.add(task);
  },80);
  grant.timer.unref?.();
 }
 async function tick(id,grant){
  if(grants.get(id)!==grant||isBusy(id))return;
  const project=getProject(id),row=read(id);
  if(!project||!row){revoke(id);return;}
  if(!inScope(project,row,grant)||project.cp.researchDirection?.mode==='paused'){
   revoke(id);save(id,{...row,state:'paused',note:'科研方向或权限已变化。请按当前方向恢复目标。'});return;
  }
  row.scope=scope(project);
  const before=signals(project);
  if(!grant.force&&row.cursor===before.wake)return;
  grant.force=false;grant.running=true;grant.operation=randomUUID();
  const seen=new Set(row.alertsSeen||[]);
  const alerts=[...before.alerts].sort((a,b)=>Number(seen.has(digest(a.id)))-Number(seen.has(digest(b.id))));
  const operation=grant.operation;
  const authority=goalExecutionScope(project);
  const preparations=row.preparations?.map(({id,attempt})=>{
   const job=project.hostJobs?.find(job=>job.id===id);
   return {id,attempt,currentAttempt:job?.attempt,status:job?.status,receiptRef:job?.receiptRef};
  });
  const cycle={preparations,source:{id:row.id,generation:row.generation,turn:row.sourceTurn,...(authority?{directionOperation:authority.operation}:{})},authority,objective:row.objective,criterion:row.criterion,completionMode:row.completionMode,
   request:row.request,note:row.lastDecision||row.note,requirementItems:row.requirementItems,requirementRevision:row.requirementRevision,
   alerts:alerts.slice(0,4),alertCount:before.alerts.length,report:null,
   registerDefinition(definition){
    if(grants.get(id)!==grant||grant.operation!==operation||grant.preempted===operation)throw Error('此轮目标已暂停办理。');
    save(id,{...read(id),...definition});
   }};
  try{
   save(id,{...row,state:'active',cursor:before.wake,note:'科研负责人正在核对目标与当前进展。'});
   const result=await runCycle({project,model:grant.model,operation:grant.operation,cycle});
   if(grants.get(id)!==grant)return;
   const current=getProject(id),after=signals(current,operation),decision=cycle.report;
   const unseen=after.externalWake!==before.wake;
   let state={wait:'waiting',complete:'completed',blocked:'blocked',continue:'active'}[decision?.decision];
   let note=decision?.note;
   if(result.partial&&state==='completed'){state='blocked';note='本轮答复的证据尚需核实，目标仍待验收。';}
   if(state==='completed'&&decision.completionMode==='text'&&!result.deliveredText){state='blocked';note='本轮尚未交付文字成果，目标仍待验收。';}
   if(state==='completed'){
    if(result.dispatched){state='waiting';note='本轮又派发了委托，等候岗位交回。';}
    else try{cycle.checkDelivery?.(current);}
    catch(error){state=after.pending?'waiting':'blocked';note=brief(error.message,700);}
   }
   if(state==='waiting'&&!after.pending&&!result.dispatched&&!unseen){
    state='blocked';note='当前没有在办工单可回传进展。'+(note||'');
   }
   if(!state&&!result.dispatched){state='blocked';note='负责人尚未登记下一步或完成判断，可恢复目标继续。';}
   // A concurrent return needs exactly one fresh inspection, even if an own
   // correction restored the previous status of the same item.
   const next={...row,alertsSeen:before.alerts.map(a=>digest(a.id)),lastOperation:grant.operation,lastDecision:brief(note||row.lastDecision,700),evidenceRefs:decision?.refs||[],cursor:unseen?null:after.wake,state:state||'waiting',objective:decision?.objective||cycle.objective,
    criterion:decision?.criterion||cycle.criterion,completionMode:decision?.completionMode||cycle.completionMode,requirementItems:cycle.requirementItems,
    requirementRevision:cycle.requirementRevision,note:note||(result.dispatched?'已派单，等候岗位交回。':'本轮已结束，等候新的工单进展。')};
   if(state==='active'){
    grant.force=unseen||after.progress!==before.progress;
    if(!grant.force){next.state='blocked';next.note='本轮没有新增证据或工单进展。'+next.note;}
   }
   if(state==='completed')grants.delete(id);
   save(id,next);
  }catch(error){
   if(grant.preempted!==grant.operation)throw error;
   grant.preempted=null;grant.force=true;
  }finally{
   grant.running=false;grant.operation=null;
   if(grants.get(id)===grant)schedule(id);
  }
 }
 function control({id,action,model,objective},source){
  const project=getProject(id);
  if(!project)throw new WorkbenchError('not_found','研究会话不存在。');
  if(!['start','resume','pause'].includes(action))throw new WorkbenchError('invalid_request','目标操作无效。');
  const old=read(id);
  if(action==='pause'){
   revoke(id);
   if(old&&!['paused','completed'].includes(old.state))save(id,{...old,state:'paused',note:pausedNote});
   return status(id);
  }
  if(!model?.token?.trim?.()||/[\r\n]/.test(model.token)||!model.model?.trim?.()||!model.base?.trim?.())throw new WorkbenchError('invalid_request','自动推进需要当前模型连接。');
  try{globalThis.ResearchModelTransport.endpointFor(model.base,model.protocol);}
  catch(error){throw new WorkbenchError('invalid_request',error.message);}
  if(objective!==undefined&&(action!=='start'||typeof objective!=='string'||!objective.trim()||objective.length>2000||objective.includes(model.token)))
   throw new WorkbenchError('invalid_request','请提供有效的研究方向。');
  if(project.cp.researchDirection?.mode==='paused')throw new WorkbenchError('forbidden','当前研究方向已暂停，请先在对话中恢复。');
  if(action==='resume'&&(!old||old.state==='completed'))throw new WorkbenchError('invalid_request','当前没有可恢复的目标。');
  const prior=grants.get(id);
  if(prior&&action==='resume'){
   if(!inScope(project,old,prior))throw new WorkbenchError('stale_project','研究方向或权限已变化。请先暂停目标，核对当前方向后再恢复。');
   // A running cycle keeps its original model object. Waiting goals still need a real wake event.
   const next=primaryGoalModel(model,id);
   if(!prior.model.imageInput)delete next.imageInput;
   if(old.state==='blocked'){
    save(id,{...old,state:'active',note:'正在重新核对阻塞条件。'});
    prior.force=true;
   }
   prior.model=next;
   if(old.state==='blocked')schedule(id);
   return status(id);
  }
  if(prior&&(!objective||objective.trim()===old?.request||(source&&old.sourceTurn===source.turn&&objective.trim()===old.controlObjective)))return status(id);
  const lastUser=project.cp.discussionLog?.findLast(t=>!t.actor||t.actor==='researcher');
  const request=brief(source?.question||objective||project.cp.researchDirection?.direction||lastUser?.question||project.goal,2000);
  if(!request)throw new WorkbenchError('invalid_request','请先说明研究方向。');
  revoke(id);
  const base=action==='resume'?old:{id:randomUUID(),generation:0,request,sourceOperation:source?.operation,
   ...(source?.preparation?{preparations:[source.preparation]}:{}),controlObjective:objective?.trim()||null,objective:brief(objective||request,2000),criterion:'',
   sourceTurn:source?.turn||(objective?null:project.cp.researchDirection?.sourceTurn||lastUser?.id||null)};
  save(id,{...base,generation:base.generation+1,state:'active',scope:scope(project),note:'等待科研负责人接手。'});
  grants.set(id,{originOperation:action==='start'?source?.operation:undefined,model:primaryGoalModel(model,id),force:true});
  schedule(id);return status(id);
 }
 // A tool may continue its originating turn. Only an explicit goal action can
 // replace another turn's goal or resume a paused grant.
 function followUp({id,model,objective},source,preparation){
  const old=read(id);
  const sameTurn=old?.sourceTurn===source.turn&&(!old.sourceOperation||old.sourceOperation===source.operation);
  if(old&&(sameTurn||old.state!=='completed')){
   const state=status(id).state;
   if(!sameTurn||!['active','waiting'].includes(state)){
    return {scheduled:false,state,reason:sameTurn?'goal_not_active':'other_goal',
     note:'本次未追加目标推进。需要实测时可按本问委托实验并沿原单回报。'};
   }
  }else{
   control({id,action:'start',model,objective},{...source,preparation});
   return {...status(id),scheduled:true};
  }
  if(preparation){
   const row=read(id),items=row.preparations||[];
   if(!items.some(item=>item.id===preparation.id&&item.attempt===preparation.attempt))
    save(id,{...row,preparations:[...items,preparation]});
  }
  return {...status(id),scheduled:true};
 }
 function preempt(id){
  const grant=grants.get(id);
  if(grant?.operation){grant.preempted=grant.operation;stopCycle(id,grant.operation);}
 }
 return {control,status,followUp,wake:schedule,preempt,
  async close(){closed=true;for(const id of grants.keys())revoke(id);await Promise.allSettled([...inflight]);}};
}
