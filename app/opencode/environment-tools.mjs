import {goalAuthority} from './goal-authority.mjs';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {assertDirectionAllowsWork,directionAllowsWork} from '../workflow/research-direction.mjs';
import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
import {inspectLocalHardware} from './local-hardware.mjs';
import {hardwareView} from '../workflow/memory-facts.mjs';
import {environmentProbeDevice,inspectPythonHost,normalizeEnvironmentSpec} from './python-environment.mjs';
import {createToolServer,shortText} from './tool-server.mjs';
import {keepEvidence} from './evidence-cache.mjs';
import {bindEnvironmentJob,decorateProjectJobs,findEnvironmentOrder as byId,environmentOrderFingerprint as fingerprint,hostJobEvidence} from './workbench-jobs.mjs';
import {WorkbenchError} from './workbench-errors.mjs';
import {activeTaskOrigin} from './execution-task.mjs';

const now=()=>new Date().toISOString();
const refSchema=z.string().regex(/^ENV[1-9]\d*$/);
const channelSchema=z.string().regex(/^(?:pypi|cpu|cu\d{2,4})$/);
const packagesSchema=z.array(z.string().trim().min(1).max(145)).max(32);
const deviceSchema=z.enum(['cpu','cuda','mps']);
const specSchema=z.object({packages:packagesSchema,torchChannel:channelSchema.default('pypi'),targetDevice:deviceSchema.optional()});

export function validateEnvironmentApproval(project,ref,expected){
 const order=byId(project,ref);
 if(!order||typeof expected!=='string'||expected!==order.fingerprint||fingerprint(project,normalizeEnvironmentSpec(order.spec))!==expected)
  throw new WorkbenchError('stale_project','环境工单或依赖清单已变化，请重新查看本机资源工单。');
 if(!['awaiting_approval','blocked','interrupted','ready'].includes(order.status))throw new WorkbenchError('project_busy','资源主管正在办理这张环境工单。');
 return order;
}

const planningTask='为本机实验配置项目隔离 Python 环境。委托已登记在 input.orderId，你的拟案回单将写入这个编号。依据探测回执、研究要求和预期设备拟定一份供科研负责人审定的依赖清单。返回 packages（第三方发行包名或精确版本，纯标准库传空数组，解释器版本见 facts.python.pythonVersion）与 torchChannel（默认 pypi，仅需 PyTorch 专用 wheel 时选 cpu 或经核对的 cu 通道）。明确的目标设备以 targetDevice（cpu、cuda 或 mps）单独交付，使用 PyPI 默认来源也可以要求 CUDA。在目标明确时，即使本机不足，也须按原目标拟案并标出缺口。保留委托已指定的版本、目标设备和通道。若前提不足，返回 outcome:blocked、reason 和 nextAction。';
const publicFailure=value=>activityExcerpt(value,undefined,400)||'未收到可核对的环境回执。';

