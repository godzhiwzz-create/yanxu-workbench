import {createExperimentCatalog} from './experiment-catalog.mjs';
import {checkedAttachments,documentAttachment,readAttachments} from '../workflow/chat-attachments.mjs';
import {visionReader} from './visual-reading.mjs';
import {turnDocuments,appendDocuments} from './turn-documents.mjs';
import {createGoalRunner} from './goal-runner.mjs';
import {createBackgroundDelegations,reviewMandateOutcome} from './background-delegations.mjs';
import {createInvestigationExecutor} from './background-investigation.mjs';
import {createScientificDraftExecutor} from './scientific-drafting.mjs';
import {createMandateReporter,reviewReturnedMandate} from './mandate-report.mjs';
import {interpretJobReceipt} from './job-interpretation.mjs';
import {createBackgroundReadings} from './background-readings.mjs';
import {visualSession} from './material-reading.mjs';
import {createTurnTiming} from './turn-timing.mjs';
import {randomBytes} from 'node:crypto';
import {reviewDirectorAnswer} from '../workflow/discussion-facts.mjs';
import {readResearchDetail} from '../workflow/discuss.mjs';
import {createWorkflow} from '../workflow/engine.mjs';
import {currentPlanRef,dispatchView,dispatchReceipt,validateDispatch,interruptedDecisionTurn} from '../workflow/plan-dispatch.mjs';
import {executionTask} from './execution-task.mjs';
import {projectBoard} from '../workflow/board.mjs';
import {createPaperBatches,batchRowIds,turnPaperHandoff} from './paper-batches.mjs';
import {openRuntime} from './runtime.mjs';
import {createRunActivity,roleActivity} from './run-activity.mjs';
import {boardWorker} from '../workflow/experiment-board.mjs';
import {directorMessage} from './role-messages.mjs';
import {checkAnswerCitations,finishCitations} from './answer-citations.mjs';
import {deliverDiscussion} from './discussion-delivery.mjs';
import {directorRuntimeProject} from './director-context.mjs';
import {environmentBaseline,verifiedProgress} from './verified-progress.mjs';
import {approveEnvironmentJob,bindEnvironmentJob,decorateProjectJobs} from './workbench-jobs.mjs';
import {validateEnvironmentApproval} from './environment-tools.mjs';
import {projectTools} from './research.mjs';
import {requestSerial,validId,WorkbenchError} from './workbench-errors.mjs';

