import {goalAuthority} from './goal-authority.mjs';
import {registerMaterialReading} from './material-reading.mjs';
// Host jobs own the live state. Project documents retain the scientific order and portable evidence.
import {modelReceipt} from './scientific-receipt.mjs';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {shortText} from './tool-server.mjs';
import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
import {assertDirectionAllowsWork} from '../workflow/research-direction.mjs';
import {keepEvidence} from './evidence-cache.mjs';
import {jobArtifactEvidence} from './job-artifact-evidence.mjs';
import {activeTaskOrigin} from './execution-task.mjs';
import {artifactMeasurement} from './artifact-measurements.mjs';
import {scientificOutputs} from './scientific-python-job.mjs';
import {preflightSchema} from './preflight-checks.mjs';
import {acceleratorClaims,environmentProbeDevice,normalizeEnvironmentSpec,provisionPythonEnvironment,pythonEnvironmentId,verifyPythonEnvironment} from './python-environment.mjs';

export function findEnvironmentOrder(project,ref){
 return project?.environmentOrders?.find(order=>order.id===ref||order.requestRefs?.some(request=>request.id===ref));
}

export function environmentOrderFingerprint(project,spec){
 const fields=[project.id,'local-project-python-v1',spec.torchChannel,[...spec.packages].sort()];
 if(spec.targetDevice)fields.push(spec.targetDevice);
 return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export function createEnvironmentJobAdapter({getProject}={}){
 return {
  id:'python.environment',directionScope:'prepare',title:'配置项目 Python 环境',manifestDescription:'由资源岗办理的环境单。传环境编号和规范后的 Python 依赖、软件源、目标设备。',owner:'resources',requesters:['resources'],
  resourceClaims:({projectId,manifest})=>[{key:projectId+'/python-environment/'+pythonEnvironmentId(projectId,manifest.spec),mode:'exclusive'},...acceleratorClaims(environmentProbeDevice(manifest.spec))],
  normalize({environmentRef,spec}){
   if(!/^ENV[1-9]\d*$/.test(environmentRef))throw Error('缺少资源主管的 ENV 工单。');
   return {environmentRef,spec:normalizeEnvironmentSpec(spec)};
  },
  priorGrant({projectId,manifest}){
   // Only the host project store can attest to pre-queue grants; restored evidence carries no authority.
   const project=getProject?.(projectId),order=project?.environmentOrders?.find(o=>o.id===manifest.environmentRef);
   if(project?.id!==projectId||!order?.spec||order.authorization?.source!=='resource_control')return null;
   const original=environmentOrderFingerprint(project,normalizeEnvironmentSpec(order.spec)),at=order.authorization.at;
   if(original!==order.fingerprint||original!==order.authorization.fingerprint||original!==environmentOrderFingerprint(project,manifest.spec)||!Number.isFinite(Date.parse(at)))return null;
   const receipt=order.receipt?.status==='ready'?order.receipt:(order.lastReadyCheck?{...order.lastReadyCheck,status:'ready'}:null);
   return {at,receipt};
  },
  execute:({home,projectId,manifest,signal,onProgress})=>provisionPythonEnvironment({home,projectId,spec:manifest.spec,signal,onProgress}),
  recheck:({home,projectId,manifest,receipt,signal,onProgress})=>verifyPythonEnvironment({home,projectId,spec:manifest.spec,expectedReceipt:receipt?.status==='ready'?receipt:undefined,signal,onProgress}),
 };
}
export function bindEnvironmentJob(project,order,hostJobs){
 const job=hostJobs.request({projectId:project.id,origin:activeTaskOrigin(project),role:'resources',capability:'python.environment',manifest:{environmentRef:order.id,spec:order.spec}});
 order.hostJobId=job.id;
 return job;
}
const environmentState={awaiting_approval:'awaiting_approval',queued:'running',running:'running',stopping:'running',
 succeeded:'ready',failed:'blocked',interrupted:'interrupted',stopped:'interrupted'};
function environmentView(order,job){
 return {...order,hostJobId:job.id,hostFingerprint:job.fingerprint,hostAttempt:job.attempt,hostStatus:job.status,status:environmentState[job.status],
  progress:job.progress||null,authorization:job.authorization?{source:job.authorization.source==='director'?'director':'resource_control',fingerprint:order.fingerprint,at:job.authorization.at,...(job.authorization.decision?{decision:job.authorization.decision}:{})}:undefined,
  updatedAt:job.updatedAt,receipt:job.receipt,receiptRef:job.receiptRef};
}
export function hostJobEvidence(projectId,job,order){
 return {ref:job.receiptRef,origin:{projectId,jobId:job.id,capability:job.capability,resource:order?.id||job.id,
   attempt:job.attempt,status:job.status,scope:order?'本机项目环境自检':'本机作业实测回执'},
  data:{title:order?'本机环境工单 '+order.id:(job.title||job.id),...(order?{spec:order.spec}:{}),...(job.delivery?{execution:job.execution,delivery:job.delivery}:{}),...(job.decisions?.length?{decisions:job.decisions}:{}),receipt:job.receipt}};
}
export function decorateProjectJobs(project,hostJobs,{history=false,evidence=true}={}){
 if(!project||!hostJobs)return project;
 const jobs=hostJobs.list(project.id);
 if(!jobs.length)return project;
 const orders=new Map((project.environmentOrders||[]).map(o=>[o.hostJobId,o]));
 const views=new Map();
 const archivedEvidence=evidence?{...project.cp.archivedEvidence}:null;
 for(const item of jobs){
  const order=orders.get(item.id);
  if(!order&&!evidence)continue;
  const job=item.receiptRef?{...item,...hostJobs.readReceipt(project.id,item.id,item.attempt)}:item;
  if(order)views.set(order.id,environmentView(order,{...job,status:item.status}));
  if(evidence&&job.receiptRef)archivedEvidence[job.receiptRef]=hostJobEvidence(project.id,job,order);
  if(evidence&&history)for(let attempt=1;attempt<job.attempt;attempt++){
   const earlier=hostJobs.readReceipt(project.id,job.id,attempt);
   archivedEvidence[earlier.receiptRef]=hostJobEvidence(project.id,{...earlier,title:job.title},order);
  }
 }
 return {...project,hostJobs:jobs,environmentOrders:(project.environmentOrders||[]).map(o=>views.get(o.id)||o),cp:evidence?{...project.cp,archivedEvidence}:project.cp};
}
export function approveEnvironmentJob(project,order,hostJobs,operation){
 const job=order.hostJobId?hostJobs.get(project.id,order.hostJobId):bindEnvironmentJob(project,order,hostJobs);
 const ticket={projectId:project.id,id:job.id,fingerprint:job.fingerprint,expectedAttempt:job.attempt};
 // This legacy request carries no stopped attempt. Only an explicit resume may reopen it.
 const started=hostJobs.provisionEnvironment(ticket,operation);
 return environmentView(order,started);
}

// Resource tickets and scheduler IDs address the same immutable job in this project.
function resolveProjectJob(project,hostJobs,ref){
  if(!/^ENV[1-9]\d*$/.test(ref))return hostJobs.get(project.id,ref);
  const order=findEnvironmentOrder(project,ref);
  if(!order?.hostJobId||!order.spec)throw Error('本项目尚未为 '+ref+' 登记可执行的环境作业，请核对环境回执。');
  const job=hostJobs.get(project.id,order.hostJobId);
  if(job.capability!=='python.environment'||job.manifest.environmentRef!==order.id||
     environmentOrderFingerprint(project,job.manifest.spec)!==environmentOrderFingerprint(project,order.spec))
   throw Error('环境工单与本项目冻结作业不一致，请资源主管核查。');
  return job;
 }
function summary(job){
  const {id,capability,owner,title,status,attempt,progress,receiptRef,dependencies,dependencyReceiptRefs}=job;
  return {id,capability,owner,title,status,attempt,progress,receiptRef,dependencies,dependencyReceiptRefs,
   ...(job.reusedCheck?{reusedCheck:true}:{}),...(job.manifest?.preflight?{preflight:job.manifest.preflight}:{}),
   ...(status==='succeeded'&&job.receipt?.result?.preflight&&job.manifest?.preflight?{confirmed:job.manifest.preflight.checks.filter(k=>job.receipt.result.preflight.snapshot===job.manifest.preflight.snapshot&&job.receipt.result.preflight.checks?.[k]===true)}:{})};
 }

const pythonFields={title:shortText,input:z.unknown().optional(),environmentRef:shortText,
  timeoutSeconds:z.number().int().min(1).max(21600),outputs:scientificOutputs.optional()};
const schema={...pythonFields,code:z.string().min(1).optional(),codeOrder:shortText.optional()};

export function registerPythonSubmission(experimentServer,{hostJobs,project,draftRef,onSubmitted,getEnvironmentProject}){
 async function submitPython(args,role='experiment',capability=role==='resources'?'python.diagnostic':'python.experiment'){
  if(draftRef&&!args.validateOnly){
   const frozen=hostJobs.jobForDraft(project.id,draftRef);
   if(frozen)return {...summary(frozen),alreadyFrozen:true};
  }
  if(!hostJobs.capabilities().some(item=>item.id===capability))throw Error('当前宿主尚未登记 '+capability+' 执行能力。');
  if(role==='resources'&&args.codeOrder)throw Error('请由资源主管提供这次诊断的完整 Python 源码。');
  let code=args.code;
  if(args.codeOrder){
   if(code!==undefined)throw Error('提交源码或引用准备单，请只选择一种。');
   const order=project.cp.database?.orders?.find(o=>o.id===args.codeOrder&&o.to==='experiment'&&o.report?.codeLanguage==='python');
   if(!order?.report?.code)throw Error('原准备工单没有已交付的 Python 源码。');
   code=order.report.code;
  }
  if(!code)throw Error('需要实验岗实现或已交付代码工单。');
  const manifest={title:args.title,code,input:args.input===undefined?{}:args.input,environmentRef:args.environmentRef,timeoutSeconds:args.timeoutSeconds,outputs:args.outputs||[],...(args.preflight?{preflight:args.preflight}:{})};
  const ticket={projectId:project.id,origin:activeTaskOrigin(project),role,capability,manifest,...(draftRef&&!args.validateOnly?{draftRef}:{})};
  if(args.environmentRef!=='system'){
   const environmentProject=getEnvironmentProject?.()||project;
   const env=findEnvironmentOrder(decorateProjectJobs(environmentProject,hostJobs,{evidence:false}),args.environmentRef);
   if(!env?.spec)throw Error(env?'环境单 '+env.id+' 尚无可执行规格，请用 read_environment 查看拟案进度。':'请先向资源主管申请本项目的环境工单。');
   manifest.environmentRef=env.id;
   const ready=env.status==='ready'&&env.authorization&&env.receiptRef;
   if(env.hostJobId){
    const source=resolveProjectJob(environmentProject,hostJobs,env.id);
    const environmentId=pythonEnvironmentId(project.id,env.spec);
    const binding={environmentId,environmentJobId:source.id,environmentJobFingerprint:source.fingerprint,
     accelerator:environmentProbeDevice(env.spec)};
    if(ready){
     // Preserve an earlier order when its dependency completed between identical submissions.
     const prior=hostJobs.findRequest({...ticket,manifest:{...manifest,...binding}});
     if(prior)ticket.manifest=prior.manifest;
    }else Object.assign(manifest,binding);
   }else if(!ready){
    throw Error('资源主管尚未登记可等待的本机配置单，请核对原环境工单。');
   }
   if(ready){
    manifest.environmentReceiptRef=env.receiptRef;
    manifest.environmentId=env.receipt.environmentId;
    manifest.accelerator=env.receipt.torch?.smokeDevice||'cpu';
   }
  }
  if(args.validateOnly){
   // Read-only lookup goes through the execution adapter's normalization, resource and dependency checks.
   hostJobs.findRequest(ticket);
   return {status:'validated',frozen:false,executed:false};
  }
  const job=hostJobs.request(ticket);
  if(capability==='python.experiment')onSubmitted?.(job);
  return summary(job);
 }
 experimentServer.sharedTool('submit_python_job','试填接口时传 validateOnly:true，只校验规格与环境引用。正式提交完整实验时省略此字段，首次成功即冻结代码并交负责人审阅。提供 code 或已交付 Python 准备工单 codeOrder。程序读取 input.json，把观测写到 result.json。如需报告全部生成文件，在结果中给出 generatedFiles 文件名数组或 generatedFileCount。outputs 是需要正式保存的附加文件，须含研究问题所需的对照证据。选择 system（标准库）或项目 ENV 单，获准作业会等待绑定的配置就绪。',{
  ...schema,validateOnly:z.boolean().optional().describe('true 仅校验草稿，不登记作业、不运行程序；省略或 false 正式提交。')
 },submitPython);
 return submitPython;
}


export function registerJobAccess(register,role,roleReads,mediaReads,{project,hostJobs,save,signal,imageInput,readImage,formats,readers},submitPython){
  const projectJob=ref=>resolveProjectJob(project,hostJobs,ref);
  registerMaterialReading(register,{project,hostJobs,save,signal,imageInput,readImage,formats,readers},roleReads,mediaReads);
  register('list_host_jobs','查询本项目后台作业。传 preflight:{} 可列最近 24 张共享检查单，也可按数据快照、环境或检查项筛选。confirmed 只列程序回报已通过的检查。', {preflight:preflightSchema.omit({repeatOf:true}).partial().extend({environmentRef:shortText.optional()}).optional()},async({preflight})=>{
   if(preflight)return {matches:hostJobs.findPreflights(project.id,preflight)};
   return {role,capabilities:hostJobs.capabilities(),jobs:hostJobs.list(project.id).map(summary)};
  });
  register('request_host_job','按当前岗位申请已登记的本机能力，传 list_host_jobs 公示的 capability 和规格。宿主冻结规格供科研负责人审定。',{
   capability:shortText,manifest:z.record(z.string(),z.unknown())
  },async({capability,manifest})=>{
   if(capability==='python.environment')throw Error('环境规格需要资源主管检查本机后登记。请通过 request_environment 委派拟单。');
   if(capability==='python.experiment'||capability==='python.diagnostic'){
    const owner=capability==='python.experiment'?'experiment':'resources';
    if(role!==owner&&!(role==='experiment'&&capability==='python.diagnostic'&&manifest.preflight))throw Error('该 Python 作业应由对应的实验主管或资源主管提交。');
    const fields=capability==='python.diagnostic'?{...schema,preflight:preflightSchema.optional()}:schema;
    return submitPython(z.strictObject(fields).parse(manifest),role,capability);
   }
   return summary(hostJobs.request({projectId:project.id,origin:activeTaskOrigin(project),role,capability,manifest}));
  });
  // Persist the evidence immediately, but only this role's completed response
  // can justify a later review or computation in the current turn.
  function deliver(evidence,delivery){
   keepEvidence(project,save,{[evidence.ref]:evidence});
   delivery?.afterReply(sent=>{if(sent)roleReads?.add(evidence.ref);});
  }
  register('read_host_job','按本项目作业号或 ENV 编号读进度及历史回执。科研回执的 execution 给出实测环境和运行时，delivery 区分约定附加文件数、已发布数和程序自报生成数。大结果默认返回观测、失败原因和数据表目录。按行取证用 read_job_artifact，有必要时传 fullResult:true 展开原始回执。审定前传 includeManifest:true 查看冻结清单。',{id:shortText,attempt:z.number().int().positive().optional(),includeManifest:z.boolean().optional(),fullResult:z.boolean().optional()},async({id,attempt,includeManifest,fullResult},delivery)=>{
   const current=projectJob(id);
   const pending=(attempt===undefined||attempt===current.attempt)&&!current.receiptRef&&
    ['queued','running','waiting_dependency','stopping'].includes(current.status);
   const job=attempt===undefined||pending?current:hostJobs.readReceipt(project.id,current.id,attempt);
   let facts={};
   if(job.receiptRef){
    const order=(project.environmentOrders||[]).find(o=>o.hostJobId===current.id);
    // A later stop can withdraw a failed job without changing its original measurement.
    const observed=attempt===undefined?hostJobs.readReceipt(project.id,current.id,job.attempt):job;
    if(observed.delivery)facts={execution:observed.execution,delivery:observed.delivery};
    const saved=hostJobEvidence(project.id,{...observed,title:current.title},order);
    deliver(saved,delivery);
   }
   return {...summary(job),...facts,...(pending?{pending:true,note:'本次尝试仍在办理，结束后生成实测回执。'}:{}),authorization:current.authorization,decisions:job.decisions||[],...(includeManifest?{manifest:current.manifest,fingerprint:current.fingerprint,draftRefs:current.draftRefs}:{}),receipt:fullResult?job.receipt:modelReceipt(job.receipt)};
  },undefined,{observeDelivery:true});
  register('read_job_artifact','读取本项目已完成尝试交付的 UTF-8 文本或 CSV 原始片段。id、attempt、name 取自实测回执。startLine 是从 1 起的物理行，包含表头。可用 limit 限定本次行数，跨页或超长行按 next 续读。用 evidence.ref 引用所读原文。',{
   id:shortText,attempt:z.number().int().positive(),name:z.string().min(1).max(100),
   startLine:z.number().int().positive().optional(),offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(50).optional()
  },async (args,delivery)=>{
   const page=await jobArtifactEvidence(hostJobs,project.id,{...args,id:projectJob(args.id).id});
   deliver(page.evidence,delivery);
   return page;
  },undefined,{observeDelivery:true});
  const rowSource=z.object({ref:shortText,row:z.string().min(1).max(512)});
  register('measure_artifact_pair','从两个已回读的 JSON 产物按 row（JSON Pointer，如 /rows/0）复算并签发证据。均须有 sampleId、settingId 和行级 objectId/id。xyxy_iou 要求 xyxy 和相同 coordinateSpace；numeric_difference 计算右减左，要求同一对象及同 metric/unit、不同 variant 的 value。公共字段可位于文件顶层。字段缺失时只报告能核对的单侧观测。引用返回的 ref。',{
    operation:z.enum(['xyxy_iou','numeric_difference']),left:rowSource,right:rowSource,precision:z.number().int().min(0).max(12).optional()
  },async (args,delivery)=>{
    if(!roleReads?.has(args.left.ref)||!roleReads.has(args.right.ref))throw Error('请先在本轮回读两侧产物原行，再复算。');
    const evidence=await artifactMeasurement(hostJobs,project,args);
    deliver(evidence,delivery);
    return evidence;
  },undefined,{observeDelivery:true});
 }

export function registerJobTools(server,{experimentServer,resourceServer},{hostJobs,project,save,reportOnly,question,signal,imageInput,readImage,formats,readers,submitScientificDraft,reviewScientificMandate,refreshBackground,delegationLedger,continueAfterPreparation},supplied){
 if(!hostJobs||reportOnly)return;
 const projectJob=ref=>resolveProjectJob(project,hostJobs,ref);
 const submitPython=registerPythonSubmission(experimentServer,{project,hostJobs});
 const access={project,hostJobs,save,signal,imageInput,readImage,formats,readers};
 registerJobAccess(server.directorTool,'director',supplied,server.materialReads,access,submitPython);
 registerJobAccess(experimentServer.sharedTool,'experiment',experimentServer.supplied,experimentServer.materialReads,access,submitPython);
 registerJobAccess(resourceServer.sharedTool,'resources',resourceServer.supplied,resourceServer.materialReads,access,submitPython);
 const directionTurn=z.string().regex(/^(current|Q[1-9]\d*)$/);
 const reasonSchema=z.string().trim().min(1).max(700);
 function decisionFor(turn,reason){
  if(!question?.trim())throw Error('本机作业决定需要科研负责人在研究者对话中作出。');
  const history=project.cp.discussionLog||[],pending=project.lastRun?.pendingTurn;
  const reserved=pending?.question===question ? pending.id : undefined;
  const currentTurn=reserved||'Q'+(history.length+1);
  const current=turn==='current'||(reserved!==undefined&&turn===reserved);
  const source=current?null:history.find(t=>t.id===turn&&(!t.actor||t.actor==='researcher'));
  const message=current?question:source?.question;
  if(!message?.trim())throw Error('请引用本项目的一次真实研究者发言。');
  const sourceTurn=current?currentTurn:source.id,started=current?project.lastRun?.startedAt:source.startedAt;
  return {actor:'director',sourceTurn,sourceHash:createHash('sha256').update(message).digest('hex'),
   decidedInTurn:currentTurn,currentQuestionHash:createHash('sha256').update(question).digest('hex'),
   ...(started?{sourceStartedAt:started}:{}),...(project.lastRun?.op?{operation:project.lastRun.op}:{}),
   reason:activityExcerpt(reason,undefined,600),at:new Date().toISOString()};
 }
 function publishApproval(ref){
  const approved=hostJobs.draftApproval(project.id,ref);
  const entry=delegationLedger.applyApproval(project.id,ref,approved);
  if(entry?.data.stage!=='approved')throw Error('已放行，原委托的审定记录待核对。');
  (project.cp.archivedEvidence??={})[entry.ref]=entry;
 }
 server.directorTool('run_host_job','依据研究方向审定本项目作业，id 可用宿主作业号或环境 ENV 编号。directionTurn 省略时采用本轮研究者发言。可先 read_host_job(includeManifest:true) 核对。dependencies 列出同时批准的前置作业号或 ENV 编号。核对失败原因后可 retry:true；接到停单之后新的恢复意图可 resume:true。两种接续都传原 expectedAttempt。',{
  id:shortText,directionTurn:directionTurn.optional(),reason:reasonSchema,dependencies:z.array(shortText).max(32).optional(),
  draftRef:z.string().regex(/^X:delegation\/[a-f0-9]{64}$/).optional().describe('中断后重新审定冻结稿时填该稿的委托引用。多个委托共用作业时须指定，已放行的稿件不能改领其他尝试。'),
  nextObjective:z.string().trim().min(1).max(600).optional().describe('当此诊断或环境只是原问题的前置步骤，写入研究者已委托的最终交付，工作台将安排负责人接续。单独问设备情况可省略。'),
  retry:z.boolean().optional(),resume:z.boolean().optional(),expectedAttempt:z.number().int().nonnegative().optional()
 },async({id,directionTurn:turn='current',reason,dependencies=[],retry,resume,expectedAttempt,nextObjective,draftRef})=>{
  const current=projectJob(id);
  if(draftRef&&!current.draftRefs?.includes(draftRef))throw Error('该稿件未绑定这份冻结清单。');
  assertDirectionAllowsWork(project.cp,current.directionScope);
  const authority=goalAuthority(project,current.directionScope,{requiresRun:true});
  if(authority&&turn!=='current'&&turn!==authority.sourceTurn)
   throw Error('目标推进只能引用当前研究方向的授权发言。');
  if(resume&&project.lastRun?.goalSource)throw Error('研究者停止的作业需要新的研究者决定才能恢复。');
  if((retry||resume)&&(retry&&resume||expectedAttempt===undefined||dependencies.length))
   throw Error('请指明单一接续意图、原尝试编号，分别处理依赖。');
  if(current.status==='awaiting_approval'&&!retry&&!resume){
   refreshBackground?.();
   const reviewing=Object.values(project.cp.archivedEvidence||{}).find(entry=>
    entry.origin?.workType==='scientific_draft'&&(!entry.origin.projectId||entry.origin.projectId===project.id)&&
    (!draftRef||entry.ref===draftRef)&&entry.data?.jobId===current.id&&entry.data.stage==='reviewing'&&entry.data.status==='running');
   if(reviewing)return {...summary(current),reviewOwner:'director',mandateRef:reviewing.origin.mandateRef||reviewing.ref,
    note:'这份冻结清单正在负责人独立审阅会话中。原审阅会话将放行或退回；可继续讨论或等其回报。'};
  }
  const decision={...decisionFor(authority?'current':turn,reason),...authority};
  // Re-review only when granting a new attempt. A read or replay of an
  // already started job must not attach it to another pending draft.
  const replay=current.decisions?.find(d=>d.attempt===current.attempt&&d.operation===decision.operation&&
   d.draftOperation&&current.draftRefs?.includes(d.draftRef)&&(!draftRef||draftRef===d.draftRef)&&d.action===(retry?'retry':resume?'resume':'run'));
  if(replay&&(!(retry||resume)||expectedAttempt===current.attempt-1)){
   publishApproval(replay.draftRef);
   return {...summary(current),authorization:current.authorization,decisions:current.decisions};
  }
  if(draftRef||current.draftRefs?.length&&current.attempt===0){
   if(!draftRef&&current.draftRefs.length!==1)throw Error('同一清单属于多份委托，请核对 read_host_job(includeManifest:true) 返回的 draftRefs 后指定 draftRef。');
   const ref=draftRef||current.draftRefs[0];
   if(retry||resume?current.attempt!==expectedAttempt:current.status!=='awaiting_approval')
    throw Error('不能把此前的尝试改记给这份稿件，请核对原单及实际回执。');
   if(!delegationLedger)throw Error('无法核对本项目的原始科研委托。');
   Object.assign(decision,delegationLedger.reviewDraft(project,current,ref));
  }
  const ticket={projectId:project.id,id:current.id,fingerprint:current.fingerprint,expectedAttempt:expectedAttempt??current.attempt};
  let job;
  if(retry||resume){
   job=hostJobs.continueByDirector(ticket,decision,resume?'resume':'retry');
  }else{
   if(['failed','interrupted'].includes(current.status))throw Error('请读取失败回执及原尝试编号后决定是否重试。');
   const scopes=dependencies.map(ref=>{
    const upstream=projectJob(ref);
    const binding=current.dependencies.find(dep=>dep.id===upstream.id);
    if(!binding)throw Error('所选编号不是这张作业单已冻结的前置作业。');
    assertDirectionAllowsWork(project.cp,upstream.directionScope);
    goalAuthority(project,upstream.directionScope,{requiresRun:true});
    return {id:upstream.id,fingerprint:binding.fingerprint,expectedAttempt:binding.attempt};
   });
   job=hostJobs.approveWithDependencies({...ticket,dependencies:scopes},decision);
  }
  if(decision.draftRef)publishApproval(decision.draftRef);
  let followUp;
  if(nextObjective&&current.directionScope==='prepare'&&continueAfterPreparation){
   // The scheduler has already committed this attempt. Its authorization receipt
   // must also be delivered when registering the separate continuation fails.
   try{followUp=continueAfterPreparation(nextObjective,{id:job.id,attempt:job.attempt});}
   catch(error){
    followUp={scheduled:false,reason:error.code||'continuation_unavailable',
     note:'作业已放行，接续目标登记失败。沿本问查询该作业，核对目标后继续。'};
   }
  }
  return {...summary(job),authorization:job.authorization,decisions:job.decisions,...(followUp?{followUp}:{})};
 });
 server.directorTool('stop_host_job','依据研究者意图或项目需要，停止此作业或撤回尚未执行的工单。保留已有尝试和决定记录。',{
  id:shortText,reason:reasonSchema,directionTurn:directionTurn.optional()
 },async({id,reason,directionTurn:turn='current'})=>{
  const authority=goalAuthority(project,'prepare');
  const decision={...decisionFor(authority?'current':turn,reason),...authority},job=hostJobs.stop({projectId:project.id,id:projectJob(id).id},decision);
  return {...summary(job),decisions:job.decisions||[]};
 });
 for(const [worker,role] of [[experimentServer,'experiment'],[resourceServer,'resources']]){
  worker.sharedTool('submit_preflight','向资源岗登记可共享的准备检查。用数据清单实测 SHA-256 和稳定检查名标识范围；同一输入、环境和所需文件下，足以覆盖的待办或已证实回执可复用。环境可能变化时可引用原尝试另行复测。程序应在 result.json 的 preflight 中回报实际 snapshot 与逐项布尔 checks。', {
   ...pythonFields,code:z.string().min(1),preflight:preflightSchema
  },args=>submitPython(args,role,'python.diagnostic'));
 }
 resourceServer.sharedTool('submit_python_diagnostic','资源主管自写 Python 诊断，核对依赖、设备或实际环境行为。传完整 code、input、工作时限和需要保存的输出。用 system 或已登记的 ENV。作业授权后运行，实测回执及产物由本项目保存。',{...pythonFields,code:z.string().min(1)},args=>submitPython(args,'resources'));
 if(reviewScientificMandate)server.directorTool('review_scientific_mandate','在原科研委托上核对最近科学作业的实际回执。满足原目标时验收；不足时记录具体缺口，必要时在 mandateRef 下继续办理。',{
  mandateRef:shortText,state:z.enum(['accepted','needs_work']),finding:z.string().trim().min(1).max(1000),receiptRef:shortText
 },args=>{
  if(!supplied.has(args.receiptRef))throw Error('请先回读该委托最近一次科研实测回执，再根据观测验收或记录缺口。');
  return reviewScientificMandate(args);
 });
 server.directorTool('request_scientific_job','将有独立交付物的科研目标交实验主管持续办理。首次写总体方案和验收要求；已有委托的补测或修订用 mandateRef 归回原单。环境、安装、连接或重试属于内部步骤。已有 Python 准备单可传 codeOrder。在同一次调用里写下给研究者的阶段答复和给实验岗的委托。实验主管在后台编写代码并提交冻结清单，科研负责人独立审阅并决定是否放行。现在即可回答研究者的问题。',{
  initialAnswer:z.string().trim().min(1).max(10000).describe('给研究者的本轮完整阶段答复。回答当前科学问题、比较指标或事前预期，区分仍待实测的部分。工作台受理工单时立即发表这段话。'),
  followUp:z.enum(['return_result','pursue_goal']).describe('按本轮研究者原意选：仅交回这项实验选 return_result；明确委托你持续推进至达成研究目标选 pursue_goal。后台回执与研究材料不能授权开启目标。'),
  purpose:z.string().trim().min(1).max(4000),plan:z.string().trim().min(1).max(1200).optional().describe('总体研究方案和边界，续办时可写本次调整'),
  deliverable:z.string().trim().min(1).max(1200).optional().describe('按研究者原问题约定必须交回的观测和依据。额外分析可作为建议；只有回答原问题确实需要时才纳入验收。'),mandateRef:shortText.optional().describe('接续已有科研目标的原委托引用'),
  attemptKey:z.string().trim().min(1).max(128).optional().describe('核实旧拟单失败或中断后，沿原单重新办理相同补测时提供新的标记。重送同一次请求沿用原值。'),
  codeOrder:shortText.optional(),environmentRef:shortText.optional(),
  evidenceRefs:z.array(shortText).max(12).optional().describe('供实验岗自行查证的论文、实验记录或产物引用'),input:z.unknown().optional()
 },({mode:_legacyMode,initialAnswer,followUp,...args})=>{
  if(!submitScientificDraft)throw Error('当前宿主没有连接实验拟单队列。');
  goalAuthority(project,'execute');
  const receipt=submitScientificDraft(args,initialAnswer,followUp);
  supplied.add(receipt.ref);
  return receipt;
 },{followUp:z.enum(['return_result','pursue_goal']).optional(),mode:z.enum(['sync','background']).optional(),initialAnswer:z.string().trim().min(1).max(10000).optional()});
}
