import {createWorkspaceNavigation,directoryIndex} from './workspace-navigation.mjs';
import {createProjectHome} from './project-home.mjs';
import {createComposerFiles,imagePacket,imageMime} from './composer-files.mjs';
import {checkedAttachments,readAttachments} from './workflow/chat-attachments.mjs';
import {createGoalControls} from './goal-controls.mjs';
import {createWorkbenchOptions,sendsMessage} from './workbench-options.mjs';
import {createModelProfiles} from './model-profiles.mjs';
import {createModelPicker} from './model-picker.mjs';
import {admitWithReview,createModelConnections,serviceKey,serviceAddress,serviceTitle} from './model-connections.mjs';
import {createModelServices} from './model-services.mjs';
import {createPreferences} from './preferences.mjs';
import {createSessionSidebar} from './session-sidebar.mjs';
import {activeSidebarGroup,applySidebarChange} from './workflow/sidebar-directory.mjs';
import {answerElement} from './markdown.js';
import {diagnosticSection} from './run-diagnostics.mjs';
import {hasToolDiagnostic} from './workflow/tool-diagnostics.mjs';
import {createAnswerActions} from './answer-actions.mjs';
import {activeJob,createJobInspector} from './widgets/jobs.mjs';
import {environmentApproval} from './widgets/environment.mjs';
import {observeReceiptVisibility} from './widgets/receipt-visibility.mjs';
import {receiptDeliveryKey,receiptSlot,renderJobReplies,turnTimingSummary} from './widgets/job-replies.mjs';
import {renderDelegationReplies} from './widgets/delegation-replies.mjs';
import {currentWorkAlerts,projectWorkProgress} from './workflow/work-progress.mjs';
import {workMandates,reviewableReceipt} from './workflow/work-mandates.mjs';
import {createExperimentBoard} from './experiment-board.mjs';
import {boardWorker,backgroundReports,delegationStatusLabel,delegationContext} from './workflow/experiment-board.mjs';
import {hosted,request,pretty,runFailure,progressEntries,toolLabel,elapsedLabel} from './host.mjs';
import {callRole} from './workflow/model.mjs';
import {activityExcerpt} from './workflow/activity-excerpt.mjs';
import {needsResultReading,allowsResultDelivery,interruptedDecisionTurn,continuingExecution,preparePlan,currentPlanRef,validateDispatch,dispatchReceipt,directionAmendment} from './workflow/plan-dispatch.mjs';
import {createWorkflow,needsResolution,runUntilDecision} from './workflow/engine.mjs';
import {runResearchTurn,libraryRuns} from './research-turn.mjs';
import {extractPdf} from './literature.js';
import {forkResearch} from './workflow/vault.mjs';
import {createVault} from './vault.js';
import {historyStatus,livePaperLabel,paperQueueStatus,turnHistory} from './widgets/tasks.mjs';
import {createWorkPanel} from './widgets/work-panel.mjs';
import {widgetProviders} from './widgets/index.mjs';
import {runScopeText,frozenPlanFacts} from './widgets/dispatch.mjs';
import {createInspector} from './inspector.mjs';
import {collectLibrary} from './workflow/library-intake.mjs';
import {projectBoard} from './workflow/board.mjs';
import {createPairedImport} from './paired-import.mjs';
import {createComposerDrafts} from './composer-drafts.mjs';
import {canEditPairedInput} from './workflow/adapters/paired-import.mjs';
import './workflow/provider-presets.js';

const $=id=>document.getElementById(id);
const answerActions=createAnswerActions($('turns'));
const presets=globalThis.ResearchProviderPresets;
const inspector=createInspector();
$('evidence').onclick=e=>inspector.open({kind:'library'},e.currentTarget);
$('backupScope').onclick=e=>inspector.open({kind:'backup'},e.currentTarget);
const openWidgetSection=(kind,trigger)=>{toggleSidebar(false);inspector.open({kind},trigger);};
const renderWidgets=createWorkPanel({providers:widgetProviders,onError:id=>status('无法打开 '+id+' 的工作记录。')});
const labels={intake:'等待读取材料',catalog:'知识主管登记材料',propose:'负责人拟定提案',awaiting_data:'实验待数据，可继续讨论',awaiting_approval:'已拟定实验方案',delegate:'实验主管接单',preflight:'资源核对',execute:'执行实验',report:'汇总实测结果',review:'对照预期验收',maintain:'归档实验观测',continue:'研究下一步',next_proposal:'本轮已归档',science_hold:'等待科学验收补件',resource_hold:'等待资源补件',role_hold:'等待岗位补件'};
let database,current,modelConfig,busy=false,backupBusy=false;
const projects=new Map();
let draftProjectId=crypto.randomUUID(),draftGroupId=null,navigationIntent=0;
let directory={groups:[],sessions:{}};
const openSession=guarded(async id=>{
  if(current?.id===id){navigationIntent++;setNavigating(false);returnToChat();$('question').focus();return;}
  const intent=++navigationIntent,preview=busy;
  const cached=projects.get(id);
  if(!preview&&cached?.cp){selectSession(cached);return;}
  if(!preview)setNavigating(true);
  try{
   const session=hosted?await request('project?id='+encodeURIComponent(id)):cached;
   if(intent!==navigationIntent||!session)return;
   if(preview||busy){previewSession(session);return;}
   projects.set(id,session);selectSession(session);
  }finally{if(intent===navigationIntent)setNavigating(false);}
 });
const directoryView=createSessionSidebar({
 nav:$('projects'),pinnedNav:$('pinnedSessions'),addGroup:$('createSidebarGroup'),dialog:$('directoryDialog'),change:changeDirectory,
 newSession:id=>navigation.run('new',id),openSession:id=>navigation.run('session',id),
 onGroupCreated:id=>{
  if(navigation.current().area!=='home')return false;
  navigation.run('home',id);return true;
 },
 continueSession:hosted?guarded(continueSession):null
});
const options=createWorkbenchOptions();
const profileStorage={getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)};
const profiles=createModelProfiles(profileStorage,presets);
const visionProfiles=createModelProfiles(profileStorage,presets,'yanxu.vision-profiles');
const imageSessions=new Map(),backgroundPermissions=new Map();
let visionConfig=null,editingVision=false,manageConnection=false,editingConnectionId;
const connections=createModelConnections(profiles,config=>{
 modelConfig=config;imageSessions.clear();backgroundPermissions.clear();
});
const containsKey=text=>connections.containsSecret(text)||!!visionConfig?.token&&text.includes(visionConfig.token);
function pickConnection(){openModelSettings(null,false,true);}
function currentLabel(){
 const row=connections.current();
 return row?serviceTitle(row,presets,profiles.list())+' · '+row.model:'';
}
function refreshConnections(){
 const row=connections.current(),label=currentLabel();
 $('modelLabel').textContent=row?(profiles.list().some(other=>other.model===row.model&&serviceKey(other)!==serviceKey(row))?label:row.model):'选择模型';
 $('settings').title=row?label+' · '+serviceAddress(row):'选择模型';
 preferences.refresh();picker.refresh();
}
let switching=false;
async function chooseConnection(row){
 if(busy||switching)return;
 switching=true;
 try{
  const used=await connections.select(row);
  if($('modelPicker').open)$('modelPicker').close();
  if(!used){openModelSettings(row);return;}
  refreshConnections();
  status('下一条提问将使用 '+currentLabel()+'。');
 }finally{switching=false;}
}
const picker=createModelPicker({
 dialog:$('modelPicker'),query:$('modelQuery'),list:$('pickerModels'),profiles,presets,
 current:connections.current,connected:row=>!!connections.tokenFor(row),guard:guarded,choose:chooseConnection
});
const renderServices=createModelServices({
 profiles,connections,presets,choose:chooseConnection,guard:guarded,
 configure:row=>openModelSettings(row,false,true),refresh:refreshConnections,
 remove:async key=>{
  await profiles.removeService(row=>serviceKey(row)===key);
  connections.prune();refreshConnections();
  status(modelConfig?'已移除连接。当前使用 '+currentLabel()+'。':'已移除连接。请在发送前选择模型。');
 }
});
const projectOwner=()=>current?.id||draftProjectId;
const drafts=createComposerDrafts({
 storage:{getItem:key=>sessionStorage.getItem(key),setItem:(key,value)=>sessionStorage.setItem(key,value),removeItem:key=>sessionStorage.removeItem(key)},
 sensitive:containsKey
});
const composerFiles=createComposerFiles({owner:draftKey,drafts,locked:()=>busy,changed:()=>$('question').oninput(),notify:status});
function setBackgroundAccess(owner,allowed){
 if(allowed&&hosted&&modelConfig)backgroundPermissions.set(owner,modelConfig);
 else backgroundPermissions.delete(owner);
}