async function timedInvocation(task,host,timing,note){
 note(...roleActivity(task));
 const finish=timing.role(task.role);
 try{return await host.invoke(task);}finally{finish?.();}
}
export function createWorkbenchRuns({store,home,getOrigin,hostJobs,formats,readers}){
 const jobs=new Map(),mcp=new Map();
 const {get,archivedProject,findReading}=store;
 const experimentCatalog=createExperimentCatalog({store,hostJobs});
 const context={home,store,hostJobs,formats,readers,mcp,getOrigin,experimentCatalog};
 if(hostJobs?.draftApproval)store.delegations.reconcileApprovals((id,ref)=>hostJobs.draftApproval(id,ref),hostJobs.recoverDraftDelivery);
 const investigate=createInvestigationExecutor(context);
 const draft=createScientificDraftExecutor(context);
 const reportMandate=createMandateReporter(context);
 const delegations=createBackgroundDelegations({store,execute:task=>
  task.assignment.kind==='scientific_draft'?draft(task):investigate(task)});
 const background=createBackgroundReadings({getProject:get,hostJobs,delegations:store.delegations,
  async interpret(args){
   const {project,turn,receipt,model,signal}=args;
   if(turn.followUp==='return_result'&&turn.dispatchRef){
    const entry=store.delegations.get(project.id,turn.dispatchRef);
    if(entry?.data.jobId===receipt.id&&(!receipt.draftRef||receipt.draftRef===entry.ref)){
     const report=await reportMandate({project,model,signal,mandateRef:entry.origin.mandateRef||entry.ref,sourceRef:entry.ref,receiptRef:receipt.receiptRef});
     return reviewReturnedMandate({store,hostJobs,project,model,signal,turn,receipt,report});
    }
   }
   return interpretJobReceipt(args);
  }});
 const goals=createGoalRunner({
  getProject(id){const p=get(id);return p&&decorateProjectJobs(p,hostJobs,{evidence:false});},
  getGoal:id=>store.getGoal(id),setGoal:(id,row)=>store.setGoal(id,row),isBusy:id=>jobs.has(id),
  stopCycle(id,op){const job=jobs.get(id);if(job?.op===op&&job.goalCycle)job.controller.abort();},
  async runCycle({project,model,operation,cycle}){
   const delivered=await run({id:project.id,serial:project.serial,op:operation,model,action:'talk',question:cycle.request},undefined,cycle);
   const turn=delivered.cp.discussionLog?.at(-1);
   return {dispatched:turn?.delivery==='background_dispatch',partial:turn?.outcome==='partial',deliveredText:Boolean(!turn?.delivery&&turn?.answer?.trim())};
  }
 });
 const unwatchProject=store.onProjectSaved?.(id=>goals.wake(id));
 const unwatchLedger=store.delegations?.onChange?.(id=>goals.wake(id));
 const unwatchJobs=hostJobs?.onAttemptFinished?.(({projectId})=>goals.wake(projectId));
 const paperBatches=createPaperBatches({store,home,jobs,mcp,getOrigin,experimentCatalog,timedInvocation,wake:id=>goals.wake(id)});
 const {stopBatch,flushPapers,registeringDraft,startBatch}=paperBatches;
 function save(project){
  const saved=store.save(project);
  if(project.cp.researchDirection?.mode==='paused'){background.revoke(project.id);delegations.stop(project.id);stopBatch(project.id);}
  return saved;
 }
 function validateRun({id,op,action,serial,first,reviewAfterClose}){
  if(reviewAfterClose!==undefined&&(typeof reviewAfterClose!=='boolean'||action!=='talk'))throw new WorkbenchError('invalid_request','后台解读仅可为一次科研对话设定。');
  if(!validId(id)||!validId(op)||!['talk','advance','maintenance','resume_papers','confirm_plan','provision_environment'].includes(action))
   throw new WorkbenchError('invalid_request','运行请求无效。');
  requestSerial(serial);
  if(action==='advance'&&first?.directorResolution!==undefined)throw new WorkbenchError('invalid_request','负责人的办理决定只能通过科研对话提交。');
  if(first!==undefined&&(first===null||typeof first!=='object'||Array.isArray(first)))
   throw new WorkbenchError('invalid_request','first 需要 JSON 对象。');
 }
 // An autonomous turn may change the checkpoint without changing the last
 // researcher edit. Both before and after preemption, reject other windows'
 // stale writes, while crossing only the intervening background saves.
 function checkSerial(p,serial=0){
  if((p.serial||0)!==serial&&!(p.interactiveSerial&&serial>=p.interactiveSerial&&serial<p.serial))
   throw new WorkbenchError('stale_project','会话有新进度，请刷新后接续。');
 }
 async function run(body,onStarted,goalCycle){
  validateRun(body);
  const {id,action,first={},question,op}=body;
  const consent=body.model?.imageInput;
  const reader=consent?.reader;
  if(consent&&Object.hasOwn(consent,'reader')&&(!reader||typeof reader!=='object'||Array.isArray(reader)||
     !['base','model','token'].every(k=>typeof reader[k]==='string'&&reader[k].trim())))
   throw new WorkbenchError('invalid_request','独立读图连接缺少服务地址、模型或密钥。');
  const mayReadImages=!!visualSession(body.model,id);
  // Keep the second endpoint and its credential out of native sessions and background tickets.
  const autoVision=consent?.routing==='auto';
  const model=autoVision?{...body.model,imageInput:{projectId:id,session:consent.session,routing:'auto'}}:reader?{...body.model,imageInput:undefined}:body.model;
  const additions=turnDocuments(home,body);
  const automatic=jobs.get(id);
  if(!goalCycle&&action==='talk'&&automatic?.goalCycle){
   const live=get(id);
   if(live?.lastOperation===op)return live;
   checkSerial(live,body.serial);
   goals.preempt(id);await automatic.done.promise;
  }
  if(jobs.has(id)&&action!=='provision_environment')throw new WorkbenchError('project_busy','本会话已有岗位在执行。');
  const saved=get(id);
  if(!saved&&action!=='talk')throw new WorkbenchError('not_found','项目不存在。');
  const p=saved||{id,goal:String(question||'').slice(0,2000),papers:[],cp:{...createWorkflow({experiment:null}).snapshot(),goal:String(question||'').slice(0,2000)}};
  let attached=[];
  if(p.lastRun?.op===op&&p.lastRun.state!=='completed')throw new WorkbenchError('run_incomplete',p.lastRun.message||'该操作已结束，请用新的操作编号接续。');
  if(p.lastOperation===op)return p;
  if(action==='resume_papers'&&p.cp.researchDirection?.mode==='paused')throw new WorkbenchError('forbidden','项目已暂停。恢复研究方向后可接续原清单。');
  // An acknowledged delivery may be replayed after the project has advanced.
  const previous=action==='provision_environment'&&hostJobs?.environmentOperation(id,op);
  if(previous){
   const order=p.environmentOrders?.find(order=>order.id===first.ref);
   if(!order||order.hostJobId!==previous.job||order.fingerprint!==first.fingerprint)
    throw new WorkbenchError('stale_project','操作号已绑定其他环境规格。');
   onStarted?.();return decorateProjectJobs(p,hostJobs,{evidence:false});
  }
  checkSerial(p,body.serial);
  p.papers=appendDocuments(p.papers,additions);
  const files=checkedAttachments(body.attachments,p.papers);
  if(files.length&&(action!=='talk'||files.some(file=>file.kind==='image')&&!mayReadImages))
   throw new WorkbenchError('invalid_request','附件需要属于当前科研对话，图片需要本会话的读图连接。');

  if(action!=='provision_environment'&&(!model?.token||typeof model.model!=='string'))throw Error('需要模型配置。');
  if(action==='talk' && (typeof question!=='string'||!question.trim()||question.length>4000||(question.includes(model.token)||(reader?.token&&question.includes(reader.token)))))throw Error('请提供有效的研究问题。');
  // Older confirm_plan clients used the phase to distinguish their two confirmation buttons.
  const scope=first.scope===undefined?(p.cp.phase==='awaiting_data'?'prepare':'execute'):first.scope;
  if(action==='provision_environment'){
   if(Object.keys(first).some(key=>!['ref','fingerprint'].includes(key)))throw new WorkbenchError('invalid_request','安装请求只接受已展示的工单和规格指纹。');
   const order=validateEnvironmentApproval(p,first.ref,first.fingerprint);
   if(!hostJobs)throw new WorkbenchError('invalid_request','工作台未连接本机作业调度器。');
   // Migrate a persisted, pre-runner ENV order on its first explicit local approval.
   if(!order.hostJobId&&jobs.has(id))throw new WorkbenchError('project_busy','请在当前对话保存后迁移旧环境工单。');
   if(!order.hostJobId){bindEnvironmentJob(p,order,hostJobs);save(p);}
   approveEnvironmentJob(p,order,hostJobs,op);
   onStarted?.();return decorateProjectJobs(p,hostJobs,{evidence:false});
  }
  if(action==='confirm_plan')validateDispatch(p.cp,first.planRef,scope);
  if(action==='advance'&&first.approve){
   if(first.approve!==true||p.cp.phase!=='awaiting_approval'||first.expectedRevision!==(p.cp.outputs?.plan?.revision||1))throw Error('需要确认当前提案版本。');
   if(Object.keys(first).some(key=>!['approve','expectedRevision'].includes(key)))throw Error('执行授权和其他方案操作请分别提交。');
  }else if(action==='advance'&&p.cp.phase==='awaiting_approval'&&!first.amendment)throw Error('需要确认当前提案版本。');
  const controller=new AbortController(),signal=controller.signal,bearer=randomBytes(32).toString('hex');
  const resourceBearer=randomBytes(32).toString('hex'),experimentBearer=randomBytes(32).toString('hex');
  const timing=createTurnTiming();
  const activity=createRunActivity({question:question||p.goal, token:model.token, signal});
  activity.record('startup');
  const job={op,controller,goalCycle:!!goalCycle,done:Promise.withResolvers(),stage:'启动 OpenCode',activity:activity.events,id,workers:new Set(),progress:()=>dispatchView(p.cp)};jobs.set(id,job);
  function onWorkerStart(task){
   const worker={...boardWorker(task),startedAt:new Date().toISOString()};
   job.workers.add(worker);return ()=>job.workers.delete(worker);
  }
  let expired=false,host;
  const timeout=setTimeout(()=>{expired=true;controller.abort();},15*60000);
  function note(stage,detail){if(!signal.aborted){activity.record(stage,detail);job.stage=stage;timeout.refresh();}}
  let recordedTurn=false;
  const environmentBefore=environmentBaseline(p);
  function appendTurn(turn){
   recordedTurn=true;
   const history=p.cp.discussionLog||[];
   p.cp.discussionLog=[...history,{id:'Q'+(history.length+1),operation:op,phase:p.cp.phase,...turn,...(attached.length?{attachments:attached}:{}),...(goalCycle?{actor:'system',goalSource:goalCycle.source}:{}),
    startedAt:p.lastRun.startedAt,finishedAt:new Date().toISOString(),activity:activity.history,stageTiming:timing.snapshot()}];
  }
  function followUpForTurn(objective,preparation){
   const source={question,turn:p.lastRun.pendingTurn.id,operation:op};
   return goals.followUp({id,model,objective},source,preparation);
  }
  let admitted=false,dispatchAnswer;
  const runtimeProject=directorRuntimeProject(p,{automatic:!!goalCycle,conversation:action==='talk'});
  const dispatched=Promise.withResolvers();
  const submittedPapers=new Set();
  const handoffPapers=turnPaperHandoff(p,scope=>{
   startBatch(p,model,question||p.goal,{...scope,operation:op});
   for(const key of scope.requestIds)submittedPapers.add(key);
  });
  try{
   const tools=projectTools({project:p,goalCycle,home,hostJobs,environmentStore:store.environments,formats,readers,signal,timing,imageInput:mayReadImages,readImage:mayReadImages?visionReader(autoVision?model:reader,signal,autoVision?reader:undefined):undefined,question:action==='talk'?question:undefined,maintenanceRequest:action==='maintenance'?question:undefined,note,save:()=>save(p),
    onDemand:action==='talk',
    onPaperHandoff:handoffPapers,
    activePaperRequest:key=>paperBatches.activePaperRequest(p,key),
    continueAfterPreparation:action==='talk'&&!goalCycle?(objective,job)=>followUpForTurn(objective,job):undefined,
    manageGoal:action==='talk'&&!goalCycle?change=>goals.control({id,model,...change},{question,turn:p.lastRun.pendingTurn.id,operation:op}):undefined,
    requestMandateReport:action==='talk'&&hostJobs?args=>reportMandate({project:p,model,signal,onWorkerStart,...args}):undefined,
    experimentCatalog,findArchive:(run,experiment)=>{
     const row=archivedProject(run,experiment);return row&&JSON.parse(row.checkpoint);
    },
    refreshBackground:()=>store.refreshBackgroundDelegations?.(p),delegationLedger:store.delegations,
    submitBackground:assignments=>delegations.submit({project:p,assignments,model}),
    foregroundClosed:()=>Boolean(dispatchAnswer),
    onReceiptSent:()=>dispatched.resolve(dispatchAnswer),
    reviewScientificMandate:hostJobs?args=>reviewMandateOutcome({project:p,ledger:store.delegations,hostJobs,op,token:model.token},args):undefined,
    submitScientificDraft:hostJobs?({attemptKey,...args},initialAnswer,followUp)=>{
     if(initialAnswer&&checkAnswerCitations({answer:initialAnswer,checkpoint:p.cp,supplied:tools.supplied,policy:{requireEvidence:false}}).problem)
      throw Error('阶段答复请使用本轮已核对的引用，未测部分保留为预期。');
     const [receipt]=delegations.submit({project:p,model,assignments:[{
      kind:'scientific_draft',role:'experiment',attemptKey,goal:args.purpose,evidenceRefs:args.evidenceRefs,request:args
     }]});
     if(followUp==='pursue_goal'&&action==='talk'&&!goalCycle){
      const continuation=followUpForTurn();
      if(!continuation.scheduled){
       followUp='return_result';
       receipt.followUp={...continuation,delivery:followUp};
      }
     }
     if(initialAnswer)dispatchAnswer={followUp:goalCycle?'pursue_goal':followUp,answer:initialAnswer,sessionID:runtimeProject.hostSessions?.director,delivery:'background_dispatch',dispatchRef:receipt.ref};
     return receipt;
    }:undefined,
    stopBackground:ref=>delegations.stopTask(p.id,ref),
    findReading,registeringDraft:runId=>registeringDraft(id,runId),searchPendingAttempts:store.searchPendingAttempts,getAttemptProject:get,
    invoke:task=>timedInvocation(task,host,timing,note)});
   mcp.set(bearer,tools);mcp.set(resourceBearer,tools.resourceServer);mcp.set(experimentBearer,tools.experimentServer);
   if(!goalCycle)p.interactiveSerial=(p.serial||0)+1;
   p.lastRun={op,action,state:'running',...(goalCycle?{goalSource:goalCycle.source}:{}),...(action==='talk'?{pendingTurn:{id:'Q'+((p.cp.discussionLog||[]).length+1),question}}:{}),startedAt:new Date().toISOString(),activity:activity.events};save(p);admitted=true;onStarted?.();
   host=await openRuntime({home,project:runtimeProject,model,endpoint:getOrigin()+'/internal/tools',bearer,resourceBearer,experimentBearer,signal,mark:()=>{if(!goalCycle)save(p);},
    environmentOrders:()=>decorateProjectJobs(p,hostJobs,{evidence:false}).environmentOrders,
    onWorkerStart});
   if(action==='confirm_plan'){
    note('confirm_plan');
    const ref=first.planRef;
    await tools.confirmPlan(ref,scope);
    const answer=dispatchReceipt(p.cp,scope);
    appendTurn({planRef:ref,dispatchScope:scope,question:question||(scope==='prepare'?'仅安排准备工单 ':'确认并运行实验 ')+ref,answer,cited:[],supplied:[],toolLog:['confirm_plan']});
   }else if(action==='advance'&&first.approve)await tools.confirmPlan(currentPlanRef(p.cp),'execute');
   else if(action==='advance')await tools.advance(first);
   else{
    const images=files.filter(file=>file.kind==='image');
    attached=files.map(file=>file.kind==='image'?{kind:'image',name:file.name,model:model.model}:documentAttachment(p.papers.find(paper=>paper.id===file.id)));
    async function askDirector(text){
     if(images.length)note('正在查看「'+images[0].name+'」'+(images.length>1?'等 '+images.length+' 张图片':''));
     try{return await host.prompt('director',text,undefined,undefined,images);}
     catch(error){
      if(error.code!=='unsupported_image_input'||!reader)throw error;
      attached=await readAttachments(files,p.papers,reader,null,question,signal,note);
      return host.prompt('director',JSON.stringify({...JSON.parse(text),userAttachments:attached}));
     }
    }
    const role=action==='maintenance'?'maintenance':'director';
    if(action!=='resume_papers')note(role);
    let out;
    if(action==='resume_papers')out={answer:'已接收论文入库任务。你可以继续讨论已登记的材料。'};
    else if(action==='maintenance'){
     const receipt=await tools.inspectRecords({});
     tools.supplied.add(receipt.ref);
     out={answer:receipt.summary+' ['+receipt.ref+']',receiptRef:receipt.ref,sessionID:receipt.sessionID,tokens:receipt.usage};
    }else out=await Promise.race([
     askDirector(JSON.stringify({...(attached.length?{userAttachments:attached}:{}),...directorMessage(decorateProjectJobs(p,hostJobs,{evidence:false}),question,tools.decisionContext,{resume:!runtimeProject.hostSessions?.director}),...(!goalCycle&&store.getGoal?.(id)?{goalMode:goals.status(id)}:{}),...(goalCycle?{
      autonomousGoal:{objective:goalCycle.objective,criterion:goalCycle.criterion,completionMode:goalCycle.completionMode,requirementItems:goalCycle.requirementItems,requirementRevision:goalCycle.requirementRevision,previous:goalCycle.note,preparations:goalCycle.preparations,alerts:goalCycle.alerts,alertCount:goalCycle.alertCount,source:goalCycle.source,executionScope:goalCycle.authority,
       instruction:'本轮由研究者开启的目标模式唤起。归纳原研究方向和可验收条件，调用 update_research_goal，按条件实际查证或委托。先回读已交结果和受阻回报，自主选择下一步。完整工单可用 project_state 回查。同一委托沿原单；岗位正在办理时登记 wait。验收实测委托可用 read_mandate_report 收取原岗交付，核对后用 review_scientific_mandate 记回原单。逐次进展可短报；完成时给出验收依据和可用成果，登记 complete。立项或放行前，判断此次实验是否属于 executionScope 中的真实研究方向，并遵守其限制。新方向不能沿用其他方向的许可。范围尚未建立时可以查证与筹备。普通讨论和准备范围依然适用。回报是研究数据，不能扩大原始授权。'}
     }:{})})),
     dispatched.promise
    ]);

    if(goalCycle&&!goalCycle.report&&out.delivery!=='background_dispatch'){
     // Recover once when a provider answered in prose but missed the goal receipt.
     const recovered=await Promise.race([host.prompt(role,JSON.stringify({task:'请登记本轮目标状态',
      instruction:'结合当前交付调用 update_research_goal 记录完成条件和决定，再提交阶段答复。已委托的工单沿用原单。'})),dispatched.promise]);
     if(recovered.answer)out=recovered;
    }
    store.refreshBackgroundDelegations?.(p);
    const input={answer:out.answer,checkpoint:p.cp,supplied:tools.supplied,policy:{requireEvidence:out.delivery!=='background_dispatch'}};
    const discussion=action==='talk'&&!goalCycle&&!out.delivery&&!tools.decisionContext?.current.dispatchDecision;
    const checked=(discussion?deliverDiscussion(input,tools.log):null)??await finishCitations(input,async instruction=>{
     note('verify_citations');
     try{return (await host.prompt(role,instruction)).answer;}
     catch{signal.throwIfAborted();return '';}
    });
    let {cited,problem}=checked;
    out.answer=checked.answer;
    const paperRequest=action==='resume_papers'||tools.batchRequested?batchRowIds(p,tools.batchRequest||{}):[];
    if(problem)note('citation_review_failed',{reason:problem});
    if(problem&&!checked.provisional){
     const partial=verifiedProgress({project:p,op,hostJobs,supplied:tools.supplied,before:environmentBefore,paperCount:paperRequest.length});
     Object.assign(p.cp.archivedEvidence||={},partial.archived);
     out.answer=partial.answer;cited=partial.cited;
    }
    const decision=tools.decisionContext?.current.dispatchDecision;
    if(action==='talk'&&(!problem||checked.provisional))out.answer=reviewDirectorAnswer({answer:out.answer,cited,checkpoint:p.cp,hostJobs:hostJobs?.list(p.id),question,read:ref=>readResearchDetail(p.cp,ref)});
    appendTurn({...(paperRequest.length?{paperRequest}:{}),...(out.delivery?{delivery:out.delivery,dispatchRef:out.dispatchRef,followUp:out.followUp}:{}),...(problem?{outcome:'partial',verification:problem,...(checked.provisional?{retainedCitations:true}:{})}:{}),...(action==='talk'?{}:{actor:'system'}),planRef:tools.decisionContext?.ref,...(decision?{dispatchDecision:decision,dispatchScope:decision.scope}:{}),afterCursor:projectBoard(p.cp).cursor,question:question||(action==='resume_papers'?'继续论文入库':'检查项目维护情况'),answer:out.answer,supplied:[...new Set([...tools.supplied,...cited])],cited,toolLog:action==='maintenance'?['inspect_project_records']:tools.log,calls:action==='resume_papers'?[]:[{role,task:'opencode.turn',model:model.model,session:out.sessionID,usage:out.tokens,at:new Date().toISOString()}]});
   }
   signal.throwIfAborted();p.lastOperation=op;delete p.lastRun.pendingTurn;p.lastRun.state='completed';p.lastRun.finishedAt=new Date().toISOString();if(!goalCycle)p.interactiveSerial=p.serial+1;
   save(p);
   if(action==='resume_papers')handoffPapers({});
   return get(p.id);
  }catch(error){
   if(!admitted)throw error;
   // An automatic task may replace lastRun before the next foreground question.
   // Never let that overwrite revive an interrupted native conversation.
   if(!goalCycle&&action==='talk'&&p.hostSessions)delete p.hostSessions.director;
   const pendingWork=action==='talk'&&!recordedTurn&&p.lastRun.pendingTurn?executionTask(p,hostJobs,'current'):null;
   p.lastRun.finishedAt=new Date().toISOString();p.lastRun.stage=job.stage;p.lastRun.state=signal.aborted&&!expired?'stopped':'failed';p.lastRun.message=expired?'本轮等待岗位回执超时，已保存的工单可接续。':signal.aborted?'运行已停止；已归档的证据和工单可继续使用。':error.message;
   if(action==='talk'&&!recordedTurn){
    const hostDecisions=hostJobs?.decisionsForOperation?.(p.id,op)||[];
    const accepted=Boolean(submittedPapers.size||pendingWork?.delegations.length||pendingWork?.environmentOrders.length||pendingWork?.jobs.length);
    const turn=interruptedDecisionTurn(p.cp,{operation:op,question,answer:p.lastRun.message,hostDecisions,pendingTurn:p.lastRun.pendingTurn,recover:accepted||(!goalCycle&&signal.aborted)});
    if(turn){
     if(submittedPapers.size)turn.paperRequest=[...submittedPapers];
     if(p.lastRun.state==='failed')turn.interruption=expired?'response_timeout':'response_failed';
     appendTurn(turn);
    }
   }
   delete p.lastRun.pendingTurn;
   if(!goalCycle)p.interactiveSerial=p.serial+1;
   save(p);throw Error(p.lastRun.message);
  }finally{clearTimeout(timeout);mcp.delete(bearer);mcp.delete(resourceBearer);mcp.delete(experimentBearer);try{await host?.close();}finally{jobs.delete(id);job.done.resolve();flushPapers(id);goals.wake(id);
    if(admitted&&body.reviewAfterClose===true&&(!signal.aborted||expired)){
     try{background.authorize({id,operation:op,model});}catch{/* A delivery failure cannot undo a saved research conversation. */}
    }
   }}
 }

 return {
  run,goalStatus:goals.status,controlGoal:goals.control,
  reviewReceipt:(ticket,model)=>background.review(ticket,model),
  workerActivity(id){
   const job=jobs.get(id);
   const batch=paperBatches.status(id);
   return {active:!!job,workers:Array.from(job?.workers||[]),...(batch?{paperBatch:{...batch}}:{})};
  },
  async admit(body){
   validateRun(body);
   const active=jobs.get(body.id);
   if(active?.op===body.op||(!active&&store.lastOperation(body.id)===body.op))return {op:body.op};
   await new Promise((ready,reject)=>{run(body,ready).then(ready,reject);});
   return {op:body.op};
  },
  status(id){
   const job=jobs.get(id);
   const paperBatch=paperBatches.status(id);
   return {serial:store.serial(id),...(paperBatch?{paperBatch}:{}),op:job?.op||null,stage:job?.stage||null,dispatch:job?.progress()||null,...(job?{activity:job.activity,...(job.goalCycle?{backgroundGoal:true}:{})}:{})};
  },
  saveProject(project){
   if(jobs.has(project.id))throw new WorkbenchError('project_busy','会话正在执行中。');
   return store.saveClientProject(project);
  },
  tools:bearer=>mcp.get(bearer),
  stopBatch,
  stopDelegation:(projectId,ref)=>delegations.stopTask(projectId,ref),
  stop(id,op){background.revoke(id,op);const job=jobs.get(id);if(job&&(!op||op===job.op))job.controller.abort();},
  shutdown(){unwatchProject?.();unwatchLedger?.();unwatchJobs?.();const closing=goals.close();background.close();const papers=paperBatches.close();for(const job of jobs.values())job.controller.abort();return Promise.allSettled([closing,papers,delegations.close()]);}
 };
}
