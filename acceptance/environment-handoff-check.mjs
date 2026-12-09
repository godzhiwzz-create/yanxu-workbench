// Exercise both sides of the experiment -> resource MCP handoff with two native OpenCode sessions.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openRuntime} from '../app/opencode/runtime.mjs';
import {projectTools} from '../app/opencode/research.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {publishKnowledge} from '../app/storage/shared-knowledge.mjs';
import {experimentBoard} from '../app/workflow/experiment-board.mjs';
import {validateEnvironmentApproval} from '../app/opencode/environment-tools.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {openHostJobs} from '../app/opencode/host-jobs.mjs';
import {createEnvironmentJobAdapter,decorateProjectJobs} from '../app/opencode/workbench-jobs.mjs';
import {createScientificPythonJob} from '../app/opencode/scientific-python-job.mjs';
import {readResearchDetail} from '../app/workflow/discuss.mjs';
import {concurrentPaperSource} from './reader-fixture.mjs';

const directory=await mkdtemp(join(tmpdir(),'yanxu-environment-team-'));
const controller=new AbortController(),signal=controller.signal;
const deadline=setTimeout(()=>controller.abort(Error('环境交接验收超时。')),180000);
const program='import json, pathlib, pip\nvalues=json.loads(pathlib.Path("input.json").read_text())["values"]\npathlib.Path("result.json").write_text(json.dumps({"range":max(values)-min(values),"n":len(values)}))';
process.env.YANXU_LIBRARY_DIR=join(directory,'library');
const project={id:'native-env-team',goal:'比较基线和候选',papers:[],cp:createWorkflow({experiment:null}).snapshot()};
project.cp.database.orders.push({id:'WP1-1',to:'experiment',report:{code:program,codeLanguage:'python'}});
const hostJobs=openHostJobs({home:directory,adapters:[createEnvironmentJobAdapter({getProject:id=>id===project.id?project:null}),createScientificPythonJob({getProject:()=>view(),
 readEnvironmentReceipt:(...args)=>hostJobs.readReceipt(...args)})]});
const view=()=>decorateProjectJobs(project,hostJobs,{history:true});
const roles={};
let runtime;
const archive=createWorkflow({experiment:null}).snapshot();
archive.runId='prior-run';archive.goal='已归档的对照研究';
const paper={id:'baseline-paper',title:'Baseline calibration',url:'project/calibration',coverage:'两页转录',abstract:'合成的对照协议'};
const version={id:paper.id,revision:1};
archive.database.knowledge.push({...version,title:paper.title,source:paper.url,scopes:{
 passage_001:{heading:'PDF 第 1 页',body:'校准样本量为 17。'},passage_002:{heading:'PDF 第 2 页',body:'固定脉冲长度为 13 ms。'}}});
archive.database.orders.push({id:'K1',status:'accepted',sourceRefs:[paper],report:{materials:[version]}},
 {id:'W1',goal:'核对校准偏差'},{id:'R1',to:'resources',parentId:'W1',status:'accepted',report:{
  observation:{type:'paired-values',rows:[{id:'calibration-1',baseline:17,candidate:11,delta:-6}],metrics:{better:'lower'}}}});
archive.database.experiments.push({id:'E1',orderId:'W1',summary:'留存原始校准读数',evidence:[version]});
publishKnowledge(archive,archive.runId);
const store=openProjectStore(directory);
let planningFixture;
function invoke(args){
 if(args.role==='resources'&&args.input?.orderId&&args.input?.requested){
  const saved=store.get(project.id).environmentOrders.find(order=>order.id===args.input.orderId);
  assert.equal(saved.status,'planning');assert.equal(saved.spec,null);assert(!saved.authorization);
  if(planningFixture)return planningFixture(args);
 }
 return runtime.invoke(args);
}
const server=projectTools({project,question:project.goal,home:directory,hostJobs,signal,save:()=>store.save(project),note(){},invoke,
 findArchive:(run,id)=>run===archive.runId&&id==='E1'?archive:null});