const preferences=createPreferences({hosted,
 state:()=>({directory,projects,model:currentLabel(),busy,ready:!!database}),
 change:changeDirectory,configureModel:()=>{pendingChat=false;pickConnection();},
 renderProfiles,
 modules:[options.general,options.appearance,options.knowledge,...(hosted?[options.experiment,{label:'后台办理',fields:[{
  label:'关闭页面后解读本会话下一问的回执',hint:'开启后，本机可保留这一问的模型连接最多 30 分钟。',
  value:()=>!!modelConfig&&backgroundPermissions.get(projectOwner())===modelConfig,
  change:value=>setBackgroundAccess(projectOwner(),value),disabled:()=>!modelConfig||busy
 }]}]:[]),options.defaults,{id:'backup',page:'backupActions',label:'会话备份',fields:[
  {label:'当前会话',actionLabel:'导出备份',action:()=>$('export').click(),disabled:()=>busy||backupBusy||!current},
  {label:'从文件恢复会话',actionLabel:'选择备份',action:()=>$('backup').click(),disabled:()=>busy||backupBusy||!database}
 ]}]
});
function modelForProject(id,{includeReader=true}={}){
 if(!modelConfig)return modelConfig;
 if(!imageSessions.has(id))imageSessions.set(id,crypto.randomUUID());
 return {...modelConfig,imageInput:{projectId:id,session:imageSessions.get(id),routing:'auto',...(includeReader&&visionConfig?{reader:visionConfig}:{})}};
}
const lastSession='yanxu-active-research';
let outgoing='', pendingChat=false, activity=null;
const goals=new Map(),goalChanges=new Map(),goalTranscriptVersions=new Map();
let pendingGoal=null;
const goalControls=createGoalControls({control:controlGoal});
function paintGoal(){
 goalControls.render({hosted,hasProject:!!current,projectId:current?.id||draftProjectId,goal:goals.get(current?.id),busy});
}
async function controlGoal(action,objective){
 const id=current?.id||draftProjectId;
 if(!hosted||!database)throw Error('目标推进需要已连接的本机工作台。');
 if(action!=='pause'&&!modelConfig){
  pendingGoal={id,action,objective};openModelSettings();return;
 }
 if(objective&&containsKey(objective))throw Error('方向中包含已配置的密钥，请移除后开始。');
 if(!current){
  if(action!=='start'||!objective)throw Error('请先输入想研究的方向。');
  await save({id,goal:objective,papers:[],cp:{...createWorkflow({experiment:null}).snapshot(),goal:objective}});
  render();
 }
 const epoch=(goalChanges.get(id)||0)+1;goalChanges.set(id,epoch);
 try{
  const updated=await request('goal',{id,action,...(objective?{objective}:{}),...(action==='pause'?{}:{model:modelForProject(id,{includeReader:false})})});
  if(goalChanges.get(id)===epoch)goals.set(id,updated);
 }finally{
  goalChanges.set(id,(goalChanges.get(id)||0)+1);
  if(current?.id===id){paintGoal();followHostJobs();}
 }
}
const workbenchTitle=document.title;
document.addEventListener('visibilitychange',()=>{if(!document.hidden)document.title=workbenchTitle;});
async function refreshGoal(id){
 const epoch=goalChanges.get(id);
 const next=await request('goal?id='+encodeURIComponent(id));
 if(current?.id!==id||goalChanges.get(id)!==epoch)return;
 const previous=goals.get(id);
 goals.set(id,next);paintGoal();
 if(document.hidden&&options.get('goalNotice')==='tab'&&['active','waiting'].includes(previous?.state)){
  if(next.state==='completed')document.title='目标已完成 · '+workbenchTitle;
  if(next.state==='blocked')document.title='目标受阻 · '+workbenchTitle;
 }
 const version=next.state+'|'+next.updatedAt;
 if(document.hidden||next.state==='off'||busy||goalTranscriptVersions.get(id)===version)return;
 // Show the director's committed goal turns even when they finish with the board or another tab open.
 const project=await request('project?id='+encodeURIComponent(id));
 if(current?.id!==id||busy||goalChanges.get(id)!==epoch||goals.get(id)!==next)return;
 goalTranscriptVersions.set(id,version);
 if(project.serial>current.serial){selectSaved(project);render();}
}
const stageLabels={search_discussion:'正在查找项目历史讨论',director:'正在分析研究问题',knowledge:'知识主管正在整理证据',reader:'正在阅读论文',lookup:'正在查询共享知识库',search_papers:'正在检索论文',import_paper:'正在读取并登记论文',read_evidence:'正在核对证据',list_saved_evidence:'正在查找已保存的引用',queue_papers:'正在登记论文清单'};
function currentStep(text){
 if($('activityText').textContent!==text)$('activityText').textContent=text;
}
function showActivityAge(){
 const since=activity?.lastUpdate;
 const seconds=Math.floor((Date.now()-since)/1000);
 const clock=$('activityAge');
 clock.hidden=!since||activity.stopping||seconds<15;
 if(!clock.hidden){
  const age=seconds<60?seconds+' 秒':Math.floor(seconds/60)+' 分钟';
  const label='上次更新于 '+age+'前';
  if(clock.textContent!==label)clock.textContent=label;
 }
}
function executionDiagnostics(failures){
 const section=diagnosticSection(failures);
 section.querySelector('header strong').textContent='执行诊断 · '+historyStatus(failures);
 return section;
}
function displaySteps(entries){
 if(!activity||activity.stopping||!entries.length)return;
 const pane=$('active'),last=entries.at(-1);
 const follow=!$('activityEarlier').open&&pane.scrollHeight-pane.clientHeight-pane.scrollTop<24;
 currentStep(last.text);
 if(activity.lastEntry?.id===last.id&&activity.lastEntry?.text===last.text)return;
 activity.lastEntry=last;
 activity.lastUpdate=Date.parse(last.at)||Date.now();showActivityAge();
 const history=entries.slice(0,-1).filter(event=>!hasToolDiagnostic(event)),earlier=history.slice(0,-2),recent=history.slice(-2);
 const failures=entries.filter(hasToolDiagnostic);
 if(failures.length){
  let holder=$('liveDiagnostics');
  if(!holder){
   holder=el('details');holder.id='liveDiagnostics';holder.append(el('summary','执行诊断'));
   $('activityEarlier').before(holder);
  }
  if(holder.dataset.last!==String(failures.at(-1).id)||holder.dataset.first!==String(failures[0].id)){
   holder.querySelector('section')?.remove();holder.append(executionDiagnostics(failures));
   holder.dataset.last=failures.at(-1).id;holder.dataset.first=failures[0].id;
  }
 }else $('liveDiagnostics')?.remove();
 $('earlierSteps').replaceChildren(...earlier.map(event=>el('li',event.text)));
 $('recentSteps').replaceChildren(...recent.map(event=>el('li',event.text)));
 $('activityEarlier').hidden=!earlier.length;
 $('recentSteps').hidden=!recent.length;
 // The server bounds its window. Avoid calling a truncated window the entire run.
 $('earlierLabel').textContent='更早的进展（'+earlier.length+' 条）';
 if(follow)pane.scrollTop=pane.scrollHeight;
}
function showStage(stage){
 if(!activity||activity.stopping||!stage)return;
 const text=activityExcerpt(stageLabels[stage]||pretty(stage),modelConfig?.token,160);
 const entries=activity.localSteps;
 if(entries.at(-1)?.text!==text){
  entries.push({id:(entries.at(-1)?.id||0)+1,stage:'workflow',text,at:new Date().toISOString()});
 }
 displaySteps(entries.slice(-32));
}
const stopCurrent=guarded(async()=>{
 const run=activity;if(!run||run.stopping)return;
 run.stopping=true;$('hostStop').disabled=true;showActivityAge();currentStep('正在停止当前任务…');
 board.sync();
 run.controller.abort();
 if(run.hostId)await stopHost(run);
});
$('hostStop').onclick=stopCurrent;
async function stopHost(run){
 if(run.stopSent||activity!==run)return;
 run.stopSent=true;
 try{await request('stop',{id:run.hostId,op:run.op});}
 catch{run.stopSent=false;if(activity===run){run.stopping=false;$('hostStop').disabled=false;status('停止请求未送达，可再次点击停止。');board.sync();}}
}