export function registerEnvironmentTools(server,context,supplied,workers={}){
 const {project,home,signal,save,note,invoke,hostJobs}=context;
 const ledger=context.environmentStore;
 const refresh=()=>ledger?.refresh(project);
 const saveEnvironment=evidence=>ledger?ledger.save(project,evidence):save();
 function workerServer(role){
  return createToolServer({role,signal,timing:context.timing,note:(stage,detail)=>note(stage==='synthesize'?role:stage,{...detail,role})});
 }
 const resourceServer=workers.resourceServer||workerServer('resources');
 const experimentServer=workers.experimentServer||workerServer('experiment');
 async function inspect(){
  const [device,python]=await Promise.all([inspectLocalHardware(home,signal),inspectPythonHost({home,signal})]);
  return {device,python};
 }
 function snapshot(ref){
  const viewProject=decorateProjectJobs(project,hostJobs,{evidence:false});
  if(!ref)return (viewProject.environmentOrders||[]).map(({id,spec,status,purpose,receiptRef})=>({id,spec,status,purpose,receiptRef}));
  const row=byId(viewProject,ref);
  if(!row)throw Error('本项目找不到该环境工单。');
  const {lastReadyCheck,...view}=row;
  if(view.facts?.device)view.facts={...view.facts,device:hardwareView(view.facts.device)};
  return structuredClone(view);
 }
 function archivePlanningIssue(order,receipt){
  order.status=receipt.status;order.receipt=receipt;order.updatedAt=now();
  const key='X:environment/'+project.id+'/'+order.id+'/'+order.attempt;
  order.receiptRef=key;
  const evidence=project.cp.archivedEvidence||={};
  evidence[key]={ref:key,origin:{projectId:project.id,resource:order.id,status:order.status,scope:receipt.stage==='registration'?'环境作业登记':'资源岗拟案预检',at:order.updatedAt},
   data:{title:'本机环境工单 '+order.id,spec:order.spec,receipt}};
  saveEnvironment(evidence[key]);
 }
 function verifyOrder(order,repairOnFailure=false){
  assertDirectionAllowsWork(project.cp,'prepare');
  goalAuthority(project,'prepare',{requiresRun:true});
  if(!hostJobs)throw Error('工作台未连接本机作业调度器。');
  if(!order.hostJobId){
   if(order.authorization?.source!=='resource_control')throw Error('本机没有该环境规格的授权和验收记录。');
   validateEnvironmentApproval(project,order.id,order.authorization.fingerprint);
   bindEnvironmentJob(project,order,hostJobs);saveEnvironment();
  }
  const task=hostJobs.get(project.id,order.hostJobId);
  const configuring=['queued','running','stopping'].includes(task.status)&&task.kind!=='verify';
  if(!configuring)hostJobs.queueRecheck({projectId:project.id,id:task.id,expectedAttempt:task.attempt,repairOnFailure});
  return snapshot(order.id);
 }
 const readSchema={ref:refSchema.optional(),verify:z.boolean().optional()};
 async function read({ref,verify=false}={}){
  refresh();
  if(!verify)return snapshot(ref);
  context.checkEnvironmentScope?.();
  if(!ref)throw Error('复核本机环境需要具体的 ENV 工单编号。');
  const order=byId(project,ref);if(!order)throw Error('本项目找不到该环境工单。');
  return verifyOrder(order);
 }
 const readDescription='查询本机环境工单。不传 ref 返回目录。传 ENV 编号读取当前回执，加 verify:true 将已授权环境的导入与设备自检排入后台，立即返回工单状态；后续按编号读取实测回执。';
 function registerRead(register,roleReads){
  register('read_environment',readDescription,readSchema,async args=>{
   const order=await read(args);
   if(order.receiptRef){
    const evidence=order.hostJobId&&hostJobs?hostJobEvidence(project.id,hostJobs.readReceipt(project.id,order.hostJobId,order.hostAttempt),order):project.cp.archivedEvidence?.[order.receiptRef];
    if(evidence){
     keepEvidence(project,save,{[order.receiptRef]:evidence});
     roleReads.add(order.receiptRef);
    }
   }
   return order;
  });
 }
 if(server)registerRead(server.directorTool,supplied);
 registerRead(experimentServer.sharedTool,experimentServer.supplied);
 registerRead(resourceServer.sharedTool,resourceServer.supplied);
 resourceServer.sharedTool('inspect_python_host','只读探测本机 Python、venv、pip 和设备。已可用的解释器返回 environmentRef:system，可直接交实验岗运行标准库程序。',{},inspect);
 function registerExecution(order){
  try{bindEnvironmentJob(project,order,hostJobs);}
  catch(error){
   order.attempt=(order.attempt||0)+1;
   archivePlanningIssue(order,{status:'blocked',stage:'registration',reason:publicFailure(error.message),
    nextAction:'环境规格已保存。恢复本机作业调度后，用 request_environment 只传 ref: '+order.id+' 重新登记。'});
   return;
  }
  order.status='awaiting_approval';order.updatedAt=now();delete order.receipt;delete order.receiptRef;saveEnvironment();
 }
 function reuse(order){
  const live=snapshot(order.id);
  if(!order.hostJobId&&order.spec&&hostJobs&&(order.status==='awaiting_approval'||order.receipt?.stage==='registration')){
   registerExecution(order);return snapshot(order.id);
  }
  if(!directionAllowsWork(project.cp.researchDirection,'prepare'))return live;
  const task=live.hostJobId&&hostJobs?.get(project.id,live.hostJobId);
  const priorGrant=['blocked','awaiting_approval'].includes(live.status)&&!task?.authorization&&order.authorization?.source==='resource_control';
  const verifying=live.status==='running'&&task?.kind==='verify';
  if(live.status==='ready'||verifying||priorGrant)return verifyOrder(order,true);
  if(live.status==='blocked'&&task?.status==='failed'&&task.authorization){
   goalAuthority(project,'prepare',{requiresRun:true});
   hostJobs.retry({projectId:project.id,id:task.id,fingerprint:task.fingerprint,expectedAttempt:task.attempt});
  }
  return snapshot(order.id);
 }
 const requestSchema={
  purpose:shortText.optional().describe('新申请填写实验目的。按已有编号接续时省略。'),
  ref:refSchema.optional().describe('只按原单重试时单独传 ENV 编号，如 ENV1。'),
  packages:packagesSchema.optional().describe('Python 发行包数组，如 ["numpy"]；独立标准库环境传 []。'),
  torchChannel:channelSchema.optional().describe('PyTorch wheel 来源：pypi、cpu 或 cu 加版本数字。'),
  targetDevice:deviceSchema.optional().describe('目标设备，软件源单独填写。')
 };
 const pending=ledger?.pending||new Set();
 const pendingKey=id=>project.id+'/'+id;
 function beginPlanning(args,from){
  signal.throwIfAborted();
  if(project.cp.researchDirection?.mode==='paused')assertDirectionAllowsWork(project.cp,'prepare');
  const orders=project.environmentOrders||=[];
  const resumed=args.ref?byId(project,args.ref):null;
  if(args.ref){
   if(Object.keys(args).some(key=>key!=='ref'))throw Error('按原单重试时只需传 ref；另一份环境要求请传 purpose 及其配置。');
   if(!resumed)throw Error('本项目没有 '+args.ref+'，可用 read_environment 列出当前编号。');
   if(resumed.spec)return {existing:resumed};
   if(!resumed.requested)throw Error('这张旧单没有保存原请求参数。请按原 purpose 和已知约束重新提出申请。');
  }else if(!args.purpose)throw Error('新请求需要 purpose，如 {"purpose":"为对照实验准备 Python 环境"}；重试已有单可传 {"ref":"ENV1"}。');
  const {packages,torchChannel,targetDevice}=resumed?.requested||args;
  const purpose=resumed?.purpose||activityExcerpt(args.purpose,undefined,350);
  const fields=[purpose,packages?.slice().sort(),torchChannel,targetDevice];
  const keyFor=scope=>createHash('sha256').update(JSON.stringify([...scope,...fields])).digest('hex');
  // Recognize existing local orders as well as the same request handed across roles.
  const intent=resumed?.intent||keyFor([project.id,from]);
  const requestKey=keyFor([project.id]);
  let row=resumed||orders.find(o=>o.intent===intent||o.requestKey===requestKey||o.requestRefs?.some(r=>r.intent===intent||r.requestKey===requestKey));
  if(row?.spec)return {existing:row};
  if(!row&&packages&&torchChannel){
   const requested=normalizeEnvironmentSpec({packages,torchChannel,targetDevice});
   const existing=orders.find(o=>o.fingerprint===fingerprint(project,requested));
   if(existing)return {existing};
  }
  if(row&&pending.has(pendingKey(row.id)))return {active:row};
  const timestamp=now();
  if(!row){
   // Merged requests retain their published numbers. Never issue one of those numbers again.
   const ids=orders.flatMap(o=>[o.id,...(o.requestRefs||[]).map(r=>r.id)]);
   const next=1+ids.reduce((max,id)=>Math.max(max,Number(/^ENV(\d+)$/.exec(id)?.[1]||0)),0);
   const task=activeTaskOrigin(project);
   row={id:'ENV'+next,intent,from,owner:'resources',recipient:'experiment',purpose,createdAt:timestamp,...(task?{taskOrigins:[task]}:{})};
   orders.push(row);
  }
  Object.assign(row,{requestKey,requested:{packages,torchChannel,targetDevice},spec:null,fingerprint:null,status:'planning',updatedAt:timestamp});
  delete row.receipt;delete row.receiptRef;delete row.progress;
  saveEnvironment();return {row};
 }
 async function requestEnvironment(args,from,preparedSpec){
  refresh();context.checkEnvironmentScope?.();
  let {row,existing,active}=beginPlanning(args,from);
  const task=activeTaskOrigin(project),order=row||existing||active;
  let updated=false;
  if(task&&!order.taskOrigins?.some(o=>o.operation===task.operation)){
   (order.taskOrigins||=[]).push(task);updated=true;
  }
  if(context.mandateRef&&!order.mandateRefs?.includes(context.mandateRef)){
   (order.mandateRefs||=[]).push(context.mandateRef);updated=true;
  }
  if(updated)saveEnvironment();
  if(existing)return reuse(existing);
  if(active)return snapshot(active.id);
  const key=pendingKey(row.id);pending.add(key);
  try{
   let facts,reply,spec;
   try{
    facts=await inspect();
    signal.throwIfAborted();
    reply=preparedSpec?{data:preparedSpec,policy:{sessionID:project.hostSessions?.resources}}:await plan(row,from,facts);
    spec=['blocked','decision'].includes(reply?.data?.outcome)?null:normalizeEnvironmentSpec(specSchema.parse(reply?.data));
    signal.throwIfAborted();
    context.checkEnvironmentScope?.();
    if(project.cp.researchDirection?.mode==='paused')assertDirectionAllowsWork(project.cp,'prepare');
   }catch(error){
    refresh();row=byId(project,row.id);
    const interrupted=signal.aborted||project.cp.researchDirection?.mode==='paused';
    if(facts)row.facts=facts;
    row.attempt=(row.attempt||0)+1;
    archivePlanningIssue(row,{status:interrupted?'interrupted':'blocked',stage:'planning',reason:publicFailure(error.message),
     nextAction:'用 read_environment 查看 '+row.id+'。调用 request_environment 只传 ref: '+row.id+' 可接续原单。'});
    signal.throwIfAborted();
    return snapshot(row.id);
   }
   refresh();row=byId(project,row.id);
   return registerPlan(row,facts,reply,spec);
  }finally{pending.delete(key);}
 }
 async function plan(row,from,facts){
  const {packages,torchChannel,targetDevice}=row.requested;
  const packet={orderId:row.id,purpose:row.purpose,from:row.from,requested:row.requested,facts};
  return invoke({role:'resources',from,task:planningTask,input:packet,receipt:{label:'拟定本机环境',expect:{packages:['发行包名或精确版本'],torchChannel:'pypi / cpu / cu数字',targetDevice:'明确要求时交 cpu / cuda / mps'},check(data){
   const spec=normalizeEnvironmentSpec(specSchema.parse(data));
   if(torchChannel&&torchChannel!==spec.torchChannel)throw Error('本单已有明确软件源，请保留原通道。');
   const effectiveDevice=environmentProbeDevice(spec);
   if(targetDevice&&targetDevice!==effectiveDevice)throw Error('本任务明确要求 '+targetDevice+'，清单需保留这个目标设备。');
   if(packages){
    const requested=normalizeEnvironmentSpec({packages}).packages;
    if(requested.some(item=>!spec.packages.some(entry=>entry===item||entry.startsWith(item+'=='))))throw Error('请保留原委托的依赖与明确版本。');
   }
  }}});
 }
 function registerPlan(row,facts,reply,spec){
  const stuck=!spec;
  const hash=spec?fingerprint(project,spec):null;
  const orders=project.environmentOrders;
  const prior=hash&&orders.find(o=>o!==row&&o.fingerprint===hash);
  if(prior){
   (prior.requestRefs||=[]).push({id:row.id,intent:row.intent,requestKey:row.requestKey,purpose:row.purpose,from:row.from,createdAt:row.createdAt,taskOrigins:row.taskOrigins});
   if(row.mandateRefs?.length)prior.mandateRefs=[...new Set([...(prior.mandateRefs||[]),...row.mandateRefs])];
   orders.splice(orders.indexOf(row),1);saveEnvironment();
   return reuse(prior);
  }
  Object.assign(row,{fingerprint:hash,spec,facts,status:stuck?'blocked':'awaiting_approval',updatedAt:now(),sessionId:reply.policy?.sessionID||null});
  if(stuck){
   row.attempt=(row.attempt||0)+1;
   archivePlanningIssue(row,{status:'blocked',stage:'planning',reason:publicFailure(reply.data.reason),nextAction:publicFailure(reply.data.nextAction)});
  }else{
   saveEnvironment();
   if(hostJobs)registerExecution(row);
  }
  return snapshot(row.id);
 }
 const description='把 Python 环境、安装依赖或 GPU 自检委派给独立资源主管。可转交已知包、明确指定的 PyTorch 通道及目标设备。研究者要求 GPU/CUDA 或 MPS 时务必传 targetDevice；有效请求先登记 ENV 编号，资源主管再按本机配置拟单。筹备中或受阻可用 read_environment 看原单；接续原单只传 ref。仅用标准库时可直接使用探测可用的 system；需要独立环境时传 packages:[]。无需实验数据或已有方案。首次拟成 ENV 后，科研负责人可用 run_host_job 审定配置单或实验及其前置环境。同规格已授权环境会复核，若需修复，资源主管将在本轮答复后继续。';
 server?.directorTool('request_environment',description,requestSchema,async args=>{
  const result=await requestEnvironment(args,'director');
  if(result.receiptRef)supplied.add(result.receiptRef);
  return result;
 });
 experimentServer.sharedTool('request_environment',description,requestSchema,args=>requestEnvironment(args,'experiment'));
 resourceServer.sharedTool('submit_environment','资源主管在自己的会话中直接登记项目环境。packages 只列第三方发行包。纯标准库可向实验岗交付探测可用的 system，需项目隔离时传 [] 建立无额外包的环境。宿主保留清单和实测配置，在获准范围内执行。',{
  ...specSchema.shape,purpose:shortText,torchChannel:channelSchema.optional()
 },async args=>{
  const spec=normalizeEnvironmentSpec(args);
  return requestEnvironment(args,'resources',spec);
 });


 return {resourceServer,experimentServer};
}
