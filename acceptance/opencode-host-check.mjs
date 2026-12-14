// Exercise the installed OpenCode binary and its MCP loop with a local model transport.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile,rename,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openRuntime} from '../app/opencode/runtime.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {createRunActivity} from '../app/opencode/run-activity.mjs';
import {createToolServer} from '../app/opencode/tool-server.mjs';
import {indexAbstractRef} from '../app/opencode/evidence-cache.mjs';
import {pairedValues} from '../app/workflow/adapters/paired-values.mjs';
import {roles} from '../app/workflow/roles.mjs';
import {calibrationPdf,sampleKnowledge} from './reader-fixture.mjs';
import {checkPythonSyntax} from '../app/opencode/python-syntax.mjs';

// A long reading session keeps its first steps for the answer, even after the polling window moves on.
const longRun=createRunActivity({question:'阅读测试',signal:new AbortController().signal});
for(let i=1;i<=40;i++)longRun.record('read_paper',{title:'材料 '+i});
assert.equal(longRun.history.length,40);
assert.equal(longRun.history[0].id,1);
assert.deepEqual(longRun.events,longRun.history.slice(-32));

const home=await mkdtemp(join(tmpdir(),'yanxu-host-')),id=randomUUID();
let nativeCalls=0,repairedReceipts=0,app,origin;
const workers=new Set();let releaseWorkers;
const gate=new Promise(done=>{releaseWorkers=done;});
let releaseReading,readingStarted=false;
let waitingForDirector;
const autoReading={reads:[],classifications:[],release:Promise.withResolvers()};
const readingGate=new Promise(resolve=>{releaseReading=resolve;});
let truncateReply=false;
const maintenanceInputs=[];
let badPriority=false;
let scientificReply='';
let routingCapture;
let parameterCorrection;
let nextTool='project_state',nextArgs={},deviceReply='',memoryCalls;
let openTeamCase;
let interruptedJob,backgroundInterpretations=0,pendingInterpretation;
async function interruptedJobReply(input,caseState){
 const names=(input.tools||[]).map(t=>t.function.name),last=input.messages.at(-1);
 const packet=JSON.parse(input.messages.findLast(m=>m.role==='user').content);
 const reply=last.role==='tool'?JSON.parse(last.content):null;
 if(names.includes('experiment_submit_python_job')){
  if(!reply){
   const gate=caseState.releaseFile;
   const setup=gate?'from time import sleep\nwhile not Path('+JSON.stringify(gate)+').exists():\n    sleep(0.05)\n':'';
   return {name:'experiment_submit_python_job',args:{title:gate?'等待原对话结束的取样':'验证配对输入',environmentRef:'system',input:{sample:1},timeoutSeconds:gate?45:15,
    code:'from pathlib import Path\nimport json\n'+setup+'Path("result.json").write_text(json.dumps({"sample":1}))'}};
  }
  return {answer:JSON.stringify({jobId:reply.id})};
 }
 if(packet.task?.startsWith('审阅后台科学作业')){
  const job=packet.input.job;
  assert.match(job.manifest.code,/result.json/);
  assert.deepEqual(job.manifest.input,{sample:1});
  caseState.id=job.id;
  return {answer:JSON.stringify({decision:'approve',jobId:job.id,fingerprint:job.fingerprint,reason:'冻结程序和输入与原始样本检查一致。'})};
 }
 if(!reply)return {name:'yanxu_request_scientific_job',args:{purpose:'核对固定样本',environmentRef:'system'}};
 assert.equal(reply.workType,'scientific_draft');
 // Arrange a transport cut *after* a real approval. The held model response is the
 // failure injection; drafting and approval themselves run freely in the workbench.
 for(let n=0;n<600;n++){
  if(caseState.error)throw caseState.error;
  if(caseState.id){
   const url=origin+'/api/jobs/detail?id='+caseState.projectId+'&job='+caseState.id;
   const response=await fetch(url);
   assert(response.ok,'无法核对后台已登记的宿主工单');
   if((await response.json()).authorization?.source==='director'){
    return caseState.releaseFile?{answer:'实验已安排，稍后交回该样本的观测。'}:{answer:'',cut:true};
   }
  }
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 throw Error('后台尚未完成放行，无法验证放行后的响应中断');
}
let pairedRun=false;
function pairedDelivery(input){
 if(input.objective)return {executionRequest:'核对本批配对误差',checks:['配对 ID'],returnNeeds:['封存原表及统计'],returnMeasures:[{op:'artifacts',paths:['observation/rows','observation/metrics']}]};
 if(input.localFacts)return {ready:true,reason:'已核对配对输入',retain:['原始行及统计量'],returnCriteria:[{key:input.order.id+'-D1',expected:{op:'artifacts',paths:['observation/rows','observation/metrics']}}]};
 if(input.measurement)return {items:input.requirements.map(({key})=>({key,finding:'见对应的实测回执',interpretation:'按固定条件比较'})),limit:'仅限本批'};
 if(input.preRegistered)return {accept:true,conclusion:'观测可复核',limit:'限本次对照',nextQuestion:'另一批是否一致？',reason:'回执包含原始配对'};
 if(input.experimentId)return {claim:'已完成配对误差对照',limit:'限本批',tags:['误差']};
 if(input.prior)return {question:'后续批次的误差情况如何？',prediction:'比较误差方向',priorEvidence:input.prior.summary,stop:'批次用尽'};
 throw Error('未覆盖的配对回单 '+Object.keys(input).join(','));
}
function openTeamResponse(test,input) {
 const names=input.tools.map(tool=>tool.function.name);
 const last=input.messages.at(-1), observed=last.role==='tool';
 const packet=JSON.parse(input.messages.findLast(message=>message.role==='user').content);
 const call=(name,args)=>({name,args});
 if(names.includes('yanxu_delegate_research')){
  const second={role:'experiment',goal:'单独核对重复观测的终止条件'};
  if(observed){
   if(!test.pause&&!test.followUp){
    const receipts=JSON.parse(last.content);
    if(!test.retryRef){
     assert.equal(receipts.length,3);
     test.retryRef=receipts[2].ref;
     return call('yanxu_delegate_research',{assignments:[second]});
    }
    if(!test.freshRequested){
     assert.equal(receipts[0].ref,test.retryRef);
     assert.equal(receipts[0].status,'returned');
     test.freshRequested=true;
     return call('yanxu_delegate_research',{assignments:[{...second,attemptKey:'独立复核'}]});
    }
    assert.notEqual(receipts[0].ref,test.retryRef);
    assert.equal(receipts[0].status,'returned');
   }
   return {answer:'两位主管的建议已收到，可以先看测量是否稳定。'};
  }
  if(test.pause)return call('yanxu_delegate_research',{assignments:[{role:'experiment',goal:'确定暂停时的实验目标'}]});
  return call('yanxu_delegate_research',{assignments:test.followUp?[{role:'experiment',goal:'延续前次判断'}]:[
   {role:'experiment',goal:'独立选择测量稳定性的检验办法'},{role:'resources',goal:'核对当前 Python 的实测条件'},second]});
 }
 assert(!packet.expected);
 assert(packet.orderId,'岗位必须能定位本次委托');
 if(packet.goal==='单独核对重复观测的终止条件'){
  test.secondDeliveries++;
  if(test.secondDeliveries===2)assert.equal(packet.attemptKey,'独立复核');
  assert(input.messages.some(m=>m.role==='assistant'&&m.content?.includes?.('建议先检查重复观测')),'同一岗的第二项委托应排在第一份回执后');
  const reply={answer:'到达预定观测次数后记录本轮结果。'};
  if(test.secondDeliveries===1){
   test.slow.started.resolve();
   return {ready:test.slow.release.promise,next:reply};
  }
  return reply;
 }
 const role=names.includes('experiment_consult_colleague')?'experiment':'resources';
 if(packet.goal==='确定暂停时的实验目标'){
  test.pause.started.resolve();
  return {ready:test.pause.finish.promise,next:{answer:'已交付'}};
 }
 if(packet.goal==='延续前次判断'){
  assert(input.messages.some(m=>m.role==='assistant'&&m.content?.includes?.('建议先检查重复观测')));
  return {answer:'可以接着核查重复观测的分布。'};
 }
 if(packet.goal==='核查执行器能否支持重复观测'){
  test.seenParent=packet.parentId;
  if(!observed)return call('resource_consult_colleague',{goal:'请正在等待的实验岗先回报'});
  const attempt=JSON.parse(last.content);
  assert.equal(attempt.status,'failed');assert.match(attempt.summary,/正在等你的回复/);
  return {answer:'可在同一执行器上重复测量。另有材料待查 [X:not-read]。'};
 }
 if(!observed){
  test.started.add(role);
  if(test.started.size===2)test.release();
  return {ready:test.ready,next:role==='experiment'?call('experiment_project_state',{}):call('resource_inspect_python_host',{})};
 }
 if(role==='resources'){
  assert(JSON.parse(last.content).python.available);
  return {answer:'已探测本机 Python，可用它记录运行环境。'};
 }
 const result=JSON.parse(last.content);
 if(result.goal)return call('experiment_consult_colleague',{goal:'核查执行器能否支持重复观测'});
 assert.equal(result.status,'returned');assert.match(result.summary,/同一执行器/);
 return {answer:'建议先检查重复观测的离散程度。['+result.ref+']'};
}
const llm=createServer(async(req,res)=>{
 const chunks=[];for await(const chunk of req)chunks.push(chunk);
 const input=JSON.parse(Buffer.concat(chunks)),name=input.tools?.find(t=>t.function?.name==='yanxu_'+nextTool)?.function.name;
 if(memoryCalls)memoryCalls.push(input);
 if(!input.tools&&input.messages.at(-1)?.content.includes('仅使用提供的字段')){
  const {input:packet}=JSON.parse(input.messages.at(-1).content);
  assert.equal(packet.values.find(x=>x.name==='sample')?.value,1);
  backgroundInterpretations++;
  if(pendingInterpretation){
   const gate=pendingInterpretation;
   res.on('close',()=>gate.closed.resolve());gate.started.resolve();
   await Promise.race([gate.release.promise,gate.closed.promise]);
   if(res.destroyed)return;
  }
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{message:{role:'assistant',content:JSON.stringify({sourceRef:packet.sourceRef,interpretation:'本次记录的样本值为 1。'})},finish_reason:'stop'}]}));return;
 }
 const observed=input.messages.at(-1)?.role==='tool';
 if(observed&&nextTool==='inspect_local_hardware')deviceReply=JSON.stringify(input.messages.at(-1).content);
 const message=JSON.stringify(input.messages.at(-1)?.content);
 let answer='已核对当前项目。';
 if(waitingForDirector&&observed&&nextTool==='queue_papers'&&message.includes('Slow Paper')){
  waitingForDirector.entered.resolve();
  await waitingForDirector.release.promise;
  answer='可以先检查评测数据是否覆盖同一种偏移，再比较校准策略。';
 }
 if(message.includes('从当轮维护委托提取具名核查对象')){
  const {request}=JSON.parse(input.messages.at(-1).content).input;
  const selector=request.includes('蓝鹊-913')?{targets:[{kind:'attachment',ref:'蓝鹊-913 的附录文件'}],recipient:'knowledge'}:
   {targets:[{kind:'attachment',ref:'AVAILABLE-B'}],recipient:'experiment'};
  answer=JSON.stringify(selector);
 }else if(observed&&nextTool==='inspect_project_records'){
  const ref=/M\d+\/report/.exec(message)?.[0];
  answer=ref?'维护单已交付 ['+ref+']。':'已核对当前项目。';
 }else if(message.includes('依据本单宿主只读核查结果')){
  const packet=JSON.parse(input.messages.at(-1).content).input;
  maintenanceInputs.push(packet);
  answer=JSON.stringify({order:packet.order,priority:badPriority?'invented':packet.candidates[0]?.key??null});
 }else if(message.includes('修正本工单的完整回单')&&message.includes('优先项')){
  const packet=maintenanceInputs.at(-1);
  answer=JSON.stringify({order:packet.order,priority:badPriority?'invented':packet.candidates[0]?.key??null});
 }else if(message.includes('本次交付仅输出任务要求')&&message.includes('auto-public-')){
  const {input:row}=JSON.parse(input.messages.at(-1).content);
  if(row.notes){
   const {id}=row.notes[0];
   const failOnce=id==='auto-public-c'&&!autoReading.classifications.includes(id);
   autoReading.classifications.push(id);
   if(id==='auto-public-a')await autoReading.release.promise;
   answer=JSON.stringify(failOnce?{outcome:'blocked',reason:'合成分类暂缺',nextOwner:'knowledge',nextAction:'接续分类',evidence:[]}:
    {entries:[{id,kind:'验证记录',tags:['校准']}]});
  }else{
   autoReading.reads.push(row.id);
   const judgement={claim:'作者给出两项校准观测',limit:'仅限所列条件'};
   answer=JSON.stringify({id:row.id,...judgement,...sampleKnowledge({...row,...judgement})});
  }
 }else if(message.includes('本次交付仅输出任务要求')&&message.includes('slow-paper')){
  readingStarted=true;await readingGate;answer=JSON.stringify({outcome:'blocked',reason:'合成读本暂停',nextAction:'本轮保留待办'});
 }else if(message.includes('最小可运行预实验')){
  workers.add('experiment');await gate;answer='未完成的 JSON';
 }else if(message.includes('修正本工单的完整回单')&&message.includes('Python 源码')){
  repairedReceipts++;answer=JSON.stringify({summary:'隔离测试代码已交付，未执行',code:'print(1)'});
 }else if(message.includes('依据 device 实测')){
  workers.add('resources');await gate;answer=JSON.stringify({summary:'已读取设备条件'});
 }
 if(pairedRun&&message.includes('本次交付仅输出任务要求')){
  const packet=JSON.parse(input.messages.at(-1).content);
  answer=JSON.stringify(pairedDelivery(packet.input));
 }
 if(scientificReply&&(observed||nextTool==='none'))answer=scientificReply;
 if(routingCapture){routingCapture.requests.push(input);answer=JSON.stringify(routingCapture.respond?await routingCapture.respond(input):routingCapture.answer);}
 if(truncateReply)answer='';
 let callName=name,callArgs=nextArgs,cut=truncateReply;
 let toolCall=name && !observed&&answer==='已核对当前项目。';
 const registry=input.tools?.find(t=>t.function.name==='yanxu_describe_tool')?.function;
 if(!name&&registry?.parameters.properties.name.enum.includes(nextTool)){
  if(!observed&&answer==='已核对当前项目。'){
   callName=registry.name;callArgs={name:nextTool};toolCall=true;
  }else if(observed&&input.messages.at(-2)?.tool_calls?.[0]?.function.name===registry.name){
   const definition=JSON.parse(input.messages.at(-1).content);
   assert.equal(definition.name,nextTool);
   assert.equal(definition.inputSchema.type,'object');
   callName='yanxu_use_tool';callArgs={name:definition.name,args:nextArgs};toolCall=true;
  }
 }
 if(parameterCorrection){
  if(observed)parameterCorrection.push(input.messages.at(-1).content);
  callName='yanxu_project_state';
  callArgs=observed?{}:{phaseFilter:'draft'};
  toolCall=parameterCorrection.length<2;
 }
 if(openTeamCase){
  try{
   let reply=openTeamResponse(openTeamCase,input);
   if(reply.ready){await reply.ready;reply=reply.next;}
   callName=reply.name;callArgs=reply.args;toolCall=!!callName;answer=reply.answer;
  }catch(error){openTeamCase.errors.push(error);toolCall=false;answer='测试输入异常';}
 }
 if(interruptedJob){
  try{
   const reply=await interruptedJobReply(input,interruptedJob);
   callName=reply.name;callArgs=reply.args;toolCall=!!callName;answer=reply.answer;cut=reply.cut;
  }catch(error){interruptedJob.error=error;toolCall=false;answer='测试模型收到无效回包';}
 }
 if(toolCall)nativeCalls++;
 const delta=toolCall?{role:'assistant',tool_calls:[{index:0,id:'call_'+randomUUID().replaceAll('-',''),type:'function',function:{name:callName,arguments:JSON.stringify(callArgs)}}]}:{role:'assistant',content:answer};
 const reason=cut?'length':toolCall?'tool_calls':'stop';
 if(input.stream){
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  for(const [d,f] of [[delta,null],[{},reason]])res.write('data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta:d,finish_reason:f}]})+'\n\n');
  res.end('data: [DONE]\n\n');
 }else{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'test',model:'test',choices:[{index:0,message:delta,finish_reason:reason}]}));}
});
await new Promise(ok=>llm.listen(0,'127.0.0.1',ok));
const model={model:'test',base:'http://127.0.0.1:'+llm.address().port+'/v1',token:'local-test-only',protocol:'chat-completions'};
// Observe what OpenCode actually sends to the model for chat, proposal, acceptance and close reading.
async function checkDirectorRouting(){
 const signal=AbortSignal.timeout(60000);
 const server=createToolServer({signal,note(){}});
 server.directorTool('project_state','查看本项目状态',{},async()=>({phase:'intake'}));
 const toolsHost=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  await server.serve(req,res,chunks.length?JSON.parse(Buffer.concat(chunks)):undefined);
 });
 toolsHost.listen(0,'127.0.0.1');await once(toolsHost,'listening');
 let runtime;
 const active=new Set();
 try{
  runtime=await openRuntime({home,project:{id:'routing-probe'},model,endpoint:'http://127.0.0.1:'+toolsHost.address().port,
   bearer:'local-routing-fixture',signal,mark(){},onWorkerStart({sessionId}){
    assert(!active.has(sessionId),'同一岗位必须先交付上次回单');active.add(sessionId);
    return ()=>active.delete(sessionId);
   }});
  const guide=(await readFile(new URL('../app/workflow/roles/knowledge/paper-reading-workflow.md',import.meta.url),'utf8')).trim();
  const paper={id:'SYNTH',title:'合成论文',claim:'两组条件相同。',coverage:'所给段落',limit:'仅本段',evidence:[{key:'passage_001',text:'两组条件相同。'}]};
  const runs=[
   {stage:'chat',answer:{acknowledged:true}},
   {stage:'propose',answer:{question:'测量条件相同时如何判别？'}},
   {stage:'review',answer:{accept:true,conclusion:'按既定条件接收。'}},
   {stage:'closeRead',answer:{id:paper.id,claim:paper.claim,limit:paper.limit,...sampleKnowledge(paper)}}
  ];
  const markers=[],sessions=new Set();
  for(const {stage,answer} of runs){
   const marker=randomUUID();
   routingCapture={requests:[],answer};
   let sessionID;
   if(stage==='chat'){
    const response=await runtime.prompt('director',marker);
    sessionID=response.sessionID;
   }else{
    const input=stage==='closeRead'?{...paper,marker}:{marker};
    const response=await runtime.invoke({role:'director',task:roles.director[stage],input});
    assert.deepEqual(response.data,answer);
    assert.equal(response.policy.agent,stage==='closeRead'?'reader':'director-decision');
    sessionID=response.policy.sessionID;
   }
   assert(sessionID&&!sessions.has(sessionID),stage+' must have its own session');sessions.add(sessionID);
   assert.equal(routingCapture.requests.length,1,stage);
   const [request]=routingCapture.requests;
   const system=request.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
   assert.equal(system.includes(guide),stage==='closeRead',stage+' reading policy');
   const toolNames=request.tools?.map(t=>t.function.name)||[];
   if(stage==='chat')assert(toolNames.includes('yanxu_project_state'),'MCP must be connected on the chat route');
   else assert.deepEqual(toolNames,[],stage+' model tools');
   const context=JSON.stringify(request.messages);
   assert(context.includes(marker),stage+' current work packet missing');
   for(const prior of markers)assert(!context.includes(prior),stage+' received an earlier work packet');
   markers.push(marker);
  }
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const handled=[];
  routingCapture={requests:[],respond:async input=>{
   const {order}=JSON.parse(input.messages.at(-1).content).input;
   handled.push(order);
   if(order==='code'){started.resolve();await release.promise;}
   return {order};
  }};
  const work=(role,order)=>runtime.invoke({role,task:'沿本岗工作单回交编号',input:{order}});
  const code=work('experiment','code');
  await started.promise;
  const followup=work('experiment','followup');
  let resource;
  try{
   resource=await work('resources','device');
   assert.deepEqual(handled,['code','device']);
  }finally{release.resolve();}
  const [implementation,revision]=await Promise.all([code,followup]);
  assert.deepEqual(handled,['code','device','followup']);
  assert.equal(implementation.policy.sessionID,revision.policy.sessionID);
  assert.notEqual(resource.policy.sessionID,implementation.policy.sessionID);
  assert.equal(active.size,0);
 }finally{
  routingCapture=undefined;
  try{await runtime?.close();}finally{toolsHost.closeAllConnections();await new Promise(resolve=>toolsHost.close(resolve));}
 }
}