const isBoard=()=>location.hash==='#experiments';
const executionPhases=new Set(['delegate','preflight','execute','report','review','maintain','continue','correction','science_hold','resource_hold','role_hold']);
function experimentOperation(action,p,first){
 return action==='confirm_plan'||action==='advance'&&(first?.approve===true||executionPhases.has(p.cp.phase));
}
function openBoard(ref){
 if(typeof ref==='string')board.reveal(ref);
 navigation.run('experiments');
}
let jobTimer,jobPoll=0,jobRefresh=0,lastWatched=null;
const progressCache=new Map();
function updateBoardProgress(id,view){
 if(view)progressCache.set(id,currentWorkAlerts(view.progress));
 if(id!==current?.id)return;
 const alerts=!hosted&&current?currentWorkAlerts(projectWorkProgress(current,{active:busy,workers:activity?.workers||[]})):progressCache.get(id)||[];
 const blocked=alerts.filter(issue=>issue.state==='blocked').length,check=alerts.length-blocked;
 const label=[blocked&&'受阻 '+blocked,check&&'待核 '+check].filter(Boolean).join(' · ');
 const badge=$('boardAlertCount');
 if(badge.textContent!==label)badge.textContent=label;
 badge.hidden=!label;
}
const deliveryCache=new Map(),delegationCache=new Map(),reviewRequests=new Set(),automaticReviews=new Set();
let pendingReceipt=null;
async function readResult(item,manual=false,model=modelConfig){
 if(current?.id!==item.projectId)return;
 if(!model){
  if(manual){pendingReceipt=item;openModelSettings();}
  return;
 }
 if(reviewRequests.has(receiptDeliveryKey(item))||!manual&&automaticReviews.has(receiptDeliveryKey(item)))return;
 if(!manual)automaticReviews.add(receiptDeliveryKey(item));
 reviewRequests.add(receiptDeliveryKey(item));
 try{
  const reviewed=await request('jobs/interpret',{projectId:item.projectId,id:item.id,attempt:item.attempt,operation:item.operation,model,...(manual?{retry:true}:{})});
  const cache=deliveryCache.get(item.projectId);
  if(cache)cache.receipts=cache.receipts.map(r=>receiptDeliveryKey(r)===receiptDeliveryKey(reviewed)?reviewed:r);
  if(current?.id===item.projectId)paintJobReplies();
 }catch(error){if(manual)status(error.message);}
 finally{reviewRequests.delete(receiptDeliveryKey(item));queueMicrotask(resumeResultReadings);}
}
function resumeResultReadings(){
 if(!current||!modelConfig||busy||reviewRequests.size||current.cp.researchDirection?.mode==='paused')return;
 const turns=current.cp.discussionLog||[];
 for(const item of deliveryCache.get(current.id)?.receipts||[]){
  if(item.reviewState||!item.operation||!reviewableReceipt(item))continue;
  const turn=turns.find(t=>t.operation===item.operation&&t.actor!=='system');
  if(!allowsResultDelivery(turn)||!needsResultReading(turn,item,current.cp.archivedEvidence))continue;
  if(automaticReviews.has(receiptDeliveryKey(item)))continue;
  const model=connections.automaticReview(item);
  if(!model)continue;
  void readResult(item,false,model);break;
 }
}
const trackVisibility=hosted?observeReceiptVisibility(
 ({projectId,id,attempt,operation})=>request('jobs/visible',{projectId,id,attempt,operation}),
 (item,at)=>{
  const entries=deliveryCache.get(item.projectId)?.receipts||[],cached=entries.find(r=>receiptDeliveryKey(r)===receiptDeliveryKey(item));
  if(!cached||cached.timing?.firstVisibleAt)return;
  const delta=Date.parse(at)-Date.parse(cached.finishedAt);
  cached.timing={...cached.timing,firstVisibleAt:at,receiptToVisibleMs:Number.isFinite(delta)&&delta>=0?delta:null};
  if(current?.id===item.projectId)queueMicrotask(paintJobReplies);
 }
):null;
function visibleMandates(){
 const cached=current&&delegationCache.get(current.id);
 return cached&&cached.serial>=current.serial&&cached.mandates?cached.mandates:workMandates(current);
}
function visibleDelegations(){
 if(!current)return [];
 const snapshot=delegationCache.get(current.id);
 return snapshot&&snapshot.serial>=current.serial?snapshot.reports:backgroundReports(current);
}
const openReceiptEvidence=guarded(async(ref,trigger)=>{
 const id=current?.id,p=hosted?await request('project?id='+encodeURIComponent(id)):current;
 if(!p||id!==current?.id)return;
 inspector.context(p,projectBoard(p.cp),null,renderNotebookActions);
 inspector.open({kind:'source',ref},trigger);
});
const stopDelegation=guarded(async(ref)=>{
 const id=current?.id;if(!id)return;
 await request('delegations/stop',{id,ref});
 if(current?.id!==id)return;
 await refreshHostJobs(id,true);
 if(current?.id===id&&isBoard())board.reload();
});
function paintJobReplies(){
 if(current){
  const receipts=deliveryCache.get(current.id)?.receipts||[],container=$('turns');
  renderJobReplies(container,current.id,receipts,openJob,item=>void readResult(item,true),visibleMandates());
  renderDelegationReplies(container,current.id,visibleDelegations(),{statusLabel:delegationStatusLabel,contextLabel:delegationContext,open:openReceiptEvidence,openBoard,mandates:visibleMandates(),stop:stopDelegation});
  trackVisibility?.(container,current.id,receipts);
 }
 resumeResultReadings();
}
async function refreshHostJobs(id,force=false){
 const sequence=++jobRefresh;
 const query='?id='+encodeURIComponent(id);
 const [jobs,state]=await Promise.all([request('jobs'+query),request('status'+query)]);
 if(current?.id!==id||sequence!==jobRefresh)return;
 const changed=force||JSON.stringify(current.hostJobs||[])!==JSON.stringify(jobs);
 const key=JSON.stringify(jobs.filter(job=>job.attempt>1||job.receiptRef).map(job=>[job.id,job.attempt,job.receiptRef,job.readingCursor]));
 const previous=deliveryCache.get(id),needReceipts=force||key!==previous?.key||previous?.receipts.some(item=>item.reviewState==='reading');
 const needBoard=changed||state.serial!==delegationCache.get(id)?.serial;
 if(!needBoard&&!needReceipts)return;
 const [view,receipts]=await Promise.all([needBoard?request('experiment-board'+query):null,
  needReceipts&&key!=='[]'?request('jobs/updates'+query):null]);
 if(current?.id!==id||sequence!==jobRefresh)return;
 if(needReceipts)deliveryCache.set(id,{key,receipts:receipts||[]});
 if(view){
  const reports=view.lanes.flatMap(lane=>lane.reports.filter(row=>row.execution==='background'));
  delegationCache.set(id,{serial:state.serial,reports,mandates:view.mandates});
  current.hostJobs=view.hostJobs;current.environmentOrders=view.environmentOrders;
  updateBoardProgress(id,view);
  paintWidgets();board.reload();
 }
 paintJobReplies();
}
function followHostJobs(){
 clearTimeout(jobTimer);const id=current?.id,epoch=++jobPoll;
 if(!hosted||!id){lastWatched=null;return;}
 if(document.hidden){
  lastWatched=null;
  if(options.get('goalNotice')==='tab'){
   const pollNotice=async()=>{
    try{await refreshGoal(id);}catch{/* A later poll can observe the goal. */}
    if(epoch===jobPoll&&(busy||['active','waiting'].includes(goals.get(id)?.state)))jobTimer=setTimeout(pollNotice,12000);
   };
   jobTimer=setTimeout(pollNotice,1200);
  }
  return;
 }
 const first=lastWatched!==id;lastWatched=id;
 async function tick(){
  try{await Promise.all([refreshGoal(id),isBoard()?Promise.resolve():refreshHostJobs(id,first)]);}catch{/* A refreshed page or the next successful poll recovers the view. */}
  if(epoch===jobPoll)followHostJobs();
 }
 const pending=current.hostJobs?.some(activeJob)||visibleDelegations().some(row=>['queued','running','stopping'].includes(row.status));
 jobTimer=setTimeout(tick,first?0:pending?1100:4000);
}
document.addEventListener('visibilitychange',followHostJobs);
const openJob=guarded(createJobInspector({projectId:()=>current?.id,changed:id=>refreshHostJobs(id,true)}));
async function stopEnvironment(order){
 if(!order.hostJobId)return stopCurrent();
 await request('jobs/stop',{projectId:current.id,id:order.hostJobId,expectedAttempt:order.hostAttempt});
 await refreshHostJobs(current.id,true);
}
const board=createExperimentBoard({
 onProgress:updateBoardProgress,openJob,stopEnvironment:guarded(stopEnvironment),stopDelegation,
 context:()=>({project:current,busy,stopping:!!activity?.stopping,environmentTask:activity?.environmentTask,experimentTask:!!activity?.experimentTask,workers:activity?.workers||[]}),
 authorizeEnvironment:guarded(confirmEnvironment),
 act:guarded(async(command,ref)=>{
  if(command==='chat'){returnToChat();$('question').focus();return;}
  if(command==='stop')return stopCurrent();
  if(busy||!current)return;
  if(hosted){
   const id=current.id,p=await request('project?id='+encodeURIComponent(id));
   if(busy||current?.id!==id||!isBoard())return;
   if(p.serial!==current.serial){selectSaved(p);render();}
   if(ref&&ref!==currentPlanRef(p.cp))throw Error('方案已有新版本，请查看更新后的授权范围。');
  }
  if(command==='prepare'||command==='execute')return confirmCurrentPlan(ref,command);
  if(command==='data'){if(requireModel())openProject('data');return;}
  if(command==='resolve')return resolveHold();
  if(command==='resume')return advance({});
 }),
 openEvidence:openReceiptEvidence
});
function returnToChat(){
 if(navigation.current().area!=='chat')navigation.run('chat');
 else toggleSidebar(false);
}
const vault=createVault({
 getQueue:()=>paperQueueStatus(queueProject()),
 defaultCatalog:()=>options.get('catalog'),
 projects:()=>[...projects.values()].filter(p=>p.cp),
 saveReaderProject:async p=>{
  if(busy)throw Error('当前任务结束后即可挂载笔记。');
  await save(p,false);
 },
 onProject:async(id,target)=>{
  try{
  const intent=++navigationIntent,preview=busy;
  const p=hosted?await request('project?id='+encodeURIComponent(id)):projects.get(id);
  if(intent!==navigationIntent||!vault.isVault())return;
  if(!p)throw Error('此会话当前不可用。');
  if(preview||busy){previewSession(p,target.turn);return;}
  projects.set(id,p);selectSession(p);
  if(target.jobId)await openJob({id:target.jobId,projectId:id},target.attempt);
  else if(target.experiment)inspector.open({kind:'source',ref:target.experiment},$('evidence'));
  else if(Number.isInteger(target.turn))$('turns').querySelector('[data-turn-index="'+target.turn+'"]')?.scrollIntoView({block:'start'});
  }catch(error){const area=vault.isVault()?$('vault').shadowRoot.getElementById('vaultPage'):$('status');area.prepend(el('p',error.message));}
 }
});
const home=createProjectHome($('projectHome'),(action,id)=>navigation.run(action,id));
const navigation=createWorkspaceNavigation({location,history,show:showWorkspace,commands:{
 new:groupId=>{if(!busy)selectSession(null,groupId);},
 session:openSession,create:anchor=>directoryView.create(anchor),
 browse:()=>vault.browse(),preferences:()=>preferences.open(),restore:()=>$('backup').click()
}});
const areaTitles={home:'主页',chat:'科研负责人',experiments:'实验看板',knowledge:'知识库'};
async function showWorkspace({area}){
 navigationIntent++;setNavigating(false);toggleSidebar(false);
 const enteringHome=area==='home'&&$('projectHome').hidden;
 if(enteringHome){home.reset();$('homeStatus').hidden=true;}
 for(const [name,view,mode] of [['home','projectHome','home-mode'],['experiments','experimentBoard','experiment-mode'],['knowledge','vault','vault-mode']]){
  const enabled=area===name;
  document.body.classList.toggle(mode,enabled);$(view).hidden=!enabled;
 }
 $('areaTitle').textContent=areaTitles[area];$('backToChat').hidden=area==='chat';
 for(const button of document.querySelectorAll('[data-nav]')){
  if(button.dataset.nav===area&&area!=='chat')button.setAttribute('aria-current','page');
  else button.removeAttribute('aria-current');
 }
 if($('inspector').open)$('inspector').close();
 renderDirectory();board.sync();
 if(area==='home')$('projectHome').focus({preventScroll:true});
 if(area==='experiments')$('experimentBoard').focus({preventScroll:true});
 if(area==='chat')$('question').oninput();
 await vault.route();
}
for(const button of document.querySelectorAll('[data-nav]')){
 button.onclick=()=>{
  toggleSidebar(false);
  void navigation.run(button.dataset.nav);
  if(button.dataset.nav==='chat')$('question').focus({preventScroll:true});
 };
}
function draftKey(){return current?.id||'draft:'+(draftGroupId||'');}
function rememberSession(){
 try{sessionStorage.setItem(lastSession,draftKey());}catch{}
 try{if(current)localStorage.setItem(lastSession,current.id);else localStorage.removeItem(lastSession);}catch{}
}
function recallComposer(){
 $('question').value=drafts.get(draftKey()).text;
 $('question').oninput();
}
function setNavigating(value){
 $('chat').inert=value;
 $('chat').setAttribute('aria-busy',String(value));
}
function selectSession(p,groupId=null){
 navigationIntent++;setNavigating(false);
 returnToChat();
 current=p;draftGroupId=p?null:groupId;
 if(!p)draftProjectId=crypto.randomUUID();
 rememberSession();recallComposer();status('');toggleSidebar(false);render();
 $('question').focus();void guarded(()=>reconnect(p))();
}
function continuationDetails(cp){
 const prior=cp.continuation;
 const panel=el('details');panel.className='continuation-details';
 panel.append(el('summary','接续自「'+prior.goal+'」'));
 for(const [label,value] of [['研究方向',prior.direction],['上次判断',prior.latest?.judgement],['反证',prior.latest?.counterevidence],['下一步',prior.latest?.next]]){
  if(value)panel.append(el('h3',label),el('p',value));
 }
 for(const ref of prior.refs||[]){
  const excerpt=cp.archivedEvidence?.[ref]?.data;if(!excerpt?.question)continue;
  const turn=el('details');
  turn.append(el('summary',excerpt.question),el('p',excerpt.answer));
  if(excerpt.truncated)turn.append(el('small','仅显示节选，全文保留在原会话。'));
  panel.append(turn);
 }
 panel.append(el('small','接续时保存的讨论摘要。执行授权和任务仍归原会话。'));
 return panel;
}
function previewSession(p,turnIndex){
 if(!p?.cp)throw Error('此会话当前不可用。');
 toggleSidebar(false);
 const dialog=$('sessionPreview'),body=$('previewBody');
 $('previewHeading').textContent=directory.sessions[p.id]?.name||p.goal;
 body.replaceChildren();
 // No active-session inspector, callbacks or read receipts in this snapshot.
 const turns=p.cp.discussionLog||[];
 for(const [i,turn] of turns.entries()){
  const row=el('section');row.dataset.index=i;
  if(turn.actor!=='system')row.append(el('h3','研究者'),el('p',turn.question));
  if(turn.answer)row.append(el('h3',turn.actor==='system'?'工作台动态':'科研负责人'),answerElement(turn.answer));
  body.append(row);
 }
 if(!turns.length)body.append(p.cp.continuation?continuationDetails(p.cp):el('p',p.goal));
 dialog.showModal();dialog.scrollTop=0;
 if(Number.isInteger(turnIndex))body.children[turnIndex]?.scrollIntoView({block:'start'});
}
async function continueSession(sourceId){
 if(busy||!hosted)return;
 const source=projects.get(sourceId);
 if(!source)throw Error('找不到要接续的会话。');
 const intent=++navigationIntent;
 const goal=('接续 · '+source.goal.replace(/^(接续 · )+/,'')).slice(0,2000);
 const groupId=directory.sessions[sourceId]?.groupId;
 setNavigating(true);
 try{
  const p=await request('save',{id:crypto.randomUUID(),goal,papers:[],continueFrom:sourceId,
   cp:{...createWorkflow({experiment:null}).snapshot(),goal},
   ...(groupId?{sidebarGroupId:groupId}:{})});
  projects.set(p.id,p);
  if(groupId)directory=await request('sidebar');
  if(busy||intent!==navigationIntent){renderDirectory();return;}
  selectSession(p);
  status('已在新会话接续研究。原会话的任务和执行授权留在原处。');
 }finally{if(intent===navigationIntent)setNavigating(false);}
}
function toggleSidebar(open){
 const mobile=matchMedia('(max-width:760px)').matches;
 document.body.classList.toggle('drawer-open',mobile&&open);
 $('scrim').hidden=!mobile||!open;
 $('menu').setAttribute('aria-expanded',String(mobile?open:!document.body.classList.contains('folded')));
 document.querySelector('main').inert=mobile&&open;
}
const mobileLayout=matchMedia('(max-width:760px)');
mobileLayout.addEventListener('change',()=>toggleSidebar(false));
function foldSidebar(closed){
 document.body.classList.toggle('folded',closed);
 try{localStorage.setItem('yanxu.sidebar.folded',String(closed));}catch{}
}
try{document.body.classList.toggle('folded',localStorage.getItem('yanxu.sidebar.folded')==='true');}catch{}
toggleSidebar(false);
$('menu').onclick=()=>{
 if(!mobileLayout.matches)foldSidebar(false);
 toggleSidebar(true);$('foldSidebar').focus();
};
function closeDrawer(){toggleSidebar(false);$('menu').focus();}
$('foldSidebar').onclick=()=>{if(!mobileLayout.matches)foldSidebar(true);closeDrawer();};
$('scrim').onclick=closeDrawer;
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&document.body.classList.contains('drawer-open')&&!document.querySelector('dialog[open]'))closeDrawer();
});
function el(tag,text){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;}
function status(msg){
 $('status').textContent=msg;
 for(const [id,visible] of [['experimentActionStatus',isBoard()],['homeStatus',!$('projectHome').hidden]]){
  $(id).hidden=!msg||!visible;
  if(visible)$(id).textContent=msg;
 }
}
function guarded(action){return async(...args)=>{try{await action(...args);}catch(e){const recorded=current?.lastRun;
 const alreadyShown=hosted&&!busy&&recorded&&['interrupted','failed','stopped'].includes(recorded.state)&&runFailure(recorded)===e.message;
 status(alreadyShown?'':e.message);const d=document.activeElement?.closest('dialog[open]')||document.querySelector('dialog[open]');if(d){let msg=d.querySelector('[role=alert]');if(!msg){msg=el('p');msg.setAttribute('role','alert');d.append(msg);}msg.textContent=e.message;}}};}