const endpoints=new Map([['director',server],['resource',server.resourceServer],['experiment',server.experimentServer]]);
const http=createServer(async(req,res)=>{
 if(req.method!=='POST'){res.writeHead(405).end();return;}
 const target=endpoints.get(req.headers.authorization?.slice(7));
 if(!target){res.writeHead(403).end();return;}
 const parts=[];for await(const part of req)parts.push(part);
 await target.serve(req,res,JSON.parse(Buffer.concat(parts)));
});
const spec={packages:['pip'],torchChannel:'pypi'};
let scientific=false,admissionJob=null;
let delegatedRefs=[];
let verifyRef='ENV1';
let approval=false,verify=false,requestAgain=false,blockPlanning=false,userTarget=null,omitTarget=false;

// Follow the identities returned by the workers' own tools. Each role gets only a research question.
function evidenceReply(request,names){
 const role=names.includes('experiment_request_environment')?'experiment':'resource';
 roles[role]=names;
 const since=request.messages.findLastIndex(m=>m.role==='user');
 const values=request.messages.slice(since+1).filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
 const [catalog,contents,firstPage,secondPage,experiment,observation,reread,state,candidates,onlinePage]=values;
 const edition=catalog?.papers[0]?.ref;
 const prior=catalog?.experiments[0];
 const source={run:prior?.run,experiment:prior?.experiment};
 const steps=[
  ['lookup',{query:paper.title}],['read_paper',{key:edition}],
  ['read_paper',{key:edition,pages:[1]}],['read_paper',{key:edition,pages:[2]}],
  ['read_archived_experiment',source],['read_archived_experiment',{...source,ref:experiment?.rowRefs[0]}],
  ['read_evidence',{refs:[secondPage?.evidence[0]?.ref,observation?.evidence?.ref]}],
  ['project_state',{}],['search_papers',{query:'independent calibration '+role}],
  ['read_paper',{key:candidates?.[0]?.id,pages:[1]}]
 ];
 if(values.length<steps.length){
  const [name,args]=steps[values.length];
  return {tool:role+'_'+name,args};
 }
 assert.equal(contents.edition,edition);
 assert.equal(firstPage.evidence[0].body,'校准样本量为 17。');
 assert.equal(state.goal,project.goal);
 assert.match(onlinePage.evidence[0].body,/Observed calibration: 31 ms\./);
 const [paragraph,row]=reread;
 return {answer:{condition:paragraph.data.body,candidate:row.data.candidate,paragraph:paragraph.ref,observation:row.ref}};
}
let readingEvidence=false;
const fixtureErrors=[];
const endpoint=createServer(async(req,res)=>{
 const parts=[];for await(const part of req)parts.push(part);
 const request=JSON.parse(Buffer.concat(parts)),last=request.messages.at(-1),names=request.tools?.map(tool=>tool.function.name)||[];
 let tool,args,answer;
 if(readingEvidence){
  try{({tool,args,answer}=evidenceReply(request,names));}
  catch(error){fixtureErrors.push(error);answer={error:'测试模型未取得预期的工具返回'};}
 }else if(admissionJob&&names.includes('yanxu_run_host_job')){
  if(last.role!=='tool'){
   tool='yanxu_read_host_job';args={id:admissionJob.id,includeManifest:true};
  }else{
   try{
    const inspected=JSON.parse(last.content);
    if(inspected.manifest){
     assert.equal(inspected.manifest.code,program);
     assert.equal(inspected.dependencies[0].id,admissionJob.dependencies[0].id);
     tool='yanxu_run_host_job';args={id:inspected.id,reason:'核实比较方案和项目隔离依赖后，执行同一个实验作业。',dependencies:['ENV1']};
    }else answer={jobId:inspected.id,status:inspected.status};
   }catch(error){fixtureErrors.push(error);answer={};}
  }
 }else if(scientific&&names.includes('experiment_submit_python_job')){
  if(last.role!=='tool'){
   try{assert.deepEqual(JSON.parse(last.content).input.evidenceRefs,delegatedRefs);}
   catch(error){fixtureErrors.push(error);}
   tool='experiment_submit_python_job';args={codeOrder:'WP1-1',title:'检查三项观测的极差',environmentRef:'ENV1',input:{values:[7,12,5]},timeoutSeconds:15};
  }
  else{
   try{const submitted=JSON.parse(last.content);assert.equal(submitted.owner,'experiment');answer={jobId:submitted.id};}
   catch(error){fixtureErrors.push(error);answer={};}
  }
 }else if(names.includes('experiment_request_environment')){
  roles.experiment=names;
  if(last.role==='tool')answer={order:'ENV1',observed:JSON.stringify(last.content).includes(approval?'interpreterRef':'awaiting_approval'),
   ...(verify&&!requestAgain?{admitted:JSON.stringify(last.content).includes('queued')}:{})};
  else if(approval&&!requestAgain){tool='experiment_read_environment';args={ref:verifyRef,verify};}
  else{tool='experiment_request_environment';args={...spec,purpose:'独立环境自检',...(blockPlanning?{purpose:'第二台设备条件尚未确认',packages:['setuptools']}: {}),...(userTarget?{packages:['torch'],targetDevice:userTarget}:{})};}
 }else if(names.includes('resource_inspect_python_host')){
  roles.resources=names;
  if(last.role==='tool')answer=blockPlanning?{outcome:'blocked',reason:'缺少委托指定的目标设备类型',nextAction:'请明确目标设备'}:userTarget?{packages:['torch'],torchChannel:'pypi',...(!omitTarget?{targetDevice:userTarget}:{})}:spec;
  else{tool='resource_inspect_python_host';args={};}
 }else answer={};
 const delta=tool?{role:'assistant',tool_calls:[{index:0,id:'call_'+randomUUID().replaceAll('-',''),type:'function',function:{name:tool,arguments:JSON.stringify(args)}}]}:{role:'assistant',content:JSON.stringify(answer)};
 res.writeHead(200,{'Content-Type':'text/event-stream'});
 for(const [d,f] of [[delta,null],[{},tool?'tool_calls':'stop']])
  res.write('data: '+JSON.stringify({id:'e',object:'chat.completion.chunk',created:1,model:'e',choices:[{index:0,delta:d,finish_reason:f}]})+'\n\n');
 res.end('data: [DONE]\n\n');
});
try{
 for(const listener of [http,endpoint])await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
 runtime=await openRuntime({home:directory,project,model:{model:'e',token:'fixture-only',base:'http://127.0.0.1:'+endpoint.address().port+'/v1'},
  endpoint:'http://127.0.0.1:'+http.address().port,bearer:'director',resourceBearer:'resource',experimentBearer:'experiment',signal,mark(){}});
 readingEvidence=true;
 const paperSource=concurrentPaperSource();
 const workerRoles=['experiment','resources'];
 let receipts;
 try{
  receipts=await Promise.all(workerRoles.map(role=>
   runtime.invoke({role,task:'查共享论文的比较条件、回报历史读数，并检索相关论文核对校准条件',input:{title:paper.title}})));
 }finally{paperSource.restore();}
 for(const [index,{data,policy}] of receipts.entries()){
  if(fixtureErrors.length)throw fixtureErrors[0];
  assert.equal(data.condition,'固定脉冲长度为 13 ms。');assert.equal(data.candidate,11);
  assert.match(data.paragraph,/^X:library\/[a-f0-9]{64}\/passage_002$/);
  assert.match(data.observation,/^X:prior-run\/.+\/R1\/observation\/rows\/calibration-1$/);
  assert.equal(policy.sessionID,project.hostSessions[workerRoles[index]]);
  const workerTools=roles[index===0?'experiment':'resource'];
  assert(!workerTools.some(name=>name.endsWith('_import_paper')||name.endsWith('_queue_papers')||name.endsWith('_dispatch_plan')||name.includes('approve_job')));
 }
 assert.notEqual(receipts[0].policy.sessionID,receipts[1].policy.sessionID);
 assert.deepEqual(receipts[0].data,receipts[1].data);
 delegatedRefs=[receipts[0].data.paragraph,receipts[0].data.observation];
 assert.deepEqual(project.cp.paperCandidates.map(p=>p.id).sort(),['W111','W112','W113']);
 assert.equal(paperSource.downloads,1,'两岗查同一篇应复用下载的原件');
 assert.equal(project.cp.database.knowledge.length,0,'岗位查证不能擅自登记共享论文');
 assert.equal(project.cp.pendingReadings?.length||0,0,'定向回读不要求知识主管再做一次精读');
 assert.equal(server.supplied.size,0,'岗位读取不构成负责人本轮已经读过的证据');
 for(const [role,name,args] of [['experiment','import_paper',{key:'W111'}],['resource','dispatch_plan',{planRef:'P1@1',approvalTurn:'current'}]]){
  const response=await fetch('http://127.0.0.1:'+http.address().port,{method:'POST',
   headers:{Authorization:'Bearer '+role,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const {result,error}=await response.json();
  assert.match(error?.message||result?.content[0]?.text,/not found/i,'直接调用也必须由岗位端点拒绝');
 }
 readingEvidence=false;
 const work=()=>runtime.invoke({role:'experiment',task:'领取独立项目环境，回报单号和是否取得回执',input:{}});
 const first=await work();
 assert.deepEqual(first.data,{order:'ENV1',observed:true});
 const order=project.environmentOrders[0];
 assert.equal(order.from,'experiment');assert.equal(order.status,'awaiting_approval');assert(!order.authorization);
 assert.equal(order.sessionId,project.hostSessions.resources);assert.notEqual(order.sessionId,first.policy.sessionID);
 for(const role of [roles.resources,roles.experiment])assert(!role.some(name=>/start_environment|approve_job|run_host_job|stop_host_job/.test(name)),'主管交付冻结作业，负责人审定执行');
 assert(!roles.experiment.includes('resource_start_environment'));assert(!roles.resources.includes('yanxu_request_environment'));
 assert(!(await readdir(directory)).includes('python-environments'),'拟案和越权领取不得触发创建环境');
 assert.throws(()=>validateEnvironmentApproval(project,'ENV1','outdated'),/已变化/);
 scientific=true;
 const request={role:'experiment',task:'在 ENV1 用已交付的实现计算三项观测的极差，向宿主提交冻结清单，交回 jobId。',
  input:{codeOrder:'WP1-1',environmentRef:'ENV1',evidenceRefs:delegatedRefs,input:{values:[7,12,5]}}};
 const delegation=await runtime.invoke(request);
 if(fixtureErrors.length)throw fixtureErrors[0];

 scientific=false;
 const job=hostJobs.list(project.id).find(j=>j.capability==='python.experiment');
 assert.equal(delegation.data.jobId,job.id);
 assert.equal(job.owner,'experiment');assert.equal(job.status,'awaiting_approval');
 const requested=hostJobs.get(project.id,job.id);
 assert.equal(requested.manifest.code,program);
 assert.equal(requested.manifest.environmentJobId,order.hostJobId);
 assert.equal(requested.manifest.environmentJobFingerprint,hostJobs.get(project.id,order.hostJobId).fingerprint);
 assert.equal(requested.manifest.accelerator||'cpu','cpu');
 assert(!requested.resourceClaims.some(claim=>claim.key==='host/accelerator'));
 // The director inspects a real worker delivery and admits the exact environment dependency in the same turn.
 admissionJob=job;approval=true;
 const admitted=await runtime.prompt('director',project.goal);
 if(fixtureErrors.length)throw fixtureErrors[0];
 assert.equal(JSON.parse(admitted.answer).jobId,job.id);
 const admittedBy=hostJobs.get(project.id,job.id).authorization;
 assert.equal(admittedBy.source,'director');assert.equal(admittedBy.decision.actor,'director');
 assert.equal(admittedBy.decision.sourceHash,createHash('sha256').update(project.goal).digest('hex'));
 admissionJob=null;
 async function waitEnv(){
  for(let n=0;n<1200;n++){
   const result=view().environmentOrders[0];
   if(result.status!=='running')return result;
   await new Promise(r=>setTimeout(r,50));
  }
  throw Error('环境作业没有结束');
 }
 const complete=await waitEnv();
 assert.equal(complete.status,'ready',complete.receipt?.reason);
 assert.equal(complete.receipt.packages[0].name,'pip');assert(complete.receipt.interpreterRef);
 assert.deepEqual(hostJobs.get(project.id,order.hostJobId).authorization.decision,admittedBy.decision);
 assert.equal(experimentBoard(view()).handoffs.find(event=>event.type==='environment.authorized').from,'director');
 assert.equal(readResearchDetail(view().cp,complete.receiptRef).data.receipt.environmentId,complete.receipt.environmentId);
 for(let n=0;n<1000&&['waiting_dependency','queued','running'].includes(hostJobs.get(project.id,job.id).status);n++)
  await new Promise(r=>setTimeout(r,50));
 const ran=hostJobs.get(project.id,job.id);
 assert.equal(ran.status,'succeeded',JSON.stringify(ran.receipt));
 assert.deepEqual(ran.dependencyReceiptRefs,[complete.receiptRef]);
 assert.equal(ran.receipt.interpreter.receiptRef,complete.receiptRef);
 const posted=hostJobs.conversationReceipts(project.id,job.id,ran.attempt)[0];
 assert.equal(posted.execution.environmentRef,complete.id);
 assert.equal(posted.execution.environmentReceiptRef,complete.receiptRef);
 assert.equal(posted.execution.pythonVersion,complete.receipt.pythonVersion);
 assert.deepEqual(posted.delivery,{declaredCount:0,publishedCount:0,reportedGeneratedCount:null});
 assert.deepEqual(readResearchDetail(view().cp,ran.receiptRef).data.execution,posted.execution);
 scientific=true;
 const duplicate=await runtime.invoke(request);
 if(fixtureErrors.length)throw fixtureErrors[0];
 assert.equal(duplicate.data.jobId,job.id);
 scientific=false;
 assert.deepEqual(hostJobs.list(project.id).filter(row=>row.capability==='python.experiment').map(row=>row.id),[job.id]);
 assert.deepEqual(ran.receipt.result,{range:7,n:3});
 assert.deepEqual(readResearchDetail(view().cp,ran.receiptRef).data.receipt.result,{range:7,n:3});
 const lightweight=decorateProjectJobs(project,{list:hostJobs.list,readReceipt:(id,jobId,n)=>{
  assert.notEqual(jobId,job.id,'日常看板不能加载实验原始结果');return hostJobs.readReceipt(id,jobId,n);
 }},{evidence:false});
 assert.equal(lightweight.cp,project.cp);assert.equal(lightweight.environmentOrders[0].receipt.environmentId,complete.receipt.environmentId);
 const followup=await work();
 assert.equal(followup.policy.sessionID,first.policy.sessionID);assert.deepEqual(followup.data,{order:'ENV1',observed:true});
 assert(server.experimentServer.supplied.has(complete.receiptRef));
 assert(!server.supplied.has(complete.receiptRef));
 verify=true;assert.equal((await work()).data.admitted,true);const repeat=await waitEnv();
 assert.equal(repeat.status,'ready');assert.notEqual(repeat.receiptRef,complete.receiptRef);
 await rm(join(directory,'python-environments'),{recursive:true});
 await work();const missing=await waitEnv();
 assert.equal(missing.status,'blocked');assert.notEqual(missing.receiptRef,repeat.receiptRef);
 assert.equal(readResearchDetail(view().cp,complete.receiptRef).data.receipt.status,'ready');
 assert(!(await readdir(directory)).includes('python-environments'),'复核不能重建已丢失的环境');
 requestAgain=true;await work();
 const fixed=await waitEnv();
 assert.equal(fixed.status,'ready',fixed.receipt?.reason);assert.deepEqual(fixed.authorization,complete.authorization);
 // A request to reuse an ostensibly ready but missing environment permits both verification and same-grant repair.
 await rm(join(directory,'python-environments'),{recursive:true});await work();
 const autoFixed=await waitEnv();assert.equal(autoFixed.status,'ready');assert.equal(autoFixed.hostAttempt,fixed.hostAttempt+2);
 assert.equal(hostJobs.readReceipt(project.id,fixed.hostJobId,fixed.hostAttempt+1).receipt.status,'blocked');
 approval=false;blockPlanning=true;await work();
 const held=project.environmentOrders[1];
 assert.equal(held.id,'ENV2');assert.equal(held.status,'blocked');assert.equal(held.spec,null);
 assert.equal(held.receipt.stage,'planning');assert.equal(held.authorization,undefined);
 assert.match(readResearchDetail(project.cp,held.receiptRef).data.receipt.reason,/目标设备/);
 assert.throws(()=>validateEnvironmentApproval(project,held.id,'invented'),/已变化/);
 // Two requests for the same packages and index may have very different hardware acceptance criteria.
 blockPlanning=false;userTarget='cuda';omitTarget=true;await work();
 const failedPlan=project.environmentOrders[2];
 assert.equal(failedPlan.status,'blocked');assert.equal(failedPlan.spec,null);assert.equal(failedPlan.hostJobId,undefined);
 assert.equal(failedPlan.requested.targetDevice,'cuda');assert.match(failedPlan.receipt.reason,/cuda/i);
 assert.equal(failedPlan.receipt.stage,'planning');assert(failedPlan.receiptRef);
 omitTarget=false;await work();const cuda=project.environmentOrders.at(-1);
 userTarget='cpu';await work();const cpu=project.environmentOrders.at(-1);
 assert.equal(cuda.id,failedPlan.id);assert.equal(cuda.spec.targetDevice,'cuda');assert.equal(cpu.spec.targetDevice,'cpu');
 assert.equal(cuda.spec.torchChannel,'pypi');assert.equal(cpu.spec.torchChannel,'pypi');
 assert.notEqual(cuda.fingerprint,cpu.fingerprint);assert.notEqual(cuda.id,cpu.id);
 assert.throws(()=>validateEnvironmentApproval(project,cuda.id,cpu.fingerprint),/已变化/);
 // A saved ENV from before the common scheduler has a local grant on its server-owned order.
 const legacy={...order,id:'ENV99',status:'ready',receipt:complete.receipt,authorization:{source:'resource_control',at:complete.authorization.at,fingerprint:order.fingerprint}};
 delete legacy.hostJobId;project.environmentOrders=[legacy];userTarget=null;requestAgain=false;verifyRef='ENV99';approval=true;
 await rm(join(directory,'python-environments'),{recursive:true});
 assert.equal((await work()).data.admitted,true);const legacyCheck=await waitEnv();
 assert.equal(legacyCheck.status,'blocked');assert.equal(legacyCheck.authorization.at,complete.authorization.at);
 assert(!(await readdir(directory)).includes('python-environments'),'旧授权迁移的纯复核不能触发安装');
 requestAgain=true;
 await work();const migrated=await waitEnv();
 assert.equal(migrated.id,'ENV99');assert.equal(migrated.status,'ready');assert(migrated.hostJobId);
 assert.equal(migrated.receipt.environmentId,complete.receipt.environmentId);
 // Inspect the actual MCP and durable store while the resource call is outstanding.
 async function tool(role,name,args){
  const response=await fetch('http://127.0.0.1:'+http.address().port,{method:'POST',
   headers:{Authorization:'Bearer '+role,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const {result}=await response.json();
  if(result.isError)throw Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
 }
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 planningFixture=async args=>{entered.resolve(args.input.orderId);await release.promise;throw Error('资源岗连接超时');};
 const intake={purpose:'复核本机依赖拟案',packages:['idna']};
 const inFlight=tool('director','request_environment',intake);
 const ref=await entered.promise;
 assert.equal((await tool('resource','read_environment',{ref})).status,'planning');
 assert.equal((await tool('experiment','request_environment',intake)).id,ref,'跨岗重复请求应立即取得同一份在拟工单');
 release.resolve();
 const failed=await inFlight;assert.equal(failed.id,ref);assert.equal(failed.status,'blocked');
 assert.match(failed.receipt.reason,/超时/);assert.equal(failed.hostJobId,undefined);
 assert.equal(store.get(project.id).environmentOrders.find(o=>o.id===ref).receiptRef,failed.receiptRef);
 planningFixture=async()=>({data:{packages:['idna']}});
 const recovered=await tool('experiment','request_environment',{ref});
 assert.equal(recovered.id,ref);assert.equal(recovered.status,'awaiting_approval');assert(!recovered.authorization);
 assert.equal(recovered.spec.torchChannel,'pypi');assert(recovered.hostJobId);
 assert(project.cp.archivedEvidence[failed.receiptRef],'失败尝试的取证记录须在成功接续后可回读');
 let duplicateRef;
 planningFixture=async args=>{duplicateRef=args.input.orderId;return {data:{packages:['idna']}};};
 const sameSpec=await tool('director','request_environment',{purpose:'另一个问题采用相同依赖'});
 assert.notEqual(duplicateRef,ref);assert.equal(sameSpec.hostJobId,recovered.hostJobId);
 assert.equal((await tool('director','read_environment',{ref:duplicateRef})).id,ref);
 const originalRequest=hostJobs.request;
 let unbound;
 planningFixture=async()=>({data:{packages:['wheel']}});
 try{
  hostJobs.request=()=>{throw Error('调度登记暂时不可用');};
  unbound=await tool('director','request_environment',{purpose:'恢复宿主登记',packages:['wheel']});
 }finally{hostJobs.request=originalRequest;}
 assert.equal(unbound.status,'blocked');assert.equal(unbound.receipt.stage,'registration');assert(!unbound.hostJobId);
 assert.deepEqual(unbound.spec.packages,['wheel']);assert(!unbound.authorization);
 const bound=await tool('director','request_environment',{ref:unbound.id});
 assert.equal(bound.status,'awaiting_approval');assert.equal(bound.id,unbound.id);assert(bound.hostJobId);assert(!bound.authorization);
 const cancelEntered=Promise.withResolvers(),cancelWait=Promise.withResolvers();
 planningFixture=async args=>{cancelEntered.resolve(args.input.orderId);await cancelWait.promise;};
 const cancelled=tool('experiment','request_environment',{purpose:'中途停止的一张拟案'});
 const cancelRef=await cancelEntered.promise;assert.notEqual(cancelRef,duplicateRef);
 controller.abort(Error('本轮已停止'));cancelWait.reject(signal.reason);await assert.rejects(cancelled);
 const stopped=store.get(project.id).environmentOrders.find(o=>o.id===cancelRef);
 assert.equal(stopped.status,'interrupted');assert.equal(stopped.spec,null);assert(!stopped.hostJobId);
 console.log('通过 · ENV 在拟案前持久登记；跨岗重复请求共用单号，资源岗超时可按原编号接续；同规格复用保留原编号，取消拟案不授权环境。');
 console.log('通过 · 两个原生岗位并行检索、共用 PDF，各自核对原文和归档实验原行。科学工单传递原始引用，实验主管先提交代码并等待环境，环境就绪后原单自动运行，重复提交复用原单。');
}finally{
 clearTimeout(deadline);controller.abort();await runtime?.close();await hostJobs.close();store.close();
 for(const listener of [http,endpoint]){listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));}
 await rm(directory,{recursive:true,force:true});
}