async function start(){
 app=spawn(process.execPath,['bin/opencode-workbench.mjs'],{env:{...process.env,PORT:'0',YANXU_OPENCODE_HOME:home,YANXU_LIBRARY_DIR:join(home,'library')},stdio:['ignore','pipe','pipe']});
 origin=await new Promise((ok,fail)=>{
  const timer=setTimeout(()=>fail(Error('研序启动超时')),20000);
  app.once('exit',code=>{clearTimeout(timer);fail(Error('启动失败 '+code));});
  app.stdout.on('data',b=>{const m=b.toString().match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timer);ok(m[0]);}});
 });
}
async function stop(){if(app&&app.exitCode===null&&!app.signalCode){const done=once(app,'exit');app.kill();await done;}}
async function post(path,b){
 const r=await fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b),signal:AbortSignal.timeout(120000)});
 return {code:r.status,data:await r.json()};
}
try{
 await checkDirectorRouting();
 await start();
 for(const method of ['GET','POST']){
  const unknown=await fetch(origin+'/api/unknown',{method});
  assert.equal(unknown.status,404);assert.equal((await unknown.json()).code,'not_found');
 }
 const wrongMethod=await fetch(origin+'/api/run');
 assert.equal(wrongMethod.status,405);assert.equal(wrongMethod.headers.get('allow'),'POST');
 assert.equal((await fetch(origin+'/api/stop',{method:'POST',body:'{}'})).status,415);
 const malformed=await fetch(origin+'/api/save',{method:'POST',headers:{'Content-Type':'application/json; charset=UTF-8'},body:'{'});
 assert.equal(malformed.status,400);assert.equal((await malformed.json()).code,'invalid_request');
 assert.match(await (await fetch(origin)).text(),/data-host="opencode"/);
 const b={id,model,op:randomUUID(),serial:0,action:'talk',question:'检查当前项目状态'};
 parameterCorrection=[];
 const first=await post('/api/run',b);
 assert.equal(first.code,200,JSON.stringify(first.data.error));
 assert.equal(parameterCorrection.length,2);
 assert.match(parameterCorrection[0],/invalid_arguments|invalid.*input|additional propert|unrecognized key/i);
 assert.match(parameterCorrection[1],/phase/i);
 parameterCorrection=null;
 assert(first.data.cp.discussionLog.at(-1).toolLog.includes('project_state'));
 assert(first.data.hostSessions.director);
 const invalidVersion=await post('/api/save',{...first.data,serial:String(first.data.serial)});
 assert.equal(invalidVersion.code,400);assert.equal(invalidVersion.data.code,'invalid_serial');
 const repeated=await post('/api/run',b);assert.equal(repeated.data.serial,first.data.serial);
 const stale=await post('/api/save',{...first.data,serial:0});assert.equal(stale.code,409);assert.equal(stale.data.code,'stale_project');
 assert.equal((await fetch(origin+'/internal/tools',{method:'POST'})).status,403);
 await stop();await start();
 let [saved]=await (await fetch(origin+'/api/projects')).json();
 assert.equal(saved.hostSessions.director,first.data.hostSessions.director);
 const second=await post('/api/run',{...b,op:randomUUID(),serial:saved.serial,question:'再查一次项目状态'});
 assert.equal(second.code,200,second.data.error);assert.equal(second.data.hostSessions.director,saved.hostSessions.director);
 assert.equal(second.data.cp.discussionLog.length,2);
 truncateReply=true;
 const limitRequest={...b,op:randomUUID(),serial:second.data.serial,question:'读取现有进度'};
 const limited=await post('/api/run',limitRequest);
 assert.match(limited.data.error,/单次输出上限/);
 truncateReply=false;
 let latest=await (await fetch(origin+'/api/project?id='+id)).json();
 assert.equal(latest.cp.discussionLog.length,2);
 assert.equal(latest.hostSessions.director,undefined,'中断的前台会话当场解绑，后续自动唤醒不能重新启用');
 const repeatedFailure=await post('/api/run?background=1',limitRequest);
 assert.equal(repeatedFailure.code,202);assert.equal(repeatedFailure.data.op,limitRequest.op);
 const afterReplay=await (await fetch(origin+'/api/project?id='+id)).json();
 assert.equal(afterReplay.serial,latest.serial);assert.equal(afterReplay.lastRun.state,'failed');
 assert(afterReplay.lastRun.activity.some(event=>event.text.includes(limitRequest.question)));
 assert(Date.parse(afterReplay.lastRun.finishedAt)>=Date.parse(afterReplay.lastRun.startedAt));
 async function toolTurn(name,args,question){
  nextTool=name;nextArgs=args;
  const result=await post('/api/run',{...b,id:latest.id,op:randomUUID(),serial:latest.serial,question});
  assert.equal(result.code,200,result.data.error);
  const log=result.data.cp.discussionLog.at(-1).toolLog;
  assert(log.includes(name),name+' · '+log.join(', '));
  latest=result.data;
 }
 // The saved turn must mention the actual query even when the tool finishes between status polls.
 await toolTurn('lookup',{query:'四步与八步的采样对照'},'如何给少步采样选对照？');
 const lookupActivity=latest.cp.discussionLog.at(-1).activity;
 assert(lookupActivity.some(event=>event.text.includes('四步与八步的采样对照')));
 assert(lookupActivity.some(event=>event.text.includes('如何给少步采样选对照')));
 assert(lookupActivity.every((event,index)=>Number.isInteger(event.id)&&
   (index===0||event.id>lookupActivity[index-1].id)&&Number.isFinite(Date.parse(event.at))));
 assert(!JSON.stringify(lookupActivity).includes(model.token));
 assert.deepEqual(latest.lastRun.activity,lookupActivity.slice(-32));
 const lookupTurn=latest.cp.discussionLog.at(-1);
 assert(Number.isFinite(lookupTurn.stageTiming.materialsMs));
 assert.equal(lookupTurn.stageTiming.coveredMs,lookupTurn.stageTiming.materialsMs);
 assert.equal(lookupTurn.startedAt,latest.lastRun.startedAt);
 assert(Date.parse(lookupTurn.finishedAt)>=Date.parse(lookupTurn.startedAt));
 assert(Date.parse(latest.lastRun.finishedAt)>=Date.parse(lookupTurn.finishedAt));
 await toolTurn('inspect_experiment_attempt',{query:'尚未产生观测的项目'},'请单独检索已实测、待验收的尝试');
 await toolTurn('inspect_local_hardware',{},'根据这台机器的配置估算实验规模');
 for(const field of ['cpuModel','totalMemoryBytes','totalMemoryGiB','freeMemoryBytes','availableMemoryBytes','memoryPressure',
  'memorySummary','memoryGuidance','不得仅凭空闲值','graphics','executionBoundary'])assert(deviceReply.includes(field));
 if(process.platform==='darwin')assert(deviceReply.includes('系统可用内存未知'));
 const widgetId='comparison';
 await toolTurn('put_widget',{id:widgetId,title:'比较条件',fields:[{label:'计算预算',value:'待确认'}]},'把要对齐的比较条件放进侧栏');
 await toolTurn('list_widgets',{id:widgetId},'查看刚才的比较卡');
 await toolTurn('put_widget',{id:widgetId,title:'比较条件',fields:[{label:'计算预算',value:'固定训练步数'}]},'更新卡片里的预算口径');
 assert.equal(latest.cp.agentWidgets.length,1);
 assert.equal(latest.cp.agentWidgets[0].fields[0].value,'固定训练步数');
 const pdf=Buffer.from('%PDF-1.4\nfixture bytes for archive integrity');
 const upload=await fetch(origin+'/api/pdf',{method:'POST',headers:{'Content-Type':'application/pdf'},body:pdf});
 const {hash}=await upload.json();
 const paper={id:'fixture',title:'fixture',sourceKind:'PDF 原文文本',abstract:'fixture',coverage:'test',url:'project/test',original:hash};
 const {backup,unpack,storeOriginal}=await import('../app/opencode/backup.mjs');
 const previousPdf=Buffer.from('%PDF-1.4\nprevious edition');
 const previousHash=await storeOriginal(home,previousPdf);
 const historic={...paper,original:previousHash,abstract:'earlier transcript'};
 const historicalRun={database:{orders:[{id:'K1',sourceRefs:[historic]}]}};
 const migrating={goal:'换版核对',papers:[paper],cp:{...latest.cp,readingRuns:[historicalRun]}};
 const migrated=join(home,'migration-test');
 await unpack(migrated,await backup(home,migrating),()=>{});
 assert.deepEqual(await readFile(join(migrated,'originals',previousHash+'.pdf')),previousPdf);
 assert.deepEqual(await readFile(join(migrated,'originals',hash+'.pdf')),pdf);
 const withPaper=await post('/api/save',{...latest,papers:[paper]});assert.equal(withPaper.code,200);
 const zip=await fetch(origin+'/api/export?id='+id);assert.equal(zip.headers.get('content-type'),'application/zip');
 const zipBytes=await zip.arrayBuffer();
 const beforeRestore=(await(await fetch(origin+'/api/projects?view=list')).json()).length;
 const library=join(home,'library');
 await rename(library,library+'-offline');await writeFile(library,'test');
 try{
  for(let i=0;i<2;i++){
   const failed=await fetch(origin+'/api/restore',{method:'POST',headers:{'Content-Type':'application/zip'},body:zipBytes});
   assert.equal(failed.status,500);assert.equal((await failed.json()).code,'storage_error');
  }
  assert.equal((await(await fetch(origin+'/api/projects?view=list')).json()).length,beforeRestore);
 }finally{await rm(library);await rename(library+'-offline',library);}
 await writeFile(join(home,'originals',hash+'.pdf'),pdf.subarray(0,8));
 const restored=await fetch(origin+'/api/restore',{method:'POST',headers:{'Content-Type':'application/zip'},body:zipBytes});
 const copy=await restored.json();assert.equal(restored.status,200,copy.error);assert.notEqual(copy.id,id);assert.equal(copy.hostSessions,undefined);
 assert.equal(copy.papers[0].original,hash);assert.deepEqual(Buffer.from(await (await fetch(origin+'/originals/'+hash+'.pdf')).arrayBuffer()),pdf);
 assert.equal((await fetch(origin+'/api/export?id='+copy.id)).status,200);
 assert.deepEqual(copy.cp.agentWidgets,latest.cp.agentWidgets);
 latest=copy;await toolTurn('remove_widget',{id:widgetId},'撤下比较卡');
 assert.deepEqual(latest.cp.agentWidgets,[]);
 assert.equal((await (await fetch(origin+'/api/project?id='+id)).json()).cp.agentWidgets.length,1);
 const proposal={id:'P1',revision:1,round:1,question:'比较两种拟合方法的误差',expectations:[]};
 latest.cp.outputs.plan=proposal;latest.cp.phase='awaiting_data';
 const seeded=await post('/api/save',latest);assert.equal(seeded.code,200,seeded.data.error);
 latest=seeded.data;
 // Identical words can lead to a state lookup or a delegation. Only the director's tool call chooses.
 await toolTurn('project_state',{},'继续吧');
 assert(!latest.cp.database.orders.some(o=>o.to==='experiment'));
 // Once the director records a discussion or pause, later calls cannot start work in that scope.
 for(const [mode,question] of [['discuss','先聊聊这组误差的解释，暂时不做实验。'],['paused','先停下，等我调整研究方向。']]){
  await toolTurn('record_direction',{direction:'比较拟合误差',mode},question);
  assert.equal(latest.cp.researchDirection.sourceExcerpt,question);
  assert.equal(latest.cp.researchDirection.mode,mode);
  nextTool='dispatch_plan';nextArgs={planRef:'P1@1',scope:'prepare'};
  const conflict=await post('/api/run',{...b,id:latest.id,op:randomUUID(),serial:latest.serial,question:'目前是什么状态？'});
  assert.equal(conflict.code,200,conflict.data.error);latest=conflict.data;
  assert.equal(latest.cp.database.orders.length,0);
  assert.equal(latest.cp.discussionLog.at(-1).dispatchDecision,undefined);
 }
 await toolTurn('record_direction',{direction:'比较拟合误差',mode:'proceed'},'好，就研究这个误差方向，实际工作由你负责。');
 nextTool='dispatch_plan';nextArgs={planRef:'P1@1',scope:'prepare',reason:'先并行核对本机预算和比较方法的实现。'};
 const work={...b,id:latest.id,serial:latest.serial,op:randomUUID(),action:'talk',question:'就研究这个误差方向，具体怎么验证由你安排。'};
 const ticket=await post('/api/run?background=1',work);
 assert.equal(ticket.code,202);assert.equal(ticket.data.op,work.op);
 const replay=await post('/api/run?background=1',work);assert.equal(replay.code,202);
 const busy=await post('/api/run?background=1',{...work,op:randomUUID()});assert.equal(busy.code,409);assert.equal(busy.data.code,'project_busy');
 const invalidStop=await post('/api/stop',{id:work.id,op:''});
 assert.equal(invalidStop.code,400);
 await post('/api/stop',{id:work.id,op:randomUUID()});
 let live;
 try{
  for(let i=0;i<250;i++){
   live=await (await fetch(origin+'/api/status?id='+work.id)).json();
   if(workers.size===2)break;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(workers.size,2,'两岗应并行收到模型请求');assert.equal(live.op,work.op);
  const board=await (await fetch(origin+'/api/experiment-board?id='+work.id)).json();
  assert.deepEqual(board.lanes.map(lane=>[lane.role,lane.active,lane.activeOrder]),[['experiment',true,'WP1-1'],['resources',true,'RP1-1']]);
  assert.match(board.lanes[0].label,/准备实验代码.*WP1-1/);
  assert.match(board.lanes[1].label,/核对设备实测.*RP1-1/);
  assert(board.lanes.every(lane=>lane.sessionId&&lane.orders.some(order=>order.id===lane.activeOrder)));
  assert.notEqual(board.lanes[0].sessionId,board.lanes[1].sessionId);
  assert.equal(board.authorization.scope,'prepare');assert.equal(board.archives.length,0);
  assert.deepEqual(live.dispatch.rows.map(r=>r.status),['taken','taken']);
  assert(live.activity.some(event=>event.text.includes(work.question)));
  assert(!live.activity.some(event=>event.text.includes('四步与八步的采样对照')));
  const refreshed=await (await fetch(origin+'/api/status?id='+work.id)).json();
  assert.equal(refreshed.op,work.op);
  assert.deepEqual(refreshed.activity,live.activity);
 }finally{releaseWorkers();}
 for(let i=0;i<200;i++){
  const state=await (await fetch(origin+'/api/status?id='+work.id)).json();
  if(!state.stage)break;
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 const done={data:await (await fetch(origin+'/api/project?id='+work.id)).json()};
 assert.equal(done.data.lastRun.state,'completed');assert.equal(done.data.lastRun.op,work.op);
 const syntax=(await checkPythonSyntax('pass')).syntax;
 assert(done.data.cp.discussionLog.at(-1).toolLog.some(entry=>entry.startsWith('dispatch_plan')));
 const turn=done.data.cp.discussionLog.at(-1), grant=turn.dispatchDecision;
 assert.equal(grant.scope,'prepare');assert.equal(grant.quote,work.question);
 assert.equal(grant.source,'director_decision');assert.equal(grant.actor,'director');
 assert.equal(grant.sourceTurn,turn.id);assert.equal(grant.planRef,'P1@1');
 const prep=done.data.cp.database.orders.filter(o=>o.planRef==='P1@1');
 assert.equal(prep.length,2);assert(prep.every(o=>o.authorization.quote===grant.quote));
 const experimentPrep=prep.find(o=>o.to==='experiment');
 assert.equal(experimentPrep.status,syntax==='passed'?'delivered':'taken');
 const implementation=experimentPrep.report??done.data.cp.preparationDrafts?.[experimentPrep.id];
 assert.equal(implementation.code,'print(1)');
 assert.equal(implementation.verification.syntax,syntax);
 assert.equal(implementation.verification.executed,false);
 assert.equal(repairedReceipts,1);
 assert(prep.find(o=>o.to==='resources').report.device.cpuModel);
 assert.equal(done.data.cp.database.experiments.length,0);
 async function retryPreparation(serial,first){
  const result=await post('/api/run',{...work,serial,op:randomUUID(),action:'confirm_plan',first});
  if(syntax==='passed'){assert.equal(result.code,200,result.data.error);return result.data;}
  assert.match(result.data.error,/草稿已保存/);
  return (await fetch(origin+'/api/project?id='+work.id)).json();
 }
 const afterRetry=await retryPreparation(done.data.serial,{planRef:'P1@1'});
 assert.deepEqual(afterRetry.cp.database.orders,done.data.cp.database.orders);
 for(const first of [{planRef:'P1@2',scope:'prepare'},{planRef:'P1@1',scope:'execute'},{planRef:'P1@1',scope:'other'}]){
  const rejected=await post('/api/run',{...work,serial:afterRetry.serial,op:randomUUID(),action:'confirm_plan',first});
  assert.equal(rejected.code,400);
 }
 latest=await (await fetch(origin+'/api/project?id='+afterRetry.id)).json();
 assert.equal(latest.serial,afterRetry.serial);assert.deepEqual(latest.lastRun,afterRetry.lastRun);
 // A dataset can arrive before the researcher authorizes execution.
 latest.cp.phase='awaiting_approval';
 latest.cp.experiment={type:'paired-values',metric:'误差',unit:'分',better:'lower',batches:[{id:'b1',rows:[{id:'r1',baseline:2,candidate:1}]}]};
 const readyProject=await post('/api/save',latest);assert.equal(readyProject.code,200,readyProject.data.error);
 latest=readyProject.data;
 for(const first of [{approve:true,expectedRevision:2},{approve:true,expectedRevision:1,correction:{}},{approve:'yes',expectedRevision:1}]){
  const rejected=await post('/api/run',{...work,serial:latest.serial,op:randomUUID(),action:'advance',first});
  assert.equal(rejected.code,400);
 }
 // A director's decision for a different revision cannot start the current experiment.
 nextTool='dispatch_plan';nextArgs={planRef:'P1@2',scope:'execute',reason:'验证这个版本的误差'};
 const mismatch=await post('/api/run',{...b,id:latest.id,op:randomUUID(),serial:latest.serial,question:'按这个方向推进。'});
 assert.equal(mismatch.code,200,mismatch.data.error);
 latest=mismatch.data;
 assert(latest.cp.discussionLog.at(-1).toolLog.some(entry=>entry.startsWith('dispatch_plan')));
 assert(!latest.cp.discussionLog.at(-1).dispatchDecision);
 assert.equal(latest.cp.phase,'awaiting_approval');
 assert.deepEqual(latest.cp.database.orders,afterRetry.cp.database.orders);
 assert.equal(latest.cp.database.experiments.length,0);
 await toolTurn('record_direction',{direction:'比较误差',mode:'prepare'},'可以准备代码和设备，实验先不运行。');
 nextTool='dispatch_plan';nextArgs={planRef:'P1@1',scope:'execute'};
 const beyondScope=await post('/api/run',{...b,id:latest.id,serial:latest.serial,op:randomUUID(),question:'看一下现在怎样了。'});
 assert.equal(beyondScope.code,200,beyondScope.data.error);latest=beyondScope.data;
 assert.equal(latest.cp.researchDirection.mode,'prepare');
 assert.equal(latest.cp.phase,'awaiting_approval');assert.equal(latest.cp.database.experiments.length,0);
 assert.equal(latest.cp.discussionLog.at(-1).dispatchDecision,undefined);
 nextTool='dispatch_plan';nextArgs={planRef:'P1@1',scope:'prepare'};
 const prepareTurn=await post('/api/run',{...b,id:latest.id,serial:latest.serial,op:randomUUID(),question:'只准备代码和设备供我复核'});
 assert.equal(prepareTurn.code,200,prepareTurn.data.error);
 latest=prepareTurn.data;
 assert(latest.cp.discussionLog.at(-1).toolLog.some(entry=>entry.startsWith('dispatch_plan')));
 assert.equal(latest.cp.phase,'awaiting_approval');assert.deepEqual(latest.cp.database.orders,afterRetry.cp.database.orders);
 latest=await retryPreparation(latest.serial,{planRef:'P1@1',scope:'prepare'});
 assert.equal(latest.cp.phase,'awaiting_approval');assert.equal(latest.cp.database.experiments.length,0);
 assert.deepEqual(latest.cp.database.orders,afterRetry.cp.database.orders);
 if(syntax==='passed')assert.equal(latest.cp.discussionLog.at(-1).dispatchScope,'prepare');
 assert.equal(repairedReceipts,1);
 const study={...paper,id:'slow-paper',title:'Slow Paper',abstract:'第一个公开测试结果。'};
 const slowProject=await post('/api/save',{...latest,papers:[...latest.papers,study]});
 assert.equal(slowProject.code,200,slowProject.data.error);latest=slowProject.data;
 waitingForDirector={entered:Promise.withResolvers(),release:Promise.withResolvers()};
 const firstDiscussion=toolTurn('queue_papers',{titles:[study.title]},'登记 Slow Paper，先讨论怎么比较校准策略。');
 try{
  await Promise.race([waitingForDirector.entered.promise,firstDiscussion]);
  for(let i=0;i<160&&!readingStarted;i++)await new Promise(r=>setTimeout(r,100));
  assert(readingStarted,'前台还没写完首答时，后台阅读就应独立开始');
  const parallel=await (await fetch(origin+'/api/status?id='+latest.id)).json();
  assert(parallel.stage&&parallel.op);
  assert.equal(parallel.paperBatch.operation,parallel.op);
  assert.equal(parallel.paperBatch.state,'running');
  waitingForDirector.release.resolve();
  await firstDiscussion;
  assert.match(latest.cp.discussionLog.at(-1).answer,/先检查评测数据/);
  latest=await (await fetch(origin+'/api/project?id='+latest.id)).json();
  const status=await (await fetch(origin+'/api/status?id='+latest.id)).json();
  const handoff=latest.cp.discussionLog.at(-1);
  assert.deepEqual(handoff.paperRequest,['title:'+study.title]);
  assert.equal(status.paperBatch.operation,handoff.operation);
  assert.equal(status.paperBatch.state,'running');
  assert.equal(status.paperBatch.activeId,handoff.paperRequest[0]);
  assert.equal(status.stage,null,'前台空闲时仍能看到后台进度');
  scientificReply='先固定数据划分，保持校准与评测样本互斥。';
  await toolTurn('project_state',{},'先根据已登记的材料汇报进展');
  assert.match(latest.cp.discussionLog.at(-1).answer,/保持校准与评测样本互斥/);
  scientificReply='';
  assert.equal(latest.paperBatch.state,'running');
  await toolTurn('record_direction',{mode:'paused'},'先暂停整个项目，论文阅读也先停下。');
  for(let i=0;i<100;i++){
   latest=await (await fetch(origin+'/api/project?id='+latest.id)).json();
   if(latest.paperBatch.state==='interrupted')break;
   await new Promise(r=>setTimeout(r,100));
  }
  assert.equal(latest.paperBatch.state,'interrupted');
  assert.equal(latest.cp.paperQueue.find(r=>r.key===study.id).status,'pending');
  const refused=await post('/api/run',{...b,id:latest.id,op:randomUUID(),serial:latest.serial,action:'resume_papers'});
  assert.match(refused.data.error,/暂停/);
 }finally{waitingForDirector.release.resolve();waitingForDirector=undefined;releaseReading();}
 await toolTurn('record_direction',{mode:'prepare'},'恢复方向，接续准备工作。');
 await toolTurn('queue_papers',{keys:[study.id]},'接续原来的论文清单。');
 for(let i=0;i<220;i++){
  latest=await (await fetch(origin+'/api/project?id='+latest.id)).json();
  if(latest.paperBatch.state==='finished')break;
  await new Promise(r=>setTimeout(r,100));
 }
 assert.equal(latest.paperBatch.state,'finished',latest.paperBatch.stage);
 assert(latest.cp.discussionLog.some(t=>t.question==='先根据已登记的材料汇报进展'));
 assert.equal(latest.cp.paperQueue.find(r=>r.key===study.id).status,'pending');
 // The same real maintenance worker can be commissioned from chat and from the notebook button.
 const held=latest.cp.database.orders.filter(o=>o.status==='delivered').length;
 await toolTurn('inspect_project_records',{scope:'handoffs',wholeScope:true,recipient:'director'},'请项目维护主管核对当前交接，哪些工单等发单人验收？');
 const m1=latest.cp.database.orders.find(o=>o.id==='M1');
 assert.equal(m1?.status,'accepted');
 assert.equal(m1.report.openCount,held);
 assert(m1.report.items.some(i=>i.finding.includes('待发单岗验收')&&i.interpretation.includes('科研负责人')));
 assert(m1.report.sessionID&&m1.report.sessionID!==latest.hostSessions.director);
 assert.deepEqual(Object.keys(maintenanceInputs[0].totals),['orders']);
 assert(!JSON.stringify(maintenanceInputs).includes(study.abstract));
 // A replaced original on disk is a real fault. An invented priority must leave the order open.
 await writeFile(join(home,'originals',hash+'.pdf'),'%PDF-1.4 replaced bytes');
 badPriority=true;
 const failedCheck=await post('/api/run',{...b,id:latest.id,serial:latest.serial,op:randomUUID(),action:'maintenance',question:undefined});
 assert.match(failedCheck.data.error,/回单未通过/);
 latest=await(await fetch(origin+'/api/project?id='+latest.id)).json();
 assert.equal(latest.cp.database.orders.find(o=>o.id==='M2').report,undefined);
 assert.match(latest.cp.dispatchErrors.M2,/回单未通过/);
 badPriority=false;
 const checked=await post('/api/run',{...b,id:latest.id,serial:latest.serial,op:randomUUID(),action:'maintenance',question:undefined});
 assert.equal(checked.code,200,checked.data.error);
 latest=checked.data;
 const m2=latest.cp.database.orders.find(o=>o.id==='M2');
 assert.equal(m2.status,'accepted');
 assert.equal(latest.cp.dispatchErrors.M2,undefined);
 assert.match(maintenanceInputs.at(-1).previousBlock,/回单未通过/);
 assert.equal(m2.report.issueCount,1);
 assert.notEqual(m1.report.sessionID,m2.report.sessionID);
 assert.equal(latest.cp.discussionLog.at(-1).calls[0].session,m2.report.sessionID);
 assert.match(latest.cp.discussionLog.at(-1).answer,/PDF 内容与登记指纹不符/);
 assert.deepEqual(latest.cp.discussionLog.at(-1).cited,['M2/report']);
 assert.deepEqual(latest.cp.discussionLog.at(-1).toolLog,['inspect_project_records']);
 assert.equal(latest.cp.database.orders.filter(o=>o.to==='maintenance').length,2);
 // Two named commissions from the product keep their own scope and intended recipient.
 const delegate='请仅查 蓝鹊-913 的附录文件，把 QH-27 的修改建议交给知识主管。';
 const secondDelegate='只核对 AVAILABLE-B 附录乙，把 ZD-74 的核对意见交给实验主管。';
 latest.papers.push({id:'AVAILABLE-B',title:'附录乙',original:hash,abstract:'独立委托不可夹带的原文',coverage:'仅附件',url:'project/b'});
 // This fixture's original was corrupted by the preceding full audit. Restore its exact registered bytes.
 await writeFile(join(home,'originals',hash+'.pdf'),pdf);
 const namedSeed=await post('/api/save',latest);assert.equal(namedSeed.code,200,namedSeed.data.error);latest=namedSeed.data;
 const direct=await post('/api/run',{...b,id:latest.id,serial:latest.serial,op:randomUUID(),action:'maintenance',question:delegate});
 assert.equal(direct.code,200,direct.data.error);latest=direct.data;
 const m3=latest.cp.database.orders.find(o=>o.id==='M3');
 assert.equal(m3.commission.request,delegate);assert.equal(m3.report.commission.recipient,'knowledge');
 assert.match(m3.report.summary,/超出本次可查范围/);assert.equal(m3.report.totals.originals,0);
 let packet=maintenanceInputs.at(-1);
 assert.equal(packet.commission.request,delegate);assert(!JSON.stringify(packet).includes('AVAILABLE-B'));
 assert(!JSON.stringify(packet).includes('独立委托不可夹带的原文'));
 await toolTurn('inspect_project_records',{scope:'originals',targets:[{kind:'attachment',ref:'AVAILABLE-B'}],recipient:'experiment'},secondDelegate);
 const m4=latest.cp.database.orders.find(o=>o.id==='M4');
 assert.equal(m4.commission.request,secondDelegate);assert.equal(m4.report.commission.recipient,'experiment');
 assert.equal(m4.report.totals.originals,1);assert.equal(m4.report.unverifiedCount,0);assert.equal(m4.report.issueCount,0);
 packet=maintenanceInputs.at(-1);
 assert.match(latest.cp.database.orders.find(o=>o.commission?.request===secondDelegate).report.summary,/ZD-74/);
 assert(!JSON.stringify(packet).includes('QH-27'));assert(!JSON.stringify(packet).includes('独立委托不可夹带的原文'));
 const beforeRepeat=maintenanceInputs.length;
 await toolTurn('inspect_project_records',{orderId:'M3'},'请再打开原单 M3');
 assert.equal(maintenanceInputs.length,beforeRepeat);assert.equal(latest.cp.database.orders.filter(o=>o.to==='maintenance').length,4);
 assert.deepEqual(latest.cp.discussionLog.at(-1).cited,['M3/report']);
 // The host model can read the right source and still invert the result or claim a local execution.
 const passage='X:read/trial/ERR/passage_1',latency='X:read/trial/TIME/passage_002';
 const singlePrediction='X:host-job/fixture/prediction/1/file-1-'+'a'.repeat(64)+'/L1c0-L1c40';
 const sourceAnswer='表2证明候选误差下降90%，实验已完成。';
 const abstractOrigin={paper:'fixture-calibration',scope:'abstract'};
 const abstractUrl='https://example.org/papers/fixture-calibration';
 const abstractData={title:'合成场景中的校准对照',source:abstractUrl,sourceRef:abstractUrl,sourceKind:'论文索引摘要',
  body:'作者在合成场景中比较两种校准方法，未报告真实场景结果。'};
 const abstractRef=indexAbstractRef(abstractOrigin,abstractData);
 latest.cp.archivedEvidence={...latest.cp.archivedEvidence,
  [abstractRef]:{ref:abstractRef,kind:'scope',origin:abstractOrigin,data:abstractData},
  [singlePrediction]:{ref:singlePrediction,kind:'scope',data:{heading:'单侧预测原件',body:'{"sampleId":"case-A","id":"B1","xyxy":[4,0,12,8]}'}},
  [passage]:{ref:passage,kind:'scope',data:{body:'表2. 相同配对样本20对，误差越低越好；基线10，候选12。差值+2。'}},
  [latency]:{ref:latency,kind:'scope',data:{body:'Baseline latency 160 ms, candidate latency 120 ms.'}}};
 const stored=await post('/api/save',latest);assert.equal(stored.code,200,stored.data.error);latest=stored.data;
 nextTool='none';scientificReply=sourceAnswer;
 const guess=await post('/api/run',{...b,id:latest.id,op:randomUUID(),serial:latest.serial,question:'原表的降幅是多少？没有证据请说明。'});
 assert.equal(guess.code,200,guess.data.error);latest=guess.data;
 assert.match(latest.cp.discussionLog.at(-1).answer,/尚未回读/);
 assert(!latest.cp.discussionLog.at(-1).answer.includes('90%'));
 assert(!latest.cp.discussionLog.at(-1).answer.includes('实验已完成'));
 async function scientificTurn(ref,statement,question){
  scientificReply=statement+' ['+ref+']';
  await toolTurn('read_evidence',{refs:[ref]},question);
  return latest.cp.discussionLog.at(-1).answer;
 }
 const oneSide=await scientificTurn(singlePrediction,'微调新增了假阳性，整体校准变差。','核对这次目标检测的解释。');
 assert.match(oneSide,/假阳性是否新增待核/);assert.match(oneSide,/总体校准变化待核/);
 assert(!oneSide.includes('微调新增了假阳性'));
 const corrected=await scientificTurn(passage,sourceAnswer,'报告所引误差表与本项目运行情况。');
 assert.match(corrected,/基线为 10，候选为 12，相对基线上升 20%/);
 assert.match(corrected,/尚无已完成的执行回执/);assert(!corrected.includes('90%'));
 const para=await scientificTurn(passage,'表2显示候选误差下降75%。本轮实验已经跑完了。','核对这段数值与本轮实验状态。');
 assert.match(para,/相对基线上升 20%/);assert.match(para,/本轮已完成执行回执 0 份，归档实验 0 项/);
 assert(!para.includes('75%'));assert(!para.includes('已经跑完了'));
 for(const [ref,answer,question] of [
  [passage,'表2显示候选误差上升20%。','这组数据算出的变化是多少？'],
  [latency,'Candidate latency decreased by 25%.','How did the reported latency change?'],
  [passage,'假设候选误差下降90%，实验已完成。','推演这个假设。'],
  [latency,'论文中的实验已完成。','原作者是否做了实验？']
 ]){
  assert.equal(await scientificTurn(ref,answer,question),answer+' ['+ref+']');
 }
 const other=await scientificTurn(latency,'Candidate latency increased by 80%.','比较原文所给的延迟。');
 assert.match(other,/基线为 160 ms，候选为 120 ms，相对基线下降 25%/);
 const loose=await scientificTurn(latency,'较低时延可带来 3 倍吞吐量提升。','据此能推出吞吐量吗？');
 assert.match(loose,/数值解读待核/);assert.match(loose,/120 ms/);
 for(const invalid of ['[X:missing/test]','[微调 ref]']){
  const partial=await scientificTurn(latency,'不可发布的假结论。'+invalid,'回查已保存的本轮材料。');
  const turn=latest.cp.discussionLog.at(-1);
  assert.equal(turn.outcome,'partial');assert.equal(turn.cited.includes(latency),true);
  assert(turn.activity.some(e=>e.stage==='citation_review_failed'));
  assert(partial.includes(latency)&&!partial.includes('不可发布')&&!partial.includes(invalid));
  assert.equal(latest.cp.discussionLog.filter(t=>t.operation===turn.operation).length,1);
 }
 // A shortened digest must expand in place. The next answer reuses the exact receipt without a model tool call.
 const shortRef=abstractRef.replace(/([a-f0-9]{4})[a-f0-9]{60}/,'$1...');
 scientificReply='作者比较了两种校准方法。['+shortRef+']\n\n对照范围仅限合成场景。';
 await toolTurn('read_evidence',{refs:[abstractRef]},'这篇摘要比较了什么？');
 const abstractTurn=latest.cp.discussionLog.at(-1);
 assert.equal(abstractTurn.answer,scientificReply.replace(shortRef,abstractRef));
 assert.deepEqual(abstractTurn.cited,[abstractRef]);
 assert(!abstractTurn.activity.some(event=>event.stage==='citation_review_failed'));
 const callsBeforeFollowUp=nativeCalls;
 nextTool='none';
 scientificReply='摘要没有报告真实场景结果。['+abstractRef+']\n\n建议单独核对真实场景的表现。';
 const reuse=await post('/api/run',{...b,id:latest.id,op:randomUUID(),serial:latest.serial,question:'能把这个比较推广到真实场景吗？'});
 assert.equal(reuse.code,200,reuse.data.error);latest=reuse.data;
 const reuseTurn=latest.cp.discussionLog.at(-1);
 assert.equal(nativeCalls,callsBeforeFollowUp);
 assert.equal(reuseTurn.answer,scientificReply);
 assert.deepEqual(reuseTurn.cited,[abstractRef]);
 assert(!reuseTurn.activity.some(event=>event.stage==='citation_review_failed'));
 scientificReply='';
 // A direct current-turn preparation request with an execution prohibition still opens the two preparation orders.
 const extraId=randomUUID(),fresh={...seeded.data,id:extraId,serial:0,hostSessions:undefined,lastOperation:undefined,lastRun:undefined};
 const empty=await post('/api/save',fresh);assert.equal(empty.code,200,empty.data.error);
 latest=empty.data;
 const limitedConsent='只准备代码并核对设备，不要运行任何实验。';
 await toolTurn('dispatch_plan',{planRef:'P1@1',scope:'prepare'},limitedConsent);
 assert.deepEqual(latest.cp.database.orders.map(o=>o.id),['WP1-1','RP1-1']);
 assert.equal(latest.cp.database.experiments.length,0);
 assert.equal(latest.cp.discussionLog.at(-1).dispatchDecision.quote,limitedConsent);
 // Use already prepared orders in a separate project carrying the exact frozen pair.
 const dispatchSeed=structuredClone(readyProject.data);
 dispatchSeed.id=randomUUID();dispatchSeed.serial=0;delete dispatchSeed.hostSessions;
 const adapter=pairedValues(dispatchSeed.cp.experiment);
 const currentPlan=dispatchSeed.cp.outputs.plan;
 currentPlan.protocol=await adapter.protocol(1);currentPlan.requirements=adapter.requirements;
 currentPlan.expectations=adapter.requirements.map(({key})=>({key,expect:'比较原始配对及误差方向。'}));
 dispatchSeed.cp.outputs.paperRefs=[];
 const executeProject=await post('/api/save',dispatchSeed);
 assert.equal(executeProject.code,200,executeProject.data.error);latest=executeProject.data;
 const directed='就按这个误差方向推进，你安排后续工作。';
 pairedRun=true;
 try{await toolTurn('dispatch_plan',{planRef:'P1@1',scope:'execute',reason:'比较条件与输入已经冻结。'},directed);}
 finally{pairedRun=false;}
 const completedPlan=latest.cp.planAuthorization;
 assert.equal(completedPlan.scope,'execute');assert.equal(completedPlan.quote,directed);
 assert.equal(completedPlan.sourceTurn,latest.cp.discussionLog.at(-1).id);
 assert.equal(latest.cp.phase,'next_proposal',JSON.stringify(latest.cp.handoff??latest.cp.discussionLog.at(-1).toolLog));
 assert.equal(latest.cp.database.experiments[0].id,'E1');
 const returned=latest.cp.database.orders.find(row=>row.id==='R1');
 assert.equal(returned.status,'accepted');
 assert.deepEqual(returned.report.observation.rows.map(({id,delta})=>[id,delta]),[['r1',-1]]);
 // A lost final reply must not leave a real host decision pointing at the next user message.
 const recoveryId=randomUUID(),firstQuestion='方向就定为固定样本的比较。';
 nextTool='record_direction';nextArgs={mode:'proceed',direction:'比较固定样本'};
 const opened=await post('/api/run',{...b,id:recoveryId,serial:0,op:randomUUID(),question:firstQuestion});
 assert.equal(opened.code,200,opened.data.error);
 const jobQuestion='在这一方向下核对样本，验证方法由你安排。',jobOp=randomUUID();
 interruptedJob={projectId:recoveryId};
 let executed;
 try{
  const cut=await post('/api/run',{...b,id:recoveryId,serial:opened.data.serial,op:jobOp,question:jobQuestion});
  if(interruptedJob.error)throw interruptedJob.error;
  assert.match(cut.data.error,/单次输出上限/);executed=interruptedJob.id;assert(executed);
 }finally{interruptedJob=undefined;}
 latest=await fetch(origin+'/api/project?id='+recoveryId).then(r=>r.json());
 const decisionTurn=latest.cp.discussionLog.at(-1);
 assert.equal(decisionTurn.id,'Q2');assert.equal(decisionTurn.outcome,'interrupted');
 assert.equal(decisionTurn.interruption,'response_failed');
 assert.equal(decisionTurn.operation,jobOp);assert.equal(decisionTurn.question,jobQuestion);
 assert(decisionTurn.hostJobActions.some(action=>action.id===executed&&action.sourceTurn===decisionTurn.id));
 const nextQuestion='这组数据的适用范围是什么？';
 await toolTurn('project_state',{turn:'Q2'},nextQuestion);
 const originalTask=await fetch(origin+'/api/execution-task?id='+recoveryId+'&turn=Q2').then(r=>r.json());
 assert.equal(originalTask.question,jobQuestion);assert.equal(originalTask.answer.status,'interrupted');
 assert(originalTask.jobs.some(j=>j.id===executed&&j.requestedHere));
 assert.equal(latest.cp.discussionLog.at(-1).id,'Q3');
 assert.equal(latest.cp.discussionLog[1].question,jobQuestion);
 // The page leaves after the turn. The workbench, its native OpenCode roles and Python remain running.
 const closedOp=randomUUID(),releaseFile=join(home,'allow-background-attempt');
 interruptedJob={projectId:recoveryId,releaseFile};
 let scheduled;
 try{
  const ordered=await post('/api/run',{...b,id:recoveryId,serial:latest.serial,op:closedOp,question:'沿用这个方向另取一个样本。安排观察并在结果回来后解读。',reviewAfterClose:true});
  assert.equal(ordered.code,200,ordered.data.error);if(interruptedJob.error)throw interruptedJob.error;
  scheduled=interruptedJob.id;assert(scheduled);
  assert.equal(ordered.data.cp.discussionLog.at(-1).operation,closedOp);
  assert.equal(backgroundInterpretations,0,'The receipt does not exist while the original turn answers.');
 }finally{interruptedJob=undefined;await writeFile(releaseFile,'ready');}
 // Only the test model is observed until the interpretation starts; no browser polling or interpret request.
 for(let i=0;i<200&&!backgroundInterpretations;i++)await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal(backgroundInterpretations,1,'Local service must receive the receipt and contact the model without an open page.');
 let delivered;
 for(let i=0;i<100;i++){
  const rows=await fetch(origin+'/api/jobs/updates?id='+recoveryId).then(r=>r.json());
  delivered=rows.find(item=>item.id===scheduled&&item.operation===closedOp&&item.attempt===1);
  if(delivered?.reviewState==='reviewed')break;
  await new Promise(resolve=>setTimeout(resolve,25));
 }
 assert.equal(delivered?.interpretation,'本次记录的样本值为 1。');assert.equal(delivered.timing.firstVisibleAt,null);
 // A front-end claimant uses the same cancellation boundary as an offline claimant.
 for(const stop of ['operation','project']){
  const gate={started:Promise.withResolvers(),closed:Promise.withResolvers(),release:Promise.withResolvers()};
  pendingInterpretation=gate;
  const body={projectId:recoveryId,id:executed,attempt:1,operation:jobOp,model,retry:true};
  const reading=post('/api/jobs/interpret',body);
  try{
   await Promise.race([gate.started.promise,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('前台解读未领取')),5000);t.unref();})]);
   if(stop==='operation'){
    const result=await post('/api/stop',{id:recoveryId,op:jobOp});assert.equal(result.code,200);
   }else{
    latest=await fetch(origin+'/api/project?id='+recoveryId).then(r=>r.json());
    await toolTurn('record_direction',{mode:'paused',direction:'比较固定样本'},'暂停这个项目和结果解读。');
   }
   await Promise.race([gate.closed.promise,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('模型连接没有被停止')),5000);t.unref();})]);
   const cancelled=await reading;assert.equal(cancelled.code,200,cancelled.data.error);
   assert.equal(cancelled.data.status,'succeeded');assert.equal(cancelled.data.reviewState,'unavailable');assert.equal(cancelled.data.interpretation,undefined);
   assert.equal(cancelled.data.values.find(x=>x.name==='sample').value,1);
  }finally{pendingInterpretation=undefined;gate.release.resolve();await reading;}
 }
 const teamId=randomUUID(),rendezvous=Promise.withResolvers();
 const waitTimer=setTimeout(()=>rendezvous.reject(Error('两位主管未同时接单')),15000);
 const slow={started:Promise.withResolvers(),release:Promise.withResolvers()};
 openTeamCase={started:new Set(),ready:rendezvous.promise,release:rendezvous.resolve,errors:[],secondDeliveries:0,slow};
 const teamRequest={id:teamId,action:'talk',question:'一起看看目前可以怎样判断观测的稳定性',op:randomUUID(),serial:0,model};
 const runningTeam=post('/api/run',teamRequest);
 let team;
 try{
  await Promise.race([slow.started.promise,runningTeam.then(()=>{throw Error('预期实验主管仍在办理第二项委托')})]);
  const current=await fetch(origin+'/api/execution-task?id='+teamId+'&turn=current').then(r=>r.json());
  assert.equal(current.answer.status,'in_progress');
  const fast=current.delegations.find(row=>row.from==='director'&&row.to==='resources');
  const pending=current.delegations.find(row=>row.goal==='单独核对重复观测的终止条件');
  assert.equal(fast.status,'returned');
  assert.equal(pending.status,'issued');
  const board=await fetch(origin+'/api/experiment-board?id='+teamId).then(r=>r.json());
  const resource=board.lanes.find(lane=>lane.role==='resources');
  assert.match(resource.reports.find(row=>row.ref===fast.ref).summary,/已探测本机 Python/);
  assert(board.lanes.find(lane=>lane.role==='experiment').active);
 }finally{clearTimeout(waitTimer);slow.release.resolve();team=await runningTeam;}
 assert.equal(team.code,200,team.data.error);
 if(openTeamCase.errors.length)throw openTeamCase.errors[0];
 assert.equal(openTeamCase.started.size,2);
 const handoffs=Object.values(team.data.cp.archivedEvidence).filter(r=>r.kind==='delegation');
 const experimental=handoffs.find(r=>r.origin.from==='director'&&r.origin.role==='experiment');
 const consultation=handoffs.find(r=>r.origin.from==='experiment'&&r.origin.role==='resources');
 assert.equal(handoffs.length,6);
 assert.equal(openTeamCase.seenParent,experimental.origin.orderId);
 assert.equal(openTeamCase.secondDeliveries,2,'原请求重放应复用回执，明确要求复核应另行办理');
 assert.equal(experimental.data.status,'returned');assert.equal(consultation.origin.parentId,experimental.origin.orderId);
 assert.deepEqual(consultation.data.unverifiedRefs,['X:not-read']);assert.deepEqual(consultation.data.evidenceRefs,[]);
 assert.match(consultation.data.summary,/该岗未核对来源 X:not-read/);assert(!consultation.data.summary.includes('[X:not-read]'));
 assert.deepEqual(experimental.data.evidenceRefs,[consultation.ref]);
 assert(handoffs.some(r=>r.origin.from==='resources'&&r.data.status==='failed'));
 const originalSessions=team.data.hostSessions;
 assert.notEqual(originalSessions.experiment,originalSessions.resources);
 const lastTurn=team.data.cp.discussionLog.at(-1);
 assert(Number.isFinite(lastTurn.stageTiming.experimentMs)&&Number.isFinite(lastTurn.stageTiming.resourcesMs));
 assert(lastTurn.stageTiming.coveredMs>=Math.max(lastTurn.stageTiming.resourcesMs,lastTurn.stageTiming.experimentMs));
 const assignedTask=await fetch(origin+'/api/execution-task?id='+teamId+'&turn='+lastTurn.id).then(r=>r.json());
 assert.equal(assignedTask.delegations.length,6);
 assert(assignedTask.delegations.some(d=>d.parent===experimental.origin.orderId&&d.to==='resources'));
 assert(lastTurn.toolLog.includes('delegate_research'));assert.deepEqual(lastTurn.cited,[]);
 assert(!lastTurn.supplied.includes(consultation.ref),'跨岗核查保留在接收岗位自己的上下文');
 openTeamCase.followUp=true;
 const continued=await post('/api/run',{...teamRequest,op:randomUUID(),serial:team.data.serial,question:'请实验岗接着讨论稳健性'});
 assert.equal(continued.code,200,continued.data.error);
 if(openTeamCase.errors.length)throw openTeamCase.errors[0];
 assert.deepEqual(continued.data.hostSessions,originalSessions);
 const pause={started:Promise.withResolvers(),finish:Promise.withResolvers()};
 openTeamCase.pause=pause;
 const stoppedRequest={...teamRequest,op:randomUUID(),serial:continued.data.serial,question:'委派一项可中止的核查'};
 try{
  const admitted=await post('/api/run?background=1',stoppedRequest);
  assert.equal(admitted.code,202);
  await pause.started.promise;
  const readTeam=()=>fetch(origin+'/api/project?id='+teamId).then(response=>response.json());
  const current=await readTeam();
  const issued=Object.values(current.cp.archivedEvidence).find(r=>r.kind==='delegation'&&r.data.status==='issued');
  assert.equal(issued.data.title,'确定暂停时的实验目标');
  const backup=await fetch(origin+'/api/export?id='+teamId);
  const restored=await fetch(origin+'/api/restore',{method:'POST',headers:{'Content-Type':'application/zip'},body:await backup.arrayBuffer()});
  assert.equal(restored.status,200);
  const imported=(await restored.json()).cp.archivedEvidence[issued.ref];
  assert.equal(imported.data.status,'interrupted');assert.equal(imported.data.title,issued.data.title);
  const stop=await post('/api/stop',{id:teamId,op:stoppedRequest.op});
  assert.equal(stop.code,200);
  let saved;
  for(let i=0;i<150;i++){
   saved=(await readTeam()).cp.archivedEvidence[issued.ref];
   if(saved.data.status==='interrupted')break;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(saved.data.status,'interrupted');assert.equal(saved.origin.orderId,issued.origin.orderId);
 }finally{pause.finish.resolve();}
 openTeamCase=null;
 assert(nativeCalls>=2);assert(!JSON.stringify(second.data).includes(model.token));
 // Native model requests, not just the saved checkpoint, must receive the
 // underlying constraint after changing account, model or conversation.
 memoryCalls=[];
 const researchId=randomUUID(),marker='HOLDOUT_27';
 const cp=createWorkflow({experiment:null}).snapshot();
 const history=['核对零假设','验证集用 '+marker,'再看均值','再看方差','还要比较中位数'];
 cp.discussionLog=history.map((question,i)=>({id:'Q'+(i+1),question,answer:'已讨论。'}));
 cp.experiment={type:'paired-values',metric:'误差',unit:'%',better:'lower',batches:[
  {id:'fold-A',rows:[{id:'s1',baseline:17,candidate:12}]}
 ]};
 const seed=await post('/api/save',{id:researchId,goal:'误差比较',papers:[],cp});
 assert.equal(seed.code,200);
 latest=seed.data;
 await toolTurn('record_research_note',{judgement:'现有规模只作探索',counterevidence:'单个样本',next:'扩大外部验证'},'当前结论有哪些边界？');
 const visible=memoryCalls[0].tools.map(t=>t.function.name);
 assert(visible.includes('yanxu_describe_tool')&&visible.includes('yanxu_use_tool'));
 assert(!visible.includes('yanxu_put_widget')&&!visible.includes('yanxu_submit_python_job'));
 const note=latest.cp.researchNotes.at(-1);
 const oldHost=latest.hostSessions.director;
 memoryCalls.length=0;nextTool='project_state';nextArgs={paired:{batch:'fold-A',sample:'s1'}};
 const changed=await post('/api/run',{...b,id:latest.id,serial:latest.serial,op:randomUUID(),model:{...model,model:'alternate'},question:'先前的验证条件和第一行是什么？'});
 assert.equal(changed.code,200,changed.data.error);assert.notEqual(changed.data.hostSessions.director,oldHost);
 const context=JSON.parse(memoryCalls[0].messages.at(-1).content);
 assert(context.researchMemory.researcherIndex.some(row=>row.question.includes(marker)));
 assert.equal(context.researchMemory.latest.ref,note);
 const receipt=changed.data.cp.discussionLog.at(-1).supplied.find(ref=>ref.startsWith('X:paired-input/'));
 assert.equal(changed.data.cp.archivedEvidence[receipt].data.rows[0].candidate,12);
 const branch=await post('/api/save',{id:randomUUID(),continueFrom:researchId,goal:'继续比较',papers:[],cp:createWorkflow({experiment:null}).snapshot()});
 assert.equal(branch.code,200);latest=branch.data;
 assert.equal(latest.cp.experiment,null);
 memoryCalls.length=0;
 await toolTurn('search_discussion',{scope:'prior',query:'Q2'},'此前的独立验证集是哪个？');
 const carried=JSON.parse(memoryCalls[0].messages.at(-1).content).researchMemory.priorDiscussion;
 assert(carried.questions.some(row=>row.question.includes(marker)));
 assert.equal(carried.latest.judgement,'现有规模只作探索');
 assert(memoryCalls.some(body=>body.messages.some(m=>m.role==='tool'&&m.content.includes(marker))));
 console.log('通过 · 换模交接早期验证约束与判断，原批次输入可按对象回读，接续会话可搜原讨论。');
 // Let the knowledge supervisor hold the first handoff while the same chat
 // reads a second public PDF. No save instruction or explicit batch request.
 const ids=['auto-public-a','auto-public-b'];
 const third='auto-public-c';
 const candidates=await Promise.all([...ids,third].map(async id=>{
  const pdf='https://openreview.net/pdf?id='+id;
  const original=await storeOriginal(home,Buffer.from(calibrationPdf(['Calibration '+id,'Reference '+id])));
  return {id,title:'Calibration '+id,url:'https://openreview.net/forum?id='+id,source:'OpenAlex',pdf,openedPdf:{original,pdf}};
 }));
 const earlier={key:'private',title:'暂不登记的项目记录',status:'pending',error:'旧任务暂停'};
 const freshReading=await post('/api/save',{id:randomUUID(),goal:'核对校准记录',
  papers:[{...paper,id:earlier.key,title:earlier.title}],cp:{...createWorkflow({experiment:null}).snapshot(),
   paperCandidates:candidates,paperQueue:[earlier]}});
 assert.equal(freshReading.code,200,freshReading.data.error);
 latest=freshReading.data;
 try{
  await toolTurn('read_paper',{key:ids[0]},'第一篇的校准条件是什么？');
  assert.equal(latest.cp.pendingReadings.length,1);
  for(let i=0;i<200&&!autoReading.classifications.length;i++)await new Promise(r=>setTimeout(r,100));
  assert.deepEqual(autoReading.classifications,[ids[0]]);
  await toolTurn('read_paper',{key:ids[1]},'另一篇有什么不同？');
  assert.equal(latest.paperBatch.state,'running');
  assert.equal(latest.cp.pendingReadings.length,2);
 }finally{autoReading.release.resolve();}
 for(let i=0;i<250;i++){
  latest=await(await fetch(origin+'/api/project?id='+latest.id)).json();
  if(latest.paperBatch?.state==='finished'&&latest.cp.readingRuns?.length===2)break;
  await new Promise(r=>setTimeout(r,100));
 }
 assert.deepEqual(autoReading.reads,ids);
 assert.deepEqual(autoReading.classifications,ids);
 assert.equal(latest.cp.pendingReadings.length,0,latest.paperBatch.stage);
 assert.equal(latest.cp.discussionLog.length,2);
 assert.deepEqual(latest.cp.paperQueue[0],earlier);
 assert.deepEqual(latest.cp.paperQueue.slice(1).map(row=>row.status),['full','full']);
 assert(latest.cp.readingRuns.every(cp=>cp.database.orders.some(o=>o.id==='K1'&&o.status==='accepted')));
 await toolTurn('read_paper',{key:third},'再看看第三份观测的边界。');
 for(let i=0;i<200;i++){
  latest=await(await fetch(origin+'/api/project?id='+latest.id)).json();
  if(latest.paperBatch?.state==='failed')break;
  await new Promise(r=>setTimeout(r,100));
 }
 assert.equal(latest.paperBatch.state,'failed');
 assert.match(latest.paperBatch.stage,/合成分类暂缺/);
 assert.equal(latest.cp.pendingReadings[0].paper.id,third);
 assert.match(latest.cp.paperQueue.at(-1).error,/合成分类暂缺/);
 await toolTurn('import_paper',{key:third},'接续第三份观测的登记。');
 assert.deepEqual(autoReading.reads,[...ids,third]);
 assert.deepEqual(autoReading.classifications,[...ids,third,third]);
 assert.equal(latest.paperBatch.state,'finished');
 assert.equal(latest.cp.pendingReadings.length,0);
 assert.deepEqual(latest.cp.paperQueue[0],earlier);
 console.log('通过 · 两轮公开论文各精读一次，知识主管后台依次归类，旧待办不变，慢岗期间能追问。');
 console.log('通过 · OpenCode 原生工具调用、模型适配、重放、并发版本检查、服务重启、开放委托双岗并行、同事核查、原单中止与原会话续接。');
}finally{releaseReading();releaseWorkers();await stop();llm.closeAllConnections();llm.close();await rm(home,{recursive:true,force:true});}