function button(parent,name,act){const btn=el('button',name);btn.type='button';btn.disabled=busy;btn.onclick=guarded(act);parent.append(btn);return btn;}
function appendHistory(article,turn,{expanded,progress}={}){
 if(!turn)return;
 const events=progressEntries(turn.activity);
 if(!progress&&!events.length&&!turn.toolLog?.length&&!turn.stage&&!turn.cited?.length&&!Number.isFinite(turn.stageTiming?.coveredMs))return;
 const run=JSON.stringify([current.id,turn.id||turn.op||(current.cp.discussionLog||[]).indexOf(turn)]);
 const failures=events.filter(hasToolDiagnostic);
 function populate(history){
  const timingText=turnTimingSummary(turn.stageTiming);
  if(timingText)history.append(el('p',timingText));
  if(failures.length)history.append(executionDiagnostics(failures));
  if(events[0]?.id>1)history.append(el('small','以下为最近 '+events.length+' 条进展'));
  const steps=events.length?events.filter(event=>!hasToolDiagnostic(event)).map(event=>event.text):(turn.toolLog||[]).map(toolLabel);
  if(!steps.length&&turn.stage)steps.push(pretty(turn.stage));
  if(steps.length){
   const list=el('ol');list.className='run-steps';
   for(const text of steps)list.append(el('li',text));
   history.append(list);
  }
  if(turn.cited?.length||(events.length&&turn.toolLog?.length)){
   const text=turn.cited?.length?'查看 '+turn.cited.length+' 处引用':'查看工具记录';
   const btn=button(history,text,e=>inspector.open({kind:'turn',turn},e.currentTarget));
   btn.className='turn-tools';btn.setAttribute('aria-haspopup','dialog');
  }
 }
 article.append(turnHistory({run,elapsed:elapsedLabel(turn.startedAt,turn.finishedAt),open:expanded?.has(run),progress,populate}));
}
function card(parent,heading,body,turn,history){
 if(!body)return;
 const a=el('article'),user=heading==='研究者';a.className=user?'user':'reply';
 const label=el('div',heading);label.className='speaker';a.append(label);
 appendHistory(a,turn,history);
 if(user)a.append(el('p',body));
 else a.append(answerElement(body,turn?.cited||[],(ref,trigger)=>inspector.open({kind:'source',ref},trigger),ref=>{
  const {title,sub}=inspector.titleFor(ref);return title+' · '+sub;
 }));
 parent.append(a);return a;
}
function paintWidgets(){
 const mandates=visibleMandates();
 renderWidgets({project:queueProject(),mandates,hosted,busy,openJob,receipts:deliveryCache.get(current?.id)?.receipts||[],progress:activity?.dispatch,confirm:guarded(({ref,scope})=>confirmCurrentPlan(ref,scope)),
  environmentOrder:activity?.environmentOrder,stopping:!!activity?.stopping,stopEnvironment:guarded(stopEnvironment),authorizeEnvironment:guarded(confirmEnvironment),openBoard,resumeExecution:guarded(()=>advance({})),addData:guarded(()=>openProject('data')),resolveHold:guarded(resolveHold),
  openSection:openWidgetSection,openEvidence:(ref,trigger)=>{toggleSidebar(false);inspector.open({kind:'source',ref},trigger);}});
}
function resolveHold(){
 if(busy){status('当前任务结束后可提交补件。');return;}
 const resolution=prompt('补充证据或说明你的决定')?.trim();
 if(resolution)return advance({resolution});
}
function updateProgress(run,data){
 if(activity!==run)return;
 const label=livePaperLabel(current,run,data);
 if((run.paperLabel||'')!==label){run.paperLabel=label;syncPaperDisplay();}
 if(run.hostId===current?.id)syncLiveBatch(data);
 if(JSON.stringify(run.dispatch)!==JSON.stringify(data.dispatch)){
  run.dispatch=data.dispatch;paintWidgets();
 }
 if(data.environmentOrder&&JSON.stringify(run.environmentOrder)!==JSON.stringify(data.environmentOrder)){
  run.environmentOrder=data.environmentOrder;run.environmentTask=true;paintWidgets();board.sync();
 }
 const entries=progressEntries(data.activity);
 if(entries.length)displaySteps(entries);
 else if(data.stage)showStage(data.stage);
}
// Per-paper phases change between saved checkpoints. Never save live labels back
// into the project, or borrow them from another conversation or a previous run.
let batchTimer,liveBatch;
function queueProject(){
 return current&&liveBatch?.project===current?{...current,paperBatch:liveBatch.status}:current;
}
function syncLiveBatch(data){
 const status=data.paperBatch;
 if(!current||current.paperBatch?.state!=='running'||status?.state!=='running'||
    current.paperBatch.operation!==status.operation||current.serial!==data.serial)return;
 if(JSON.stringify(queueProject().paperBatch)===JSON.stringify(status))return;
 liveBatch={project:current,status};
 syncPaperDisplay();paintWidgets();
}
function syncPaperDisplay(){
 vault.syncQueue();
 const project=queueProject(),queue=paperQueueStatus(project),badge=$('vaultProgress');
 const early=activity?.hostId===current?.id&&activity?.paperLabel;
 badge.hidden=!early&&(!queue||queue.state==='finished'&&!queue.pending);
 badge.textContent=badge.hidden?'':early||queue.label+' '+(queue.full+queue.abstract)+'/'+queue.total;
 $('openVault').setAttribute('aria-label',badge.hidden?'知识库':'知识库，'+(early||queue.title));
 for(const button of document.querySelectorAll('[data-reading-progress]')){
  const status=button.queueTurn?paperQueueStatus(project,button.queueTurn):queue;
  button.hidden=!status;
  if(!status)continue;
  button.dataset.state=status.state;
  button.firstElementChild.textContent='知识主管 · '+status.title;
  button.lastElementChild.textContent=status.state==='running'||status.state==='failed'?status.detail:'';
 }
}
function readingProgress(turn){
 const button=el('button');
 button.type='button';button.dataset.readingProgress='';button.queueTurn=turn;
 button.append(el('span'),el('small'));
 button.title='在知识库查看逐篇进度';
 button.onclick=async()=>{
  if($('inspector').open)$('inspector').close();
  await navigation.run('knowledge');
  if(vault.isVault())vault.revealQueue();
 };
 return button;
}
function followBatch(){
 clearTimeout(batchTimer);
 if(!hosted||busy||current?.paperBatch?.state!=='running')return;
 const id=current.id;
 batchTimer=setTimeout(async()=>{
  try{
   const state=await request('status?id='+encodeURIComponent(id));
   if(current?.id!==id||busy)return;
   syncLiveBatch(state);
   if(state.serial>current.serial){
    const p=await request('project?id='+encodeURIComponent(id));
    if(current?.id===id&&!busy&&p.serial>current.serial){selectSaved(p);render();return;}
   }
  }catch{/* Retry after a transient local disconnect. */}
  followBatch();
 },1800);
}
function render(){
 if(liveBatch?.project!==current)liveBatch=null;
 composerFiles.refresh();if(busy)composerFiles.close();
 $('menuData').hidden=current?.cp.phase!=='next_proposal'&&!canEditPairedInput(current?.cp);
 $('menuData').lastElementChild.textContent=current?.cp.phase==='next_proposal'?'提交下一批数据':current?.cp.experiment?.type==='paired-values'?'更新配对实验数据':'导入配对实验数据';
 if(current?.cp.phase==='next_proposal'){
  const {experiment,round}=current.cp;
  $('menuData').hidden=experiment?.type!=='paired-values'||round!==experiment.batches.length;
 }
 paintGoal();
 followHostJobs();followBatch();
 updateBoardProgress(current?.id);
 paintWidgets();
 board.sync();
 renderDirectory();
 $('activity').hidden=!busy;$('send').hidden=busy;$('hostStop').hidden=!busy;
 $('hostStop').disabled=!!activity?.stopping;
 const started=!!current||!!outgoing;
 $('active').hidden=!started;$('welcome').hidden=started;$('conversation').classList.toggle('blank',!started);
 $('backupScope').hidden=!current;$('export').hidden=!current;
 $('question').placeholder=busy?'可先写下一问，本轮结束后发送…':'说说你的研究想法…';
 $('send').disabled=busy||!database||!!composerFiles.missing().length||!($('question').value.trim()||composerFiles.files().length);
 $('addMaterial').hidden=false;
 for(const id of ['newProject','settings','restore','export','addMaterial'])$(id).disabled=busy;
 const turns=$('turns');
 const expanded=new Set(Array.from(turns.querySelectorAll('.turn-history[open]'),item=>item.dataset.run));
 const focused=document.activeElement?.closest('.turn-history')?.dataset.run;
 const readingFocused=document.activeElement?.matches('[data-reading-progress]');
 const openReceipts=new Set([...turns.querySelectorAll('details[data-receipt][open]')].map(el=>el.dataset.receipt));
 const focusedReceipt=document.activeElement?.closest('[data-receipt]')?.dataset.receipt;
 const openDelegations=new Set([...turns.querySelectorAll('[data-delegation-ref][open]')].map(el=>el.dataset.delegationRef));
 const delegationFocus=document.activeElement?.closest('.delegation-replies')&&document.activeElement.dataset.control;
 turns.replaceChildren();
 if(!current){
  syncPaperDisplay();
  $('title').textContent='';$('evidence').hidden=true;inspector.context(null,null);
  if(outgoing)card(turns,'研究者',outgoing);
  return;
 }
 const p=current,cp=p.cp,b=projectBoard(cp);
 $('title').textContent=p.goal;$('evidence').hidden=false;
 const maintain=hosted&&!busy?guarded(()=>{if(requireModel())return operation(()=>hostRun(p,'maintenance',{}));}):null;
 inspector.context(p,b,maintain,renderNotebookActions);
 const discussion=cp.discussionLog||[];
 const queueTurn=discussion.findLast(t=>t.paperRequest?.length)||discussion.findLast(t=>t.toolLog?.some(name=>String(name).split(' · ')[0]==='queue_papers'));
 if(cp.continuation)turns.append(continuationDetails(cp));
 for(const [index,t] of discussion.entries()){
  const question=t.actor==='system'?null:card(turns,'研究者',t.question);
  if(question&&t.attachments?.length){
   const details=el('details');details.className='turn-attachments';details.append(el('summary','附件 · '+t.attachments.length));
   for(const file of t.attachments)details.append(el('p',file.name+(file.observation?' · '+file.model+'\n'+file.observation:'')));
   question.append(details);
  }
  const speaker=t.calls?.at(-1)?.role==='maintenance'?'项目维护主管':t.actor==='system'?'工作台动态':'科研负责人';
  const progress=hosted&&t===queueTurn&&cp.paperQueue?.length?readingProgress(t):null;
  const answer=card(turns,speaker,t.answer,t,{expanded,progress});
  if(answer&&t.followUp)answer.append(el('small',t.followUp==='pursue_goal'?'本轮已安排按目标持续推进':'本次实验结束后在这里交回结果'));
  if(answer)answer.append(answerActions(p.id,t.id||'Q'+(index+1),t.answer));
  const anchor=question||answer;
  if(anchor)anchor.dataset.turnIndex=String(index);
  if(hosted)turns.append(receiptSlot(t,index));
 }
 if(!discussion.length&&!outgoing&&!cp.continuation)card(turns,'研究者',p.goal);
 syncPaperDisplay();
 if(hosted){
  turns.append(receiptSlot());paintJobReplies();
  for(const field of turns.querySelectorAll('[data-receipt]')){
   const disclosure=field.tagName==='DETAILS';
   if(disclosure)field.open=openReceipts.has(field.dataset.receipt);
   if(field.dataset.receipt===focusedReceipt)(disclosure?field.firstElementChild:field).focus({preventScroll:true});
  }
 }
 for(const item of turns.querySelectorAll('[data-delegation-ref]'))item.open=openDelegations.has(item.dataset.delegationRef);
 if(delegationFocus)[...turns.querySelectorAll('.delegation-replies [data-control]')].find(el=>el.dataset.control===delegationFocus)?.focus({preventScroll:true});
 if(outgoing)card(turns,'研究者',outgoing);
 if(hosted&&!busy&&p.lastRun&&['interrupted','failed','stopped'].includes(p.lastRun.state)&&!discussion.some(t=>t.operation===p.lastRun.op))card(turns,'运行记录',runFailure(p.lastRun),p.lastRun,{expanded});
 if(focused)for(const item of turns.querySelectorAll('.turn-history')){
  if(focused!==item.dataset.run)continue;
  const target=readingFocused&&item.querySelector('[data-reading-progress]:not([hidden])');
  (target||item.querySelector('summary')).focus({preventScroll:true});
 }
}

