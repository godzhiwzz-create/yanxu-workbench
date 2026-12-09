import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {goalExecutionScope} from './goal-authority.mjs';
import {WorkbenchError} from './workbench-errors.mjs';
import {currentWorkAlerts,projectWorkProgress} from '../workflow/work-progress.mjs';

const empty=()=>({state:'off',objective:'',criterion:'',note:'',updatedAt:null});
const brief=(text,limit)=>typeof text==='string'?text.trim().slice(0,limit):'';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pausedNote='已暂停自动推进。已启动的作业可在实验看板查看或停止。';
const textField=max=>z.string().trim().min(1).max(max);

export function registerGoalTool(server,cycle,project,manage,refreshBackground){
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
  if(args.decision==='complete'&&completionMode==='evidence'&&!args.refs?.length)
   throw Error('完成证据型目标需要本轮已回读的依据。请将对应引用放入 refs。');
  if(args.decision==='complete'&&(completionMode==='evidence'||requirementItems?.length)){
   const selected=requirementItems?requirements.filter(item=>requirementItems.includes(item.item)):requirements;
   const missing=selected.filter(item=>{
    const review=project.cp.requirementReviews?.findLast(r=>r.projectId===project.id&&r.revision===revision&&r.item===item.item);
    return review?.status!=='supported';
   });
   if(missing.length)throw Error('当前方向仍有未验收项 '+missing.map(r=>r.item).join('、')+'。按已取得的依据逐项复核，或登记尚缺的部分。');
  }
  if(args.decision==='complete'&&args.refs?.length){
   refreshBackground?.();
   const evidence=project.cp.archivedEvidence||{};
   const orders=Object.values(evidence).filter(e=>e.origin?.workType==='scientific_draft'&&e.data?.jobId);
   const requested=project.cp.discussionLog?.find(turn=>turn.id===cycle.source?.turn&&turn.followUp==='pursue_goal');
   for(const ref of args.refs){
    const source=evidence[ref]?.origin?.sourceRef||ref;
    const [kind,projectId,jobId]=source.split('/');
    const entries=kind==='X:host-job'&&projectId===project.id
     ?orders.filter(e=>e.data.jobId===jobId)
     :[evidence[source]].filter(e=>e?.origin?.workType==='scientific_draft');
    for(const entry of entries){
     const root=evidence[entry.origin.mandateRef]||entry;
     const fromGoal=cycle.source?.id&&entry.origin.goalSource?.id===cycle.source.id;
     if(!fromGoal&&requested?.dispatchRef!==root.ref)continue;
     // Acceptance already binds the newest successful attempt. Earlier attempts
     // can also be cited when reporting a comparison across the same mandate.
     if(root.data.outcome?.state!=='accepted')
      throw Error('本次目标引用了其委托的实测。请沿 '+root.ref+' 收取实验主管对该尝试的回报并核对原单验收；若交付有缺口可先给阶段判断。');
    }
   }
  }
  cycle.report={objective,criterion,completionMode,requirementItems,requirementRevision,decision:args.decision,note:args.note,refs:args.refs||[]};
  return {recorded:true,decision:args.decision};
 });
}

function signals(project){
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
 const changes={orders,reports,jobs,alerts:alerts.map(a=>a.id),readings,batch:project.paperBatch?.state||null};
 const progress=digest([changes,cp.phase,Object.keys(cp.archivedEvidence||{}).sort(),cp.requirementReviews?.length,
  cp.database?.experiments?.length,cp.database?.knowledge?.length,cp.commits?.length]);
 return {wake:digest(changes),progress,alerts,pending};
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
  const direction=project.cp.researchDirection;
  // Starting a goal and recording its first direction are independent model calls
  // in the same human turn. Bind that initial scope regardless of call order.
  if(row.scope==='null'&&direction?.revision===1&&grant.originOperation&&
     direction.operation===grant.originOperation&&direction.sourceTurn===row.sourceTurn)row.scope=scope(project);
  if(scope(project)!==row.scope||direction?.mode==='paused'){
   revoke(id);save(id,{...row,state:'paused',note:'科研方向或权限已变化。请按当前方向恢复目标。'});return;
  }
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
   request:row.request,note:row.note,requirementItems:row.requirementItems,requirementRevision:row.requirementRevision,
   alerts:alerts.slice(0,4),alertCount:before.alerts.length,report:null,
   registerDefinition(definition){
    if(grants.get(id)!==grant||grant.operation!==operation||grant.preempted===operation)throw Error('此轮目标已暂停办理。');
    save(id,{...read(id),...definition});
   }};
  try{
   save(id,{...row,state:'active',cursor:before.wake,note:'科研负责人正在核对目标与当前进展。'});
   const result=await runCycle({project,model:grant.model,operation:grant.operation,cycle});
   if(grants.get(id)!==grant)return;
   const after=signals(getProject(id)),decision=cycle.report;
   let state={wait:'waiting',complete:'completed',blocked:'blocked',continue:'active'}[decision?.decision];
   let note=decision?.note;
   if(result.partial&&state==='completed'){state='blocked';note='本轮答复的证据尚需核实，目标仍待验收。';}
   if(state==='completed'&&decision.completionMode==='text'&&!result.deliveredText){state='blocked';note='本轮尚未交付文字成果，目标仍待验收。';}
   if(state==='waiting'&&!after.pending&&!result.dispatched&&after.wake===before.wake){
    state='blocked';note='当前没有在办工单可回传进展。'+(note||'');
   }
   if(!state&&!result.dispatched){state='blocked';note='负责人尚未登记下一步或完成判断，可恢复目标继续。';}
   const next={...row,alertsSeen:before.alerts.map(a=>digest(a.id)),lastOperation:grant.operation,evidenceRefs:decision?.refs||[],cursor:before.wake,state:state||'waiting',objective:decision?.objective||cycle.objective,
    criterion:decision?.criterion||cycle.criterion,completionMode:decision?.completionMode||cycle.completionMode,requirementItems:cycle.requirementItems,
    requirementRevision:cycle.requirementRevision,note:note||(result.dispatched?'已派单，等候岗位交回。':'本轮已结束，等候新的工单进展。')};
   if(state==='active'){
    grant.force=after.progress!==before.progress;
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
  if(!model?.token?.trim?.()||!model.model?.trim?.()||!model.base?.trim?.())throw new WorkbenchError('invalid_request','自动推进需要当前模型连接。');
  if(objective!==undefined&&(action!=='start'||typeof objective!=='string'||!objective.trim()||objective.length>2000||objective.includes(model.token)))
   throw new WorkbenchError('invalid_request','请提供有效的研究方向。');
  if(project.cp.researchDirection?.mode==='paused')throw new WorkbenchError('forbidden','当前研究方向已暂停，请先在对话中恢复。');
  if(action==='resume'&&(!old||old.state==='completed'))throw new WorkbenchError('invalid_request','当前没有可恢复的目标。');
  const prior=grants.get(id);
  if(prior&&action==='resume'&&old?.state==='blocked'){
   prior.force=true;save(id,{...old,state:'active',note:'正在重新核对阻塞条件。'});schedule(id);return status(id);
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
  grants.set(id,{originOperation:action==='start'?source?.operation:undefined,model:{base:model.base,token:model.token,model:model.model,protocol:model.protocol},force:true});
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