function renderNotebookActions(parent,section){
 const p=current,cp=p.cp,ph=cp.phase;
 const actions=el('div');actions.className='notebook-actions';
 function add(label,run){
  button(actions,label,()=>{$('inspector').close();return run();});
 }
 if(section==='library'){
  const pending=hosted&&cp.paperQueue?.filter(row=>row.status!=='full').length;
  if(hosted&&cp.paperQueue?.length){parent.append(readingProgress());syncPaperDisplay();}
  else if(p.paperBatch)parent.append(el('p',p.paperBatch.stage));
  if(p.paperBatch?.state==='running')add('停止后台入库',()=>request('stop-papers',{id:p.id}));
  else if(pending)add('继续补齐论文（'+pending+' 篇）',()=>{if(requireModel())return operation(()=>hostRun(p,'resume_papers',{}));});
  if(ph==='intake'&&p.papers.length)add('请负责人阅读材料',()=>{const question=$('question');if(question.value.trim()){question.focus();status('输入框里有草稿，可直接发送或清空后阅读已有材料。');return;}question.value='请阅读已有材料，回读证据并总结目前可以做出的研究判断。';question.oninput();return sendMessage();});
 }else if(section==='experiments'){
  add('打开实验看板',openBoard);actions.lastChild.disabled=false;
  if(busy){parent.append(actions);return;}
  if(['awaiting_data','awaiting_approval'].includes(ph))parent.append(el('h4',labels[ph]));
  else if(needsResolution(ph)&&cp.handoff){
   parent.append(el('h4','待补件'),el('p',cp.handoff.reason));
   if(cp.handoff.nextAction)parent.append(el('p',cp.handoff.nextAction));
  }
  if(ph==='awaiting_data')add('补交实验数据',()=>{if(requireModel())openProject('data');});
  else if(ph==='awaiting_approval'){
   const ref=currentPlanRef(cp),plan=cp.outputs.plan,protocol=plan.protocol;
   parent.append(el('p',frozenPlanFacts(plan).map(([,value])=>value).join(' · ')),el('p',runScopeText));
   const authorized=cp.planAuthorization?.planRef===ref&&cp.planAuthorization.scope==='execute';
   add(authorized?'手动接续实验':'手动执行本版实验',()=>confirmCurrentPlan(ref,'execute'));
   if(cp.experiment?.type==='paired-values' && protocol?.executor==='paired-values-v1'){
    const higher=protocol.better==='higher';
    parent.append(el('p',protocol.metric+' · 当前'+(higher?'越高越好':'越低越好')));
    add('改为'+(higher?'越低越好':'越高越好'),()=>advance(directionAmendment(cp,ref,higher?'lower':'higher')));
   }
   add('追加回报要求',()=>{const text=prompt('希望实验主管额外报告什么？')?.trim();if(text)return advance({amendment:{text,expectedRevision:plan.revision||1}});});
  }
  else if(needsResolution(ph)){
   if(cp.handoff?.outcome!=='decision'&&!['human','researcher','user'].includes(cp.handoff?.nextOwner))add('重试未完成的交接',()=>advance({}));
   add('提交补件',()=>{const resolution=prompt('补充证据或已经解决的条件')?.trim();if(resolution)return advance({resolution});});
  }
  else if(ph==='next_proposal'){
   if(cp.round<cp.experiment?.batches?.length)add('拟定下一批实验',()=>advance({nextRound:true}));
   else if(cp.experiment?.type==='paired-values')add('提交下一批数据',()=>{if(requireModel())openProject('next');});
  }
  else if(ph==='intake'&&p.papers.length)add('拟定实验方案',()=>advance({}));
  else if(ph!=='intake')add('继续当前工单',()=>advance({}));
 }
 if(actions.childElementCount)parent.append(actions);
}

function selectSaved(p){
 const previous=draftKey();
 if(!current&&p.id===draftProjectId)drafts.move(previous,p.id);
 projects.set(p.id,p);current=p;draftGroupId=null;
 rememberSession();
 if(previous!==p.id)recallComposer();
 vault.refresh();
 return p;
}
async function readDocument(f){
  if(/\.pdf$/i.test(f.name)){
   if(f.size>24*1024*1024)throw Error('PDF 超过 24 MiB，请拆分后重试。');
   const bytes=new Uint8Array(await f.arrayBuffer());
   const hash=await crypto.subtle.digest('SHA-256',bytes);
   const id='PDF-'+Array.from(new Uint8Array(hash).slice(0,12),b=>b.toString(16).padStart(2,'0')).join('');
   let content;
   try{content=await extractPdf(bytes,activity?.controller.signal);}
   catch(error){
    if(error.code!=='pdf_no_text')throw error;
    if(!hosted)throw Error('「'+f.name+'」缺少可提取的文字。可在本机工作台按页读图，或将所需页作为图片附上。');
    content={abstract:'',sourceKind:'PDF 原页',pageCount:error.pageCount,
     coverage:'已检查前 '+error.checkedPages+' 页，未提取到文字。可按物理页回读原图。'};
   }
   return {id,title:f.name,url:'project/'+encodeURIComponent(f.name),...content,...(hosted?{original:await uploadPdf(f)}:{})};
  }
  const abstract=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());if(!abstract.trim())throw Error(f.name+' 没有可读文本。');
  const sha=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(f.name+'\n'+abstract));
  const id='DOC-'+Array.from(new Uint8Array(sha).slice(0,12),b=>b.toString(16).padStart(2,'0')).join('');
  return {id,title:f.name,url:'project/'+encodeURIComponent(f.name),coverage:'用户提供的文本 '+f.name,sourceKind:'使用者提供的阅读文本',abstract};
}
async function uploadPdf(file){
 const response=await fetch('/api/pdf',{method:'POST',headers:{'Content-Type':'application/pdf'},body:file});
 const data=await response.json();if(!response.ok)throw Error(data.error);return data.hash;
}
async function reconnect(p){
 if(!hosted||!p||busy)return;
 const data=await request('status?id='+encodeURIComponent(p.id));
 if(p.id!==current?.id||busy)return;
 if(data.stage&&!data.backgroundGoal){
  await operation(()=>{
   if(p.lastRun?.op===data.op){activity.experimentTask=experimentOperation(p.lastRun.action,p);activity.environmentTask=p.lastRun.action==='provision_environment';}
   return watchRun(p,activity,data.op,data);
  });
 }else if(data.serial>current.serial){
  const saved=await request('project?id='+encodeURIComponent(p.id));
  if(current?.id===p.id&&!busy&&saved.serial>current.serial){selectSaved(saved);render();}
 }
}
async function loadFull(p){
 if(!p||p.cp||!hosted)return p;
 const full=await request('project?id='+encodeURIComponent(p.id));projects.set(p.id,full);return full;
}
async function reloadHost(){
 const rows=await request('projects?view=list');
 for(const p of rows)if(projects.get(p.id)?.serial!==p.serial)projects.set(p.id,p);
 const active=current;
 if(active){
  const saved=await loadFull(projects.get(active.id));
  if(current===active&&saved)current=saved;
 }
}
async function watchRun(p,run,op,initial){
 run.hostId=p.id;run.op=op;
 if(initial){updateProgress(run,initial);board.sync();}
 let misses=0;
 while(true){
  if(run.stopping)await stopHost(run);
  let state;
  try{state=await request('status?id='+encodeURIComponent(p.id));misses=0;}
  catch(error){
   if(!error.cause||++misses>=5)throw error;
   if(!run.stopping)currentStep('连接暂时中断，正在恢复进度…');
  }
  if(state){
   if(!state.stage||(state.op&&state.op!==op))break;
   updateProgress(run,state);
  }
  await new Promise(resolve=>setTimeout(resolve,650));
 }
 const saved=selectSaved(await request('project?id='+encodeURIComponent(p.id)));
 if(saved.lastRun?.op===op&&saved.lastRun.state!=='completed')throw Error(runFailure(saved.lastRun));
 return saved;
}
async function hostRun(p,action,fields){
 if(action==='provision_environment'){activity.environmentTask=true;board.sync();}
 if(experimentOperation(action,p,fields.first)){activity.experimentTask=true;board.sync();}
 if(!p.serial)p=await save(p);
 const run=activity,op=crypto.randomUUID();run.controller.signal.throwIfAborted();
 const payload={id:p.id,serial:p.serial||0,action,op,model:modelForProject(p.id),...fields};
 if(action==='talk')connections.bindTurn(p.id,op);
 try{
  let ticket;
  try{ticket=await admitWithReview(body=>request('run?background=1',body),payload,backgroundPermissions,modelConfig);}
  catch(error){
   if(!error.cause)throw error;
   // A lost acknowledgement may follow a successful admission. Check before retrying.
   const state=await request('status?id='+encodeURIComponent(p.id));
   if(state.op!==op){
    const saved=await request('project?id='+encodeURIComponent(p.id));
    if(saved.lastRun?.op!==op)throw error;
   }
  }
  if(ticket?.cp)return selectSaved(ticket);
  return await watchRun(p,run,op);
 }catch(error){
  try{await reloadHost();if(projects.has(p.id))selectSaved(await loadFull(projects.get(p.id)));}catch{}
  throw error;
 }
}
function renderDirectory(){
 const groupId=current?directory.sessions[current.id]?.groupId:draftGroupId;
 const name=directory.groups.find(group=>group.id===groupId)?.name||'';
 $('conversationGroup').textContent=name;$('conversationGroup').title=name;$('conversationGroup').hidden=!name;
 preferences.refresh();
 const route=navigation.current();
 const state={index:directoryIndex(directory,projects.values()),currentId:current?.id,busy,ready:!!database};
 directoryView.render({...state,directory,activeId:state.currentId,currentId:route.area==='chat'?state.currentId:null});
 if(route.area==='home')home.render(state,route.groupId);
}
function editLocalDirectory(tx,command,hasSession,onError,onRead,{allowMissingGroup=false}={}){
 const store=tx.objectStore('directory'),read=store.get('sidebar');
 read.onsuccess=()=>{
  try{
   const stored=read.result||{groups:[],sessions:{}};
   if(allowMissingGroup&&!activeSidebarGroup(stored,command.groupId)){onRead(stored);return;}
   const next=applySidebarChange(stored,command,hasSession);
   store.put(next,'sidebar');onRead(next);
  }catch(error){onError(error);tx.abort();}
 };
}
async function changeDirectory(command){
 const removed=command.op==='deleteGroup'?'draft:'+command.id:null;
 if(removed&&!drafts.canDetach(removed,'draft:'))throw Error('项目和独立会话中有多份未发送草稿，请先处理草稿再移除分组。');
 if(hosted)directory=await request('sidebar',command);
 else directory=await new Promise((resolve,reject)=>{
  const tx=database.transaction(['directory','projects'],'readwrite');let result,failure;
  const edit=exists=>editLocalDirectory(tx,command,exists,error=>{failure=error;},next=>{result=next;});
  if(command.op==='updateSession'){
   const lookup=tx.objectStore('projects').getKey(command.id);lookup.onsuccess=()=>edit(lookup.result!==undefined);
  }else edit(false);
  tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(failure||Error('目录保存失败，请检查浏览器存储。'));
 });
 if(removed)drafts.detach(removed,'draft:');
 if(draftGroupId&&!activeSidebarGroup(directory,draftGroupId)){
  draftGroupId=null;
  if(!current){
   rememberSession();recallComposer();composerFiles.refresh();
  }
 }
 renderDirectory();
}
function save(p,activate=true){
 const groupId=!p.serial&&p.id===draftProjectId?draftGroupId:null;
 const assignment=groupId?{op:'updateSession',id:p.id,groupId}:null;
 function record(next){
  projects.set(next.id,next);
  if(activate)selectSaved(next);
  else if(current?.id===next.id)current=next;
  if(assignment)renderDirectory();
  return next;
 }
 if(hosted)return (async()=>{
  let next;
  try{next=await request('save',groupId?{...p,sidebarGroupId:groupId}:p);}
  catch(error){
   if(!assignment||error.code!=='not_found')throw error;
   directory=await request('sidebar');
   if(activeSidebarGroup(directory,groupId))throw error;
   draftGroupId=null;renderDirectory();return record(await request('save',p));
  }
  if(assignment){
   if(activeSidebarGroup(directory,groupId))directory=applySidebarChange(directory,assignment,true);
   else directory=await request('sidebar');
  }
  return record(next);
 })();
 return new Promise((resolve,reject)=>{
  const tx=database.transaction(assignment?['projects','directory']:['projects'],'readwrite');
  const store=tx.objectStore('projects'),read=store.get(p.id),next={...p,serial:(p.serial||0)+1};
  let failure,updatedDirectory;
  read.onsuccess=()=>{
   if((read.result?.serial||0)!==(p.serial||0)){failure=Error('另一个标签页已更新此项目。请刷新后继续。');tx.abort();return;}
   store.put(next);
   if(assignment)editLocalDirectory(tx,assignment,true,error=>{failure=error;},result=>{updatedDirectory=result;},{allowMissingGroup:true});
  };
  tx.oncomplete=()=>{if(updatedDirectory)directory=updatedDirectory;resolve(record(next));};
  tx.onabort=()=>reject(failure||Error('项目保存失败，请检查浏览器可用空间。'));
 });
}
async function operation(fn){
 if(busy)return;
 busy=true;activity={controller:new AbortController(),stopping:false,startedAt:new Date().toISOString(),localSteps:[]};status('');
 $('activityEarlier').open=false;$('activityEarlier').hidden=true;$('recentSteps').hidden=true;
 $('liveDiagnostics')?.remove();
 $('activityAge').hidden=true;currentStep('正在准备本次任务…');render();
 $('activity').scrollIntoView({block:'nearest'});
 const clock=setInterval(showActivityAge,1000);
 try{await fn();status('');return true;}
 catch(error){if(!activity.stopping)throw error;status('本次任务已停止。');return false;}
 finally{clearInterval(clock);activity=null;busy=false;render();}
}
function localRunRecord(){
 return {activity:activity.localSteps,startedAt:activity.startedAt,finishedAt:new Date().toISOString()};
}
function requireModel(){if(modelConfig)return true;openModelSettings();status('配置后再点击刚才的操作。');return false;}
async function advance(first){
 if(!requireModel())return;
 await operation(async()=>{
  const p=current;
  if(hosted){await hostRun(p,'advance',{first});return;}
  activity.experimentTask=experimentOperation('advance',p,first);board.sync();
  await advanceLocal(p,first);
 });
}
async function advanceLocal(p,first){
  const signal=activity.controller.signal;
  const flow=createWorkflow({checkpoint:p.cp,model:{...modelConfig,signal},invoke:task=>invokeBrowserWorker(task,signal),onCheckpoint:async cp=>{signal.throwIfAborted();showStage(labels[cp.phase]||cp.phase);await save({...current,cp});render();}});
  const intake={papers:p.papers,goal:p.goal,library:collectLibrary(libraryRuns([...projects.values()]))};
  await runUntilDecision(flow,flow.phase==='intake'?intake:first,activity.controller.signal);
}
async function confirmEnvironment(order){
 if(!hosted||!current)return;
 if(busy&&!order.hostJobId)throw Error('当前任务结束后可安排环境准备。');
 const id=current.id,{route,body}=environmentApproval(order,current);
 await request(route,body);
 await refreshHostJobs(id,true);
}
let pendingConfirmation=null;
async function confirmCurrentPlan(ref,scope){
 if(busy||currentPlanRef(current.cp)!==ref)return;
 if(!modelConfig){pendingConfirmation={id:current.id,ref,scope};openModelSettings();return;}
 await operation(()=>{activity.experimentTask=true;board.sync();return dispatchCurrent(current,ref,scope);});
}
async function invokeBrowserWorker(task,signal){
 const run=activity;
 if(!['experiment','resources'].includes(task.role))return callRole(task,{...modelConfig,signal});
 const worker={...boardWorker(task),startedAt:new Date().toISOString()};
 (run.workers??=[]).push(worker);board.sync();
 try{return await callRole(task,{...modelConfig,signal});}
 finally{run.workers=run.workers.filter(other=>other!==worker);board.sync();}
}
async function dispatchCurrent(p,ref,scope,question,{record=true,authorization={source:'plan_control',scope,planRef:ref}}={}){
 if(!hosted&&authorization.source==='director_decision'&&scope==='execute'&&continuingExecution(p.cp,ref)){
  await save({...p,cp:{...p.cp,planAuthorization:authorization}});
  await advanceLocal(current,{});
  return current.cp;
 }
 validateDispatch(p.cp,ref,scope);
 if(hosted)return hostRun(p,'confirm_plan',{first:{planRef:ref,scope},question});
 const project={...p,cp:structuredClone(p.cp)},signal=activity.controller.signal;
 let writing=Promise.resolve();
 await preparePlan({project,ref,signal,authorization,invoke:task=>invokeBrowserWorker(task,signal),
  inspect:async()=>({target:'浏览器环境',logicalCpus:navigator.hardwareConcurrency||null,limit:'静态工作台无法读取实际 GPU、可用内存或磁盘余量'}),
  save:()=>{
   const cp=structuredClone(project.cp);
   writing=writing.then(async()=>{await save({...current,cp});render();});
   return writing;
  }});
 signal.throwIfAborted();
 if(scope==='execute')await advanceLocal(current,{approve:true,expectedRevision:current.cp.outputs.plan.revision||1});
 if(!record)return current.cp;
 const history=current.cp.discussionLog||[];
 await save({...current,cp:{...current.cp,discussionLog:[...history,{id:'Q'+(history.length+1),phase:current.cp.phase,afterCursor:projectBoard(current.cp).cursor,planRef:ref,dispatchScope:scope,question:question||(scope==='prepare'?'仅安排准备工单 ':'确认并运行实验 ')+ref,answer:dispatchReceipt(current.cp,scope),supplied:[],cited:[],toolLog:['confirm_plan'],...localRunRecord()}]}});
}
const pairedDialog=createPairedImport({project:()=>current,guarded,commit:async(input,mode,close)=>{
 if(input.nextBatch||current?.cp.phase==='awaiting_data'){
  if(!requireModel())return;
  close();await advance(input);return;
 }
 const goal=current?.goal||$('question').value.trim()||'配对实验';
 const id=current?.id||draftProjectId;
 await save({...current,id,goal,papers:current?.papers||[],cp:{...(current?.cp||createWorkflow({experiment:null}).snapshot()),goal,...input}});
 close();render();
 status(mode==='correct'?'已修正所选批次，其他批次和指标保持不变。':mode==='replace'?'已整组替换配对数据。':'配对数据已添加，可以继续讨论实验。');
}});
function openProject(mode){pairedDialog.open(mode==='next');}
$('menuData').onclick=()=>{composerFiles.close();openProject(current?.cp.phase==='next_proposal'?'next':'data');};
$('question').oninput=()=>{
 drafts.change(draftKey(),{text:$('question').value});
 $('send').disabled=busy||!database||!!composerFiles.missing().length||!($('question').value.trim()||composerFiles.files().length);
 $('question').style.height='auto';$('question').style.height=Math.min(156,Math.max(52,$('question').scrollHeight))+'px';
};
$('settings').onclick=()=>{toggleSidebar(false);pendingChat=false;picker.open();};
$('pickerConnect').onclick=()=>{$('modelPicker').close();pickConnection();};
$('pickerManage').onclick=()=>{$('modelPicker').close();preferences.openModels();};
$('modelBox').onclose=()=>{resetConnectionTest();pendingReceipt=null;pendingConfirmation=null;pendingGoal=null;pendingChat=false;$('token').value='';};
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>b.closest('dialog').close();
for(const [id,p] of Object.entries(presets))$('provider').add(new Option(p.name,id));
function formToken(){
 try{
  const row={provider:$('provider').value,protocol:$('protocol').value,base:$('base').value.trim(),connectionId:editingConnectionId};
  if(!editingVision)return connections.tokenFor(row);
  const audience=serviceKey(row);
  return visionConfig&&serviceKey(visionConfig)===audience?visionConfig.token:undefined;
 }catch{return undefined;}
}
function syncKeyField(){
 const reuse=!!formToken();
 $('token').required=!reuse;
 $('token').placeholder=reuse?'留空沿用此连接的密钥':'输入服务商提供的密钥';
}
function fillModelFields(config){
 for(const id of ['base','model','protocol'])$(id).value=config[id];
 const preset=presets[$('provider').value];
 $('connectionAdvanced').open=$('provider').value==='custom'||config.base.replace(/\/+$/,'')!==preset.base.replace(/\/+$/,'')||config.protocol!==preset.protocol;
 $('suggestedModels').replaceChildren(...(preset.models||(preset.model?[preset.model]:[])).map(name=>new Option(name,name)));
 $('token').value='';syncKeyField();resetConnectionTest();
}
let testGeneration=0;
function resetConnectionTest(){
 testGeneration++;$('testModel').disabled=false;$('connectionStatus').textContent='';
}
function profileLabel(row,rows){return serviceTitle(row,presets,rows)+' · '+row.model+' · '+serviceAddress(row);}
window.addEventListener('storage',event=>{
 if(event.key===null||event.key==='yanxu.model-profiles'){
  const previous=connections.current();
  profiles.reload();connections.prune();refreshConnections();
  if(previous&&!modelConfig)status('当前连接已在其他页面移除，请重新选择模型。');
 }
 if(event.key===null||event.key==='yanxu.vision-profiles'){
  visionProfiles.reload();visionConfig=null;imageSessions.clear();preferences.refresh();
 }
 if(event.key===null||event.key.startsWith('yanxu.preference.')){options.reload();followHostJobs();}
 preferences.refresh();
});
function renderProfiles(panel){
 $('configureVision').disabled=busy;
 $('clearVision').hidden=!visionConfig&&!visionProfiles.defaultProfile();
 $('clearVision').disabled=busy;
 $('visionDescription').textContent='优先使用当前对话模型。仅在服务明确拒绝图片输入时使用备用模型。'+
  (visionConfig?' 备用模型：'+visionConfig.model+'。':visionProfiles.defaultProfile()?' 已保存备用连接，本页需重新填写密钥。':'');
 renderServices(panel,busy);
}
$('configureVision').onclick=()=>openModelSettings(null,true);
$('clearVision').onclick=guarded(async()=>{
 for(const row of visionProfiles.list())await visionProfiles.remove(row.id);
 visionConfig=null;imageSessions.clear();preferences.refresh();
});
function openModelSettings(selected,vision=false,manage=false){
 editingVision=vision;manageConnection=manage;
 $('modelTitle').textContent=vision?'读图模型':manage?'服务商连接':'连接对话模型';
 $('modelTestHint').textContent=vision?'测试会发送一张内置色块，核对模型辨认的颜色。':'测试连接会向所选模型发送一条固定消息。';
 $('modelBox').querySelector('[role=alert]')?.remove();
 const registry=vision?visionProfiles:profiles, fallback=vision?'qwen_vl':'deepseek';
 const rows=registry.list(),config=selected||(!manage&&((vision?visionConfig:connections.current())||registry.defaultProfile()))||{provider:fallback,...presets[fallback]};
 editingConnectionId=vision?undefined:(!selected&&manage?crypto.randomUUID():config.connectionId);
 $('savedConnections').replaceChildren(new Option('选择已保存的连接',''),...rows.map(row=>new Option(profileLabel(row,rows),row.id)));
 $('savedConnectionsLabel').hidden=!rows.length;
 $('provider').value=config.provider;fillModelFields(config);$('savedConnections').value=config.id||'';
 $('saveConnectionOnly').hidden=!manage||!modelConfig||!!selected;
 let action=manage?'保存并使用':vision?'应用':selected?'连接并使用':'应用';
 if(pendingGoal)action='应用并推进目标';
 if(pendingChat)action='应用并发送';
 if(pendingConfirmation)action=pendingConfirmation.scope==='execute'?'应用并运行实验':'应用并安排准备工单';
 $('testModel').textContent=vision?'测试读图':'测试连接';
 $('applyModel').textContent=action;
 $('modelBox').showModal();
}
$('provider').onchange=()=>{
 editingConnectionId=editingVision?undefined:crypto.randomUUID();
 fillModelFields(presets[$('provider').value]);
};
$('savedConnections').onchange=()=>{
 const row=(editingVision?visionProfiles:profiles).list().find(row=>row.id===$('savedConnections').value);
 if(row){
  editingConnectionId=row.connectionId;
  $('provider').value=row.provider;fillModelFields(row);
 }else{
  editingConnectionId=editingVision?undefined:crypto.randomUUID();
  fillModelFields(presets[$('provider').value]);
 }
 $('saveConnectionOnly').hidden=!manageConnection||!modelConfig||!!row;
};
for(const id of ['provider','base','model','protocol','token'])$(id).addEventListener('input',()=>{
 resetConnectionTest();if(id!=='token')$('savedConnections').value='';
});
$('base').oninput=$('protocol').onchange=syncKeyField;
function connectionFields(){
 let base;try{base=new URL($('base').value.trim());}catch{throw Error('请输入完整的模型服务地址。');}
 const local=hosted&&base.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(base.hostname);
 if((base.protocol!=='https:'&&!local)||base.username||base.password||base.search||base.hash)
  throw Error(hosted?'请使用 HTTPS 或本机回环 HTTP 地址，地址中请勿包含凭据、查询参数或片段。':'请使用不含凭据、查询参数或片段的 HTTPS 地址。');
 const token=$('token').value.trim()||formToken();
 if(!token)throw Error('请为这个模型服务地址填写密钥。');
 const model=$('model').value.trim();if(!model)throw Error('请填写模型名称。');
 globalThis.ResearchModelTransport.endpointFor(base.href,$('protocol').value);
 const secrets=[token,visionConfig?.token].filter(Boolean);
 if([base.href,model].some(value=>connections.containsSecret(value,true)||secrets.some(key=>value===key||key.length>=12&&value.includes(key))))
  throw Error('地址或模型名中包含密钥，请只在 API Key 栏填写。');
 return {base:base.href,model,token,protocol:$('protocol').value,provider:$('provider').value,researchRun:true,
  ...(editingConnectionId?{connectionId:editingConnectionId}:{})};
}
$('testModel').onclick=async()=>{
 if(!$('modelForm').reportValidity())return;
 const serial=++testGeneration;$('testModel').disabled=true;$('connectionStatus').textContent='正在联系模型服务…';
 try{
  const {base,model,protocol,token}=connectionFields();
  const config={base,model,protocol,token,...(editingVision?{purpose:'vision'}:{})};
  if(hosted)await request('model/test',config);else await globalThis.ResearchModelTransport.testConnection(config);
  if(testGeneration===serial)$('connectionStatus').textContent=editingVision?'读图成功，模型已辨认测试图颜色。':'连接成功，模型已回复。';
 }catch(error){if(testGeneration===serial)$('connectionStatus').textContent=error.message;}
 finally{if(testGeneration===serial)$('testModel').disabled=false;}
};
$('modelForm').onsubmit=guarded(async e=>{
 e.preventDefault();await submitConnection(true);
});
$('saveConnectionOnly').onclick=guarded(async()=>{
 if($('modelForm').reportValidity())await submitConnection(false);
});
async function submitConnection(use){
 if(switching||busy)return;
 const fields=connectionFields();
 switching=true;
 try{
  if(editingVision){
   const id=await visionProfiles.save(fields);await visionProfiles.setDefault(id);
   visionConfig=fields;imageSessions.clear();preferences.refresh();
   $('modelBox').close();status('已配置备用读图模型。');return;
  }
  await connections.save(fields,{use});
  refreshConnections();
 }finally{switching=false;}
 if(!use){
  $('modelBox').close();status('已保存连接。对话继续使用 '+currentLabel()+'。');return;
 }
 const owner=current?.id||draftProjectId;
 const resume=pendingChat,confirmation=pendingConfirmation,receipt=pendingReceipt,goalRequest=pendingGoal;
 pendingGoal=null;
 pendingReceipt=null;
 pendingConfirmation=null;pendingChat=false;$('token').value='';$('modelBox').close();status(backgroundPermissions.has(owner)?'已为本项目下一条提问启用后台解读。':'当前使用 '+currentLabel()+'。');

 if(confirmation&&confirmation.id===current?.id)await confirmCurrentPlan(confirmation.ref,confirmation.scope);
 else if(goalRequest&&goalRequest.id===(current?.id||draftProjectId))await controlGoal(goalRequest.action,goalRequest.objective);
 else if(resume)await sendMessage();
 else if(receipt)await readResult(receipt,true);
 else if(!manageConnection)resumeResultReadings();
}
async function sendMessage(){
 const selected=composerFiles.files().slice();
 const question=$('question').value.trim()||(selected.length?'请阅读这些附件，概括与研究相关的信息。':'');
 if(!question||busy)return;
 if(composerFiles.missing().length)throw Error('请重新选择标记的附件，或移除后再发送。');
 if(!database)throw Error('此浏览器无法保存会话，请检查站点存储权限。');
 if(!modelConfig){pendingChat=true;openModelSettings();return;}
 if(containsKey(question))throw Error('消息中包含已配置的密钥，请移除后发送。');
 let p=current||{id:draftProjectId,goal:question.slice(0,2000),papers:[],cp:{...createWorkflow({experiment:null}).snapshot(),goal:question.slice(0,2000)}};
 const priorCount=p.cp.discussionLog?.length||0;
 const submitted=drafts.take(draftKey());outgoing=question;$('question').value='';
 const turnOperation=crypto.randomUUID();
 function restoreUnsent(){
  // A question already recorded by the host is available in history. Do
  // not turn it into a second unsent message over the next draft.
  const recorded=current?.cp.discussionLog?.slice(priorCount).some(t=>t.question===question);
  if(recorded&&!submitted.files.length&&$('question').value)return;
  drafts.recover(draftKey(),submitted);recallComposer();
 }
 async function saveInterrupted(answer){
  if(hosted||current?.id!==p.id)return;
  const cp=current.cp,turn=interruptedDecisionTurn(cp,{operation:turnOperation,question,answer,
   recover:true,pendingTurn:{id:'Q'+((current.cp.discussionLog||[]).length+1),question}});
  if(!turn)return;
  const history=cp.discussionLog||[];
  await save({...current,cp:{...cp,discussionLog:[...history,{id:'Q'+(history.length+1),phase:cp.phase,...turn}]}});
 }
 try{
  const finished=await operation(async()=>{
   const inputs=[],documents=new Map(p.papers.map(paper=>[paper.id,paper]));
   for(const file of selected){
    if(imageMime(file)){inputs.push(await imagePacket(file));continue;}
    showStage('正在读取「'+file.name+'」');
    const paper=await readDocument(file);documents.set(paper.id,paper);inputs.push({kind:'document',id:paper.id});
   }
   const papers=[...documents.values()];checkedAttachments(inputs,papers);
   activity.controller.signal.throwIfAborted();
   if(hosted){
    const additions=papers.slice(p.papers.length);
    await hostRun(p,'talk',{question,...(inputs.length?{attachments:inputs}:{}),...(additions.length?{documents:additions}:{})});
    return;
   }
   if(papers.length!==p.papers.length)p=await save({...p,papers});
   const attachments=await readAttachments(inputs,papers,modelConfig,visionConfig,question,activity.controller.signal,showStage);
   let active=p;
   const cp=await runResearchTurn({attachments,operation:turnOperation,project:p,projects:[...projects.values()],question,model:{...modelConfig,signal:activity.controller.signal},note:showStage,
    resumeWork:async first=>{await advanceLocal(active,first);active=current;return active.cp;},
    designExperiment:async intent=>{
     await advanceLocal({...active,cp:{...active.cp,pendingPlanRequest:intent}});
     active=current;return active.cp;
    },
    dispatch:async(ref,scope,authorization)=>{const cp=await dispatchCurrent(active,ref,scope,question,{record:false,authorization});active=current;return cp;},
    saveReading:async(checkpoint,fresh)=>{
     activity.controller.signal.throwIfAborted();
     const papers=new Map(active.papers.map(paper=>[paper.id,paper]));
     for(const paper of fresh)papers.set(paper.id,paper);
     await save({...active,papers:[...papers.values()],cp:checkpoint});active=current;
    }});
   activity.controller.signal.throwIfAborted();
   Object.assign(cp.discussionLog.at(-1),localRunRecord(),attachments.length?{attachments}:{});
   await save({...active,cp});
  });
  if(finished===false){
   await saveInterrupted('本轮已停止。');
   restoreUnsent();
  }
 }catch(e){
  await saveInterrupted(e.message);
  restoreUnsent();
  throw e;
 }
 finally{
  outgoing='';render();$('question').oninput();
  const latest=Array.from($('turns').querySelectorAll('article.user')).at(-1);
  latest?.scrollIntoView({block:'start'});$('question').focus({preventScroll:true});
 }
}
$('chat').onsubmit=guarded(async e=>{e.preventDefault();await sendMessage();});
$('question').onkeydown=e=>{if(!busy&&sendsMessage(e,options.get('sendKey'))){e.preventDefault();$('chat').requestSubmit();}};
function backupName(goal,extension){
 const title=goal.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/gu,' ')
  .replace(/\s+/gu,' ').replace(/^[. ]+/u,'');
 const short=Array.from(title).slice(0,42).join('').replace(/[. ]+$/u,'');
 return '研序-'+(short||'项目备份')+'.'+extension;
}
function backupNotice(message){
 status(message);
 if($('preferences').open)preferences.backupNotice(message);
}
function backupAction(message,action){
 return async()=>{
  if(backupBusy||busy)return;
  backupBusy=true;preferences.refresh();backupNotice(message);
  try{backupNotice(await action());}
  catch(error){backupNotice(error.message||'备份操作失败，请重试。');}
  finally{backupBusy=false;preferences.refresh();}
 };
}
$('export').onclick=backupAction('正在准备会话备份…',async()=>{
 const project=current;
 let blob;
 if(hosted){
  const result=await fetch('/api/export?id='+encodeURIComponent(project.id));
  if(!result.ok)throw Error((await result.json()).error||'备份失败。');
  blob=await result.blob();
 }else{
  const {goal,papers,cp}=project;
  blob=new Blob([JSON.stringify({format:'yanxu-web/1',goal,papers,cp})],{type:'application/json'});
 }
 const url=URL.createObjectURL(blob),link=el('a');
 link.href=url;link.download=backupName(project.goal,hosted?'zip':'json');link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
 return '已请求下载「'+link.download+'」，可在浏览器下载列表中查看。';
});
async function restoreBackup(file){
 if(hosted&&/\.zip$/i.test(file.name)){
  const r=await fetch('/api/restore',{method:'POST',headers:{'Content-Type':'application/zip'},body:file});const p=await r.json();
  if(!r.ok)throw Error(p.error||'恢复失败。');
  projects.set(p.id,p);return p;
 }
 let v;
 try{v=JSON.parse(await file.text());}catch{throw Error('无法识别这份项目备份。');}
 if(v?.format!=='yanxu-web/1'||typeof v.goal!=='string'||!v.goal.trim()||!Array.isArray(v.papers)||(!v.papers.length&&v.cp?.phase!=='intake')||v.papers.some(p=>!p?.id||typeof p.abstract!=='string')||v.cp?.format!=='research-flow/1')throw Error('无法识别这份项目备份。');
 createWorkflow({checkpoint:v.cp});projectBoard(v.cp);
 const id=crypto.randomUUID();return save({id,goal:v.goal,papers:v.papers,cp:forkResearch(v.cp,id)},false);
}
$('backup').onchange=()=>{
 const file=$('backup').files[0];$('backup').value='';if(!file)return;
 return backupAction('正在核对并恢复会话…',async()=>{
  const intent=++navigationIntent;setNavigating(false);
  const p=await restoreBackup(file);
  const open=!busy&&intent===navigationIntent;
  if(open)selectSession(p);else renderDirectory();
  return '已恢复为独立会话「'+p.goal.slice(0,65)+'」。'+(open?'返回工作台即可查看。':'可从侧栏打开。')+'聊天图片、实验产物原件和运行环境需另行准备。';
 })();
};
async function initializeWorkspace(){
 $('retryConnection').hidden=true;status('');setNavigating(true);
 try{
  if(hosted){
   $('backup').accept='.zip,.json';await Promise.all([reloadHost(),request('sidebar').then(result=>{directory=result;})]);database=true;
   $('modelHint').textContent='模型按需接收任务与证据。工作台在内存中使用密钥，后台解读由你按次开启。';
  }else{
   database=await new Promise((ok,fail)=>{
    const open=indexedDB.open('yanxu-workspace',2);
    open.onblocked=()=>status('另一个研序窗口正在使用旧版会话目录。关闭旧窗口后，这里会自动继续。');
    open.onupgradeneeded=()=>{
     if(!open.result.objectStoreNames.contains('projects'))open.result.createObjectStore('projects',{keyPath:'id'});
     if(!open.result.objectStoreNames.contains('directory'))open.result.createObjectStore('directory');
    };
    open.onsuccess=()=>ok(open.result);open.onerror=()=>fail(open.error);
   });
   status('');
   const connection=database;
   connection.onversionchange=()=>{
    connection.close();database=null;render();status('研究目录已在另一窗口升级，请刷新本页后继续。');
   };
   directory=await new Promise((ok,fail)=>{const r=database.transaction('directory').objectStore('directory').get('sidebar');r.onsuccess=()=>ok(r.result||{groups:[],sessions:{}});r.onerror=()=>fail(r.error);});
   const stored=await new Promise((ok,fail)=>{const r=database.transaction('projects').objectStore('projects').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
   for(const p of stored)projects.set(p.id,p);
  }
  let selectedId;try{selectedId=sessionStorage.getItem(lastSession);}catch{}
  if(!selectedId)try{selectedId=localStorage.getItem(lastSession);}catch{}
  if(selectedId?.startsWith('draft:')&&activeSidebarGroup(directory,selectedId.slice(6)))draftGroupId=selectedId.slice(6);
  current=await loadFull(projects.get(selectedId));
  rememberSession();recallComposer();render();setNavigating(false);await navigation.sync();await guarded(()=>reconnect(current))();
  if(!current&&!mobileLayout.matches&&navigation.current().area==='chat')$('question').focus();
 }catch{
  setNavigating(false);database=null;render();await navigation.sync();
  $('retryConnection').hidden=!hosted;
  status(hosted?'暂时无法读取本机工作台，请检查服务后重新连接。':'此浏览器暂不能保存会话，请检查站点存储权限。');
 }
}
$('retryConnection').onclick=initializeWorkspace;
window.addEventListener('hashchange',()=>void navigation.sync());
await initializeWorkspace();
if(new URLSearchParams(location.search).get('settings')==='model')preferences.openModels();
