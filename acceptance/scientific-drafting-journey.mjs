// Native OpenCode sessions and the real scheduler. Only the remote model is controlled,
// so we can hold drafting and review open while another foreground turn finishes.
import assert from 'node:assert/strict';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {workMandates} from '../app/workflow/work-mandates.mjs';
import {calibrationPdf} from './reader-fixture.mjs';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const home=await mkdtemp(join(tmpdir(),'yanxu-scientific-drafting-'));
const followup='在计算出来之前，能先解释一下为什么中位数对一个很大的观测值更稳定吗？';
const changedQuestion='先把研究方向改为比较测量单位的差异，这次的离群值计算可以放下。';
const initialAnswer='把这三次延时排好序以后，第三个观测若继续增大，均值也会升高，中间位置却不变。我们可以用同一组数分别算出两个统计量，检验这个判断。';
const explanation='中位数取决于排在中间的观测。最大值继续升高时，中间的排序可以保持原样，均值却会跟着增大。';
const correctProgram=[
 'import json','from pathlib import Path','from statistics import mean, median',
 'values = json.loads(Path("input.json").read_text())["values"]',
 'Path("result.json").write_text(json.dumps({"mean": mean(values), "median": median(values)}))'
].join('\n');
const goalProgram=correctProgram+'\nPath("observations.csv").write_text("value\\n"+"\\n".join(map(str,values)))';
const cases=new Map();
for(const [kind,outlier] of Object.entries({success:12,rejection:15,revised:18,stopped:21,failure:24,mismatched:27,truncated:30,badContinuation:33,goal:9,environmentMandate:36,reusedMandate:36,failedMeasurement:42})){
 const values=[1,2,outlier];
 const question=kind==='reusedMandate'?'以同一组三次观测独立核对，均值是否超过十二？请在原对话交回验收。':'对于 '+values.join('、')+' 这三次延时观测，一次偏高会怎样影响均值和中位数？可以在本机简单验证一下。'+(kind==='goal'?'请持续推进到能解释结论边界。':'');
 cases.set(question,{kind,values,question,id:randomUUID(),operation:randomUUID(),draft:Promise.withResolvers(),
  submitAfterPreview:Promise.withResolvers(),review:Promise.withResolvers(),ack:Promise.withResolvers(),lateForeground:Promise.withResolvers(),reviewCount:0,continuationCount:0,draftCount:0,postOrderCalls:0,reviewStreams:{}});
}
const followupRoot='在这组数上核对均值和阈值的关系，还要指出它相对中位数的差值。';
const followupChild='沿刚才的委托补交均值减中位数的差值。';
const failedProgram='raise RuntimeError("controlled missing observation")';
const truncatedFirstReview=new Set(['success','rejection','truncated','badContinuation']);
const emptyLimitedReply={content:'',finish:'length'};
const errors=[];
let origin,child,model;
const timeout=120000;
const reviewStreams=new WeakMap();
const priorityQuestion='请设立目标，持续总结研究中计时口径的区别。';
const priority={entered:Promise.withResolvers(),hold:Promise.withResolvers(),started:false};
function observeReview(test,phase,res){
 const trace={received:new Date().toISOString(),finished:null,doneSent:false,closedEarly:false};
 test.reviewStreams[phase]=trace;
 reviewStreams.set(res,trace);
 res.once('finish',()=>{trace.finished=new Date().toISOString();});
 res.once('close',()=>{trace.closedEarly=!res.writableFinished;});
}
function handle(promise,label){
 let timer;
 return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),timeout);})]).finally(()=>clearTimeout(timer));
}
const tool=(name,args)=>({name,args});
const answer=content=>({content});
function director(packet,reply){
 if(packet.question===followup){
  if(packet.userAttachments)priority.attachments=packet.userAttachments;
  return answer(explanation);
 }
 if(packet.question===changedQuestion){
  return reply?answer('已记录新的研究方向。'):tool('yanxu_record_direction',{direction:'比较测量单位的差异',mode:'proceed'});
 }
 if([followupRoot,followupChild].includes(packet.question)){
  const prior=[...cases.values()].find(t=>t.kind==='reusedMandate');
  if(reply)return answer('已交由实验主管核对。');
  return tool('yanxu_request_scientific_job',{initialAnswer:'我会用已冻结的同一组观测复核。',followUp:'return_result',
   purpose:packet.question,deliverable:'比较均值和阈值并计算差值',environmentRef:'ENV1',input:{values:prior.values},
   ...(packet.question===followupChild?{mandateRef:prior.rootRef}:{})});
 }
 const test=cases.get(packet.question);
 assert(test,'未识别的科研问题 '+packet.question);
 if(test.kind==='reusedMandate'){
  if(!reply)return tool('yanxu_read_host_job',{id:test.previous.id,attempt:1});
  if(reply.receiptRef)return tool('yanxu_request_scientific_job',{initialAnswer:'已读到均值为 13。['+reply.receiptRef+'] 由实验主管按本次阈值交回核对。',
   followUp:'return_result',purpose:'核对三次观测的均值是否超过十二',deliverable:'给出阈值比较',environmentRef:'ENV1',input:{values:test.values}});
  return answer('正在核对本次阈值。');
 }
 if(!reply)return tool('yanxu_record_direction',{direction:'比较含偏高观测的均值和中位数',mode:'proceed'});
 if(!reply.ref){
  assert.equal(reply.mode,'proceed');
  const response=test.kind==='rejection'?{mode:'sync'}:{initialAnswer,...(['environmentMandate','failedMeasurement'].includes(test.kind)?{followUp:'return_result'}:{})};
  return tool('yanxu_request_scientific_job',{...response,purpose:'比较含偏高观测的均值和中位数',...(test.kind==='environmentMandate'?{}:{environmentRef:'system'}),input:{values:test.values}});
 }
 assert.equal(reply.workType,'scientific_draft','普通科研请求应立即收到后台拟单的回执');
 assert.equal(typeof reply.ref,'string');
 test.ref=reply.ref;
 return answer('可以，我们先用这组三次观测比较两个统计量。');
}
async function waitForRelease(gate,res){
 // A canceled task can close the HTTP connection before the test releases it.
 const disconnected=Promise.withResolvers();
 res.once('close',disconnected.resolve);
 try{await Promise.race([gate.promise,disconnected.promise]);}
 finally{res.off('close',disconnected.resolve);}
}
async function getReply(body,res,sessionId){
 const message=body.messages.findLast(row=>row.role==='user');
 let packet=JSON.parse(message.content);
 if(packet.task?.startsWith('沿本会话和原工单继续拟单')){
  packet=body.messages.filter(m=>m.role==='user').map(m=>JSON.parse(m.content)).findLast(m=>m.task?.startsWith('设计并登记本次科学计算'));
  const t=cases.get(packet.input.questionAtIssue);assert.equal(t.kind,'environmentMandate');
  assert.equal(t.truncatedDraftSession,sessionId);if(body.messages.at(-1).role==='user')t.draftRecoveries=(t.draftRecoveries||0)+1;
 }
 const last=body.messages.at(-1);
 const reply=last.role==='tool'?JSON.parse(last.content):null;
 if(packet.task?.startsWith('验收一次科研委托')){
  const {question,report,receipt}=packet.input;
  const state=receipt.status==='failed'||question===followupRoot?'needs_work':'accepted';
  return answer(JSON.stringify({receiptRef:report.receiptRef,state,finding:report.finding}));
 }
 if(packet.input?.sourceRef&&!body.tools){
  return answer(JSON.stringify({sourceRef:packet.input.sourceRef,interpretation:'结果记录了本次均值和中位数。'}));
 }
 if(packet.task?.startsWith('交回原科研工单的实测报告')){
  const once=[...cases.values()].find(t=>t.kind==='environmentMandate');
  const failed=[...cases.values()].find(t=>t.kind==='failedMeasurement');
  if(packet.input.jobId===failed.inspected?.id){
   if(!reply)return tool('experiment_read_mandate_measurement',{});
   assert.equal(reply.status,'failed');
   return answer(JSON.stringify({finding:'未取得有效读数。',gap:'计算未成功。',nextAction:'核对输入。',refs:[reply.receiptRef]}));
  }
  if(packet.input.jobId===once.inspected?.id){
   if(!reply)return tool('experiment_read_mandate_measurement',{});
   assert.equal(reply.result.mean,13);once.ownerReport=true;
   if([followupRoot,followupChild].includes(packet.input.step)){
    const extra=packet.input.step===followupChild;
    if(extra)assert.equal(packet.input.priorReview.state,'needs_work');
    return answer(JSON.stringify({finding:extra?'均值减中位数为 11。':'尚未核对差值。',gap:'',nextAction:'',refs:[reply.receiptRef]}));
   }
   const finding=packet.input.request.deliverable==='给出阈值比较'?'均值 13 超过阈值 12。':'均值为 13。';
   return answer(JSON.stringify({finding,gap:'',nextAction:'',refs:[reply.receiptRef]}));
  }
  const test=[...cases.values()].find(t=>t.kind==='goal');
  const allowed=body.tools.map(t=>t.function.name);
  assert(allowed.includes('experiment_read_mandate_measurement'));
  assert(allowed.includes('experiment_read_mandate_artifact'));
  assert(!allowed.some(t=>t.startsWith('experiment_')&&!['experiment_read_mandate_measurement','experiment_read_mandate_artifact'].includes(t)));
  if(!reply){
   (test.reportingSessions??=[]).push(sessionId);
   const board=await api('/api/experiment-board?id='+test.id),lane=board.lanes.find(lane=>lane.role==='experiment');
   assert.equal(lane.active,true);assert.equal(lane.activeOrder,packet.input.mandateRef);
   assert.equal(lane.sessionId,sessionId);assert.equal(lane.label,'正在核对实测结果与原始材料');
   return tool('experiment_read_mandate_measurement',{});
  }
  if(reply.receiptRef){
   assert.equal(reply.receiptRef,packet.input.receiptRef);assert.equal(reply.artifacts[0].name,'observations.csv');
   return tool('experiment_read_mandate_artifact',{name:'observations.csv'});
  }
  assert.equal(reply.evidence.origin.sourceRef,packet.input.receiptRef);
  const values=reply.evidence.data.body.trim().split('\n').slice(1).map(Number);
  const mean=values.reduce((sum,x)=>sum+x,0)/values.length,median=values[1];
  assert.equal(median,2);
  if(mean===6){assert.equal(packet.input.priorReview.state,'needs_work');assert.match(packet.input.priorReview.finding,/缺少提高第三个值的对照/);}
  return answer(JSON.stringify({finding:'本次均值为 '+mean+'，中位数为 '+median+'。',gap:mean===4?'缺少提高第三个值的对照。':'仅核对三个观测。',
   nextAction:mean===4?'补测最大值变化。':'可回读两次实测验收。',refs:[packet.input.receiptRef,reply.evidence.ref]}));
 }
 if(packet.question===priorityQuestion){
  if(!packet.autonomousGoal){
   if(!reply)return tool('yanxu_manage_research_goal',{action:'start',objective:'总结计时口径'});
   return answer('已开始整理计时口径。');
  }
  if(!priority.started){
   priority.started=true;priority.entered.resolve();await waitForRelease(priority.hold,res);
   return answer('旧自动回合');
  }
  if(!reply)return tool('yanxu_update_research_goal',{decision:'complete',completionMode:'text',criterion:'说明计时时钟和测量范围',note:'端到端使用墙钟计时，执行区间用运算起止点计时。'});
  return answer('计时可分别记录端到端墙钟耗时和运算区间。');
 }
 if(packet.autonomousGoal){
  const test=cases.get(packet.question);assert.equal(test.kind,'goal');
  const entries=packet.backgroundInvestigations||[];
  const root=entries.find(entry=>entry.workType==='scientific_draft'&&entry.ref===entry.mandateRef);
  const follow=root&&entries.find(entry=>entry.mandateRef===root.ref&&entry.ref!==root.ref);
  if(follow?.stage==='blocked'){
   if(!reply)return tool('yanxu_read_host_job',{id:follow.jobId,includeManifest:true});
   if(reply.manifest){
    assert.equal(reply.fingerprint,test.inspected.fingerprint);
    assert.deepEqual(reply.manifest.input,{values:[1,2,15]});
    return tool('yanxu_run_host_job',{id:follow.jobId,reason:'恢复后核对过补测代码、预算和冻结输入，仍符合原方向。'});
   }
   if(reply.id){
    assert.equal(reply.attempt,1);
    assert.equal(reply.authorization.decision.draftRef,follow.ref);
    return tool('yanxu_update_research_goal',{decision:'wait',note:'已重新审定，等待补测。'});
   }
   return answer('恢复原补测，等候运行回执。');
  }
  const job=packet.hostJobs?.find(j=>j.id===(follow||root)?.jobId&&j.status==='succeeded');
  if(job){
   if(!reply)return tool('yanxu_read_host_job',{id:job.id});
   if(reply.receipt){
    assert.deepEqual(reply.receipt.result,{mean:follow?6:4,median:2});
    test.goalEvidence=follow?reply.receiptRef:undefined;
    return tool('yanxu_read_mandate_report',{mandateRef:root.ref,receiptRef:reply.receiptRef});
   }
   if(reply.finding&&reply.sessionId){
    assert.equal(reply.finding,'本次均值为 '+(follow?6:4)+'，中位数为 2。');
    const board=await api('/api/experiment-board?id='+test.id);
    assert.equal(board.lanes.find(lane=>lane.role==='experiment').active,false,'岗位回报完毕和重读缓存都应恢复空闲');
    if(!(test.reportReplays??=new Set()).has(reply.receiptRef)){
     test.reportReplays.add(reply.receiptRef);return tool('yanxu_read_mandate_report',{mandateRef:root.ref,receiptRef:reply.receiptRef});
    }
    return tool('yanxu_review_scientific_mandate',{mandateRef:root.ref,state:follow?'accepted':'needs_work',finding:reply.finding+reply.gap,receiptRef:reply.receiptRef});
   }
   if(reply.state==='needs_work')return tool('yanxu_request_scientific_job',{mandateRef:root.ref,initialAnswer:'初次观测已取得，在原委托补测最大值升高的对照。',purpose:'将最大值改为15，补一组对照',environmentRef:'system',input:{values:[1,2,15]}});
   if(reply.state==='accepted')return tool('yanxu_update_research_goal',{decision:'complete',note:'原单对照验收，均值改变而中位数保持。',refs:[reply.receiptRef]});
   return answer('补测后均值为 6，中位数保持为 2。['+test.goalEvidence+']');
  }
  if(!reply)return tool('yanxu_update_research_goal',{objective:'核对偏高观测的影响',criterion:'在提高最大值前后比较实测的均值与中位数',decision:'wait',note:'等待实验回执。'});
  if(root||reply.ref)return answer('实验岗正在核对。');
  return tool('yanxu_request_scientific_job',{initialAnswer,purpose:'比较含偏高观测的均值和中位数',plan:'保持前两次观测不变，提高第三个观测作对照',deliverable:'交付两组均值、中位数与实测依据',environmentRef:'system',input:{values:test.values}});
 }
 if(!packet.task&&packet.question){
  const declaration=body.tools.find(entry=>entry.function.name==='yanxu_request_scientific_job')?.function;
  assert(declaration);assert(declaration.parameters.required.includes('followUp'));
  assert(declaration.parameters.required.includes('initialAnswer'),'模型正常下单时应一并给研究者一段可见的科研答复');
  assert(!Object.hasOwn(declaration.parameters.properties,'mode'),'前台负责人只需指定科研问题，工具不能提供阻塞对话的选项');
  const test=cases.get(packet.question);
  if(test?.kind==='goal')return reply?.mode==='proceed'?tool('yanxu_request_scientific_job',{followUp:'pursue_goal',initialAnswer,purpose:'比较含偏高观测的均值和中位数',plan:'保持前两次观测不变，提高第三个观测作对照',deliverable:'交付两组均值、中位数与实测依据',environmentRef:'system',input:{values:test.values}}):reply?answer(initialAnswer):
   tool('yanxu_record_direction',{direction:test.question,mode:'proceed'});
  if(test?.kind==='success'&&reply?.workType==='scientific_draft'){
   // Some transports can start another completion before the host's cancellation arrives.
   // Such a completion only asks to dispatch again; it never supplies the first answer.
   if(++test.postOrderCalls===1)return tool('yanxu_request_scientific_job',{
    purpose:'重复登记同一份均值和中位数计算',environmentRef:'system',input:{values:test.values},initialAnswer:'一条不该盖掉原答复的重复请求。'
   });
   await waitForRelease(test.lateForeground,res);
   return answer('');
  }
  return director(packet,reply);
 }
 if(packet.task?.startsWith('接续本次科学审阅')){
  const prior=body.messages.filter(m=>m.role==='user').map(m=>JSON.parse(m.content)).find(p=>p.task?.startsWith('审阅后台科学作业'));
  assert(prior,'续审必须在已经收到冻结源码的原生审阅会话里进行');
  const test=cases.get(prior.input.questionAtIssue);
  assert(truncatedFirstReview.has(test?.kind));
  observeReview(test,'continuation',res);
  assert.equal(++test.continuationCount,1,'单一审阅最多续接一次');
  assert.equal(sessionId,test.reviewSession,'续接审核不能新开原生会话');
  const job=prior.input.job;
  assert.equal(packet.expected.jobId,job.id);
  assert.equal(packet.expected.fingerprint,job.fingerprint);
  assert.equal(test.inspected.id,job.id);
  assert.equal(test.inspected.code,job.manifest.code);
  if(test.kind==='truncated')return emptyLimitedReply;
  if(test.kind==='badContinuation')return answer('{"decision":');
  const valid=job.manifest.code===(test.kind==='failedMeasurement'?failedProgram:test.kind==='goal'?goalProgram:correctProgram);
  return answer(JSON.stringify({decision:valid?'approve':'reject',jobId:job.id,fingerprint:job.fingerprint,
   reason:valid?'核对原单源码，正确计算了均值和中位数。':'原单代码返回第一条观测而非中位数。'}));
 }
 if(packet.task?.startsWith('修正本工单')){
  const prior=body.messages.filter(row=>row.role==='user').map(row=>JSON.parse(row.content)).find(p=>p.input?.questionAtIssue);
  const scenario=cases.get(prior?.input.questionAtIssue);
  assert(['failure','mismatched'].includes(scenario?.kind),'意外的回单修复 '+packet.error);
  return answer(JSON.stringify({outcome:'blocked',reason:packet.error}));
 }
 if(packet.task?.startsWith('为本机实验配置项目隔离 Python 环境')){
  const test=[...cases.values()].find(c=>c.kind==='environmentMandate');
  assert.equal(packet.input.from,'experiment');
  assert.deepEqual(packet.input.requested.packages,[]);
  test.envStarted=true;await waitForRelease(test.draft,res);
  return answer(JSON.stringify({packages:[],torchChannel:'pypi',targetDevice:'cpu'}));
 }
 const input=packet.input;
 const reused=[followupRoot,followupChild].includes(input?.questionAtIssue);
 const test=reused?[...cases.values()].find(t=>t.kind==='reusedMandate'):cases.get(input?.questionAtIssue);
 assert(test,'未识别后台任务 '+JSON.stringify({task:packet.task,fields:Object.keys(input||{})}));
 assert(input.orderId);
 if(test.kind==='goal')assert.match(input.turn,/^Q[1-9]\d*$/);
 else if(reused)assert.equal(input.turn,input.questionAtIssue===followupRoot?'Q4':'Q5');
 else assert.equal(input.turn,test.kind==='reusedMandate'?'Q3':'Q1');
 if(packet.task.startsWith('设计并登记本次科学计算')){
  const submit='experiment_submit_python_job';
  if(input.mandateRef){
   assert.equal(input.mandate.ref,input.mandateRef);
   assert.equal(input.mandate.deliverable,reused?'比较均值和阈值并计算差值':'交付两组均值、中位数与实测依据');
   assert.equal(input.mandate.lastReview.state,'needs_work');
   assert(input.mandate.lastReview.receiptRef);
  }
  const declaration=body.tools.find(t=>t.function.name===submit)?.function;
  assert(declaration);
  assert(Object.hasOwn(declaration.parameters.properties,'validateOnly'),'实验岗的工具定义应公开只校验选项');
  assert(!body.tools.some(t=>t.function.name.endsWith('_run_host_job')),'实验岗不能给自己的代码放行');
  const code=test.kind==='failedMeasurement'?failedProgram:test.kind==='rejection'?correctProgram.replace('median(values)','values[0]'):correctProgram;
  const spec={title:'核算观测的均值和中位数',environmentRef:'system',code,input:{values:input.input?.values||test.values},timeoutSeconds:15};
  if(test.kind==='reusedMandate')spec.environmentRef='ENV1';
  if(test.kind==='goal'){spec.code=goalProgram;spec.outputs=['observations.csv'];}
  if(test.kind==='environmentMandate'){
   if(!test.truncatedDraftSession){test.truncatedDraftSession=sessionId;return emptyLimitedReply;}
   if(!reply)return tool('experiment_request_environment',{purpose:'在干净解释器中核验统计结果',packages:[],targetDevice:'cpu'});
   if(reply.id?.startsWith('ENV')){
    assert.equal(reply.status,'awaiting_approval');
    return tool(submit,{...spec,environmentRef:reply.id});
   }
  }
  if(reply&&test.kind==='success'&&!test.preview){
   assert.equal(reply.status,'validated');
   assert.equal(reply.frozen,false);
   assert.equal(reply.executed,false);
   assert(!reply.id,'试填回执不能包含可执行作业号');
   test.preview=reply;
   await waitForRelease(test.submitAfterPreview,res);
   return tool(submit,spec);
  }
  if(reply){
   assert(reply.id,'实验岗位提交后须得到冻结作业');
   if(test.kind==='success'){
    test.awaitingWorkerAck=true;
    await waitForRelease(test.ack,res);
   }
   return answer(JSON.stringify({jobId:reply.id}));
  }
  test.draftCount++;test.draftStarted=true;
  await waitForRelease(test.draft,res);
  if(test.kind==='failure')return answer(JSON.stringify({jobId:'不存在的拟单'}));
  // The trial and final source deliberately differ. The CPU receipt must match the final version.
  if(test.kind==='success')return tool(submit,{...spec,code:correctProgram.replace('median(values)','0'),validateOnly:true});
  return tool(submit,spec);
 }
 assert(packet.task.startsWith('审阅后台科学作业'),packet.task);
 observeReview(test,'first',res);
 const job=input.job;
 assert(job?.id);
 assert.match(job.fingerprint,/^[a-f0-9]{64}$/);
 assert.equal(job.attempt,test.kind==='reusedMandate'?1:0);
 assert.deepEqual(job.manifest.input,input.request?.input||{values:test.values});
 if(['environmentMandate','reusedMandate'].includes(test.kind)){
  assert.equal(input.dependencies.length,1);assert.equal(input.dependencies[0].capability,'python.environment');
 }else assert.deepEqual(input.dependencies,[]);
 assert(sessionId,'受控模型应能确定本次原生审阅会话');
 test.reviewSession=sessionId;
 test.reviewCount++;
 test.inspected={id:job.id,fingerprint:job.fingerprint,code:job.manifest.code};
 await waitForRelease(test.supplementReview&&input.request.mandateRef?test.supplementReview:test.review,res);
 if(truncatedFirstReview.has(test.kind))return emptyLimitedReply;
 const valid=job.manifest.code===(test.kind==='failedMeasurement'?failedProgram:test.kind==='goal'?goalProgram:correctProgram);
 return answer(JSON.stringify({decision:valid?'approve':'reject',jobId:job.id,fingerprint:test.kind==='mismatched'?'bad-fingerprint':job.fingerprint,
  reason:valid?'读取三条冻结观测，标准库按排序计算中位数，可以运行。':'源码取第一条代替中位数，需退回修改。'}));
}
const llm=createServer(async(req,res)=>{
 let heartbeat;
 try{
  const chunks=[];for await(const part of req)chunks.push(part);
  const body=JSON.parse(Buffer.concat(chunks));
  if(body.stream){
   // Even a deliberately slow model starts its HTTP stream. Heartbeats carry no
   // answer, result or permission to release a gate while other native sessions run.
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
   res.write(': model connected\n\n');
   heartbeat=setInterval(()=>res.write(': model active\n\n'),1000);
  }
  const response=await getReply(body,res,req.headers['x-opencode-session-id']);
  if(res.destroyed)return;
  const call=response.name&&{id:'call_'+randomUUID().replaceAll('-',''),type:'function',function:{name:response.name,arguments:JSON.stringify(response.args)}};
  const message=call?{role:'assistant',tool_calls:[call]}:{role:'assistant',content:response.content};
  const finish=response.finish||(call?'tool_calls':'stop');
  const trace=reviewStreams.get(res);
  if(trace)trace.sentFinishReason=finish;
  if(!body.stream){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message,finish_reason:finish}]}));return;}
  if(call)call.index=0;
  const id='chatcmpl-'+randomUUID(),created=Math.floor(Date.now()/1000);
  const chunk=(choices,extra={})=>res.write('data: '+JSON.stringify({id,object:'chat.completion.chunk',created,model:'test',choices,...extra})+'\n\n');
  chunk([{index:0,delta:message,finish_reason:null}]);
  chunk([{index:0,delta:{},finish_reason:finish}]);
  if(body.stream_options?.include_usage)chunk([],{usage:{prompt_tokens:0,completion_tokens:0,total_tokens:0}});
  res.end('data: [DONE]\n\n');
  if(trace)trace.doneSent=true;
 }catch(error){
  errors.push(error);
  if(!res.destroyed){
   if(res.headersSent)res.destroy();
   else{res.statusCode=400;res.end('fixture rejected model request');}
  }
 }finally{clearInterval(heartbeat);}
});
async function start(){
 await new Promise(resolve=>llm.listen(0,'127.0.0.1',resolve));
 model={model:'test',base:'http://127.0.0.1:'+llm.address().port+'/v1',token:'local-fixture',protocol:'chat-completions'};
 child=spawn(process.execPath,['bin/opencode-workbench.mjs'],{stdio:['ignore','pipe','pipe'],
  env:{...process.env,PORT:'0',YANXU_OPENCODE_HOME:home,YANXU_LIBRARY_DIR:join(home,'library')}});
 child.stderr.resume();
 origin=await handle(new Promise((resolve,reject)=>{
  child.once('error',reject);child.once('exit',code=>reject(Error('工作台提前退出 '+code)));
  child.stdout.on('data',chunk=>{const match=chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/);if(match)resolve(match[0]);});
 }),'工作台启动超时');
}
async function api(path,body){
 const res=await fetch(origin+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:undefined,
  body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(timeout)});
 const result=await res.json();
 if(errors.length)throw errors[0];
 assert(res.ok,path+' '+res.status+' '+JSON.stringify(result));
 return result;
}
const open=t=>api('/api/project?id='+t.id);
const talk=(t,serial,question,op=randomUUID())=>api('/api/run',{id:t.id,serial,question,action:'talk',op,model});
const row=(p,t)=>p.cp.archivedEvidence?.[t.ref];
async function until(t,ready,label){
 const end=Date.now()+timeout;
 let project;
 while(Date.now()<end){
  project=await open(t);
  if(ready(project))return project;
  await delay(75);
 }
 assert.fail(t.kind+' · '+label+' '+JSON.stringify({draft:row(project,t)?.data,jobs:project.hostJobs?.map(j=>[j.status,j.attempt]),
  drafting:t.draftCount,initialReview:t.reviewCount,continuations:t.continuationCount,reviewStreams:t.reviewStreams}));
}
const task=(t,turn)=>api('/api/execution-task?id='+t.id+'&turn='+turn);
const detail=(t,id)=>api('/api/jobs/detail?id='+t.id+'&job='+id);
const terminal=new Set(['returned','failed','interrupted','stopped']);
async function drive(t){
 let p=await talk(t,0,t.question,t.operation);
 assert.equal(p.cp.discussionLog.at(-1).id,'Q1');
 const drafts=Object.values(p.cp.archivedEvidence||{}).filter(entry=>entry.origin?.workType==='scientific_draft'&&entry.origin.task.operation===t.operation);
 assert.equal(drafts.length,1,'每轮拟单只应发布一张实际科学工单');
 if(t.ref)assert.equal(t.ref,drafts[0].ref);
 t.ref=drafts[0].ref;
 if(t.kind==='success')assert.equal(p.cp.discussionLog[0].answer,initialAnswer,'无需再次模型调用，下单时的科研答复必须在原轮可见');
 p=await until(t,proj=>t.draftStarted&&row(proj,t)?.data.stage==='drafting','拟单未开始');
 const original=row(p,t);
 assert.equal(original.origin.workType,'scientific_draft');
 assert.equal(original.origin.execution,'background');
 assert.equal(original.origin.task.projectId,t.id);
 assert.equal(original.origin.task.turn,'Q1');
 assert.equal(original.origin.task.operation,t.operation);
 assert.equal(original.origin.task.question,t.question);
 assert.equal(p.hostJobs?.length||0,0,'代码完成前不应出现可执行作业');
 if(t.kind==='success'){
  const replay=await talk(t,0,t.question,t.operation);
  assert.equal(replay.cp.discussionLog.length,1);
  assert.equal(replay.cp.discussionLog[0].answer,initialAnswer,'重放保持原来的科研答复');
  const second=await talk(t,replay.serial,followup);
  assert.equal(second.cp.discussionLog.at(-1).answer,explanation);
  assert.equal(row(second,t).data.stage,'drafting','追问已经回答时，慢岗应仍在拟单');
  assert.equal(t.reviewCount,0);
 }
 t.draft.resolve();
 if(t.kind==='success'){
  const previewed=await until(t,()=>Boolean(t.preview),'试填没有得到岗位回执');
  const draft=row(previewed,t).data;
  assert.equal(draft.stage,'drafting');
  assert.equal(draft.jobId,undefined);
  assert.equal(draft.fingerprint,undefined);
  assert.equal(draft.draftFinishedAt,undefined);
  assert.equal(t.reviewCount,0);
  assert.equal(previewed.hostJobs?.length||0,0,'试填不能创建宿主作业');
  const source=await task(t,'Q1');
  assert.equal(source.delegations.length,1);
  assert.equal(source.jobs.length,0);
  t.submitAfterPreview.resolve();
 }
 if(t.kind==='failure'){
  p=await until(t,proj=>terminal.has(row(proj,t)?.data.status),'失败拟单未落下终态');
  assert.equal(t.reviewCount,0);
  assert.equal(p.hostJobs?.length||0,0);
  assert(!['approved','rejected'].includes(row(p,t).data.stage));
  return;
 }
 p=await until(t,proj=>t.inspected&&row(proj,t)?.data.stage==='reviewing','科研负责人未取得冻结代码');
 if(t.kind==='success'){
  await until(t,()=>t.awaitingWorkerAck,'实验岗未收到宿主的源码登记回执');
  // Keep the worker's final model message on hold through approval and the actual calculation.
 }
 const job=await detail(t,t.inspected.id);
 assert.equal(job.authorization,null);
 assert.equal(job.attempt,0);
 assert.equal(t.inspected.fingerprint,job.fingerprint);
 assert.equal(t.inspected.code,job.manifest.code);
 if(t.kind==='revised'){
  const revised=await talk(t,p.serial,changedQuestion);
  assert(revised.cp.researchDirection.revision>p.cp.researchDirection.revision);
 }else if(t.kind==='stopped'){
  await api('/api/delegations/stop',{id:t.id,ref:t.ref});
 }
 t.review.resolve();
 p=await until(t,proj=>terminal.has(row(proj,t)?.data.status),'负责人决定没有落实到委托回执');
 const result=row(p,t).data;
 assert.equal(t.reviewCount,1,'一张冻结工单仅发起一次完整的代码审阅');
 assert.equal(t.continuationCount,truncatedFirstReview.has(t.kind)?1:0,'只有首轮截断的审阅可以续接一次');
 if(truncatedFirstReview.has(t.kind)){
  for(const [phase,reason] of [['first','length'],['continuation',t.kind==='truncated'?'length':'stop']]){
   const wire=t.reviewStreams[phase];
   assert.equal(wire.sentFinishReason,reason,t.kind+' '+phase);
   assert(wire.doneSent&&wire.finished&&!wire.closedEarly,'审阅流须完整发送 finish_reason 与 [DONE] 后结束');
  }
 }
 assert.equal(t.draftCount,1);
 assert.deepEqual(p.hostJobs.map(job=>job.id),[job.id],'审阅的续接与失败均不能新建作业');
 if(t.kind!=='success'){
  if(t.kind==='rejection')assert.equal(result.stage,'rejected');
  if(t.kind==='stopped')assert.equal(result.status,'stopped');
  if(['mismatched','truncated','badContinuation'].includes(t.kind))assert.equal(result.stage,'blocked');
  const held=await detail(t,job.id);
  assert.equal(held.attempt,0,'拒绝、过期或者撤回的拟单不能启动进程');
  if(['stopped','rejection'].includes(t.kind))assert.equal(held.status,'stopped','独占待审作业应随撤回或拒绝一起关闭');
  assert.equal(held.authorization,null);
  assert.equal(held.receipt,null);
  return;
 }
 assert.equal(result.stage,'approved');
 assert.equal(result.jobId,job.id);
 assert.equal(result.fingerprint,job.fingerprint);
 assert(Date.parse(result.draftStartedAt)<=Date.parse(p.cp.discussionLog[1].finishedAt));
 assert(Date.parse(p.cp.discussionLog[1].finishedAt)<=Date.parse(result.draftFinishedAt));
 assert(Date.parse(result.draftFinishedAt)<=Date.parse(result.reviewedAt));
 p=await until(t,proj=>proj.hostJobs?.find(j=>j.id===job.id)?.status==='succeeded','放行后没有真正完成小型 CPU 实验');
 assert.equal((await task(t,'Q1')).delegations.length,1,'后续模型轮询或重放不能启动第二个拟单');
 assert.equal(p.cp.discussionLog[0].answer,initialAnswer);
 assert.equal(p.cp.discussionLog.length,2,'用户只问过研究问题和科学追问，其后后台应自行审单和运行');
 const actual=await detail(t,job.id);
 assert.equal(actual.attempt,1);
 assert.equal(actual.authorization.source,'director');
 assert.equal(actual.authorization.fingerprint,t.inspected.fingerprint);
 const sources=actual.authorization.decision;
 assert.equal(sources.operation,t.operation);
 assert.equal(sources.sourceTurn,'Q1');
 assert.equal(sources.draftRef,t.ref);
 assert.equal(sources.reviewSessionId,result.reviewSessionId);
 assert.equal(result.reviewSessionId,t.reviewSession,'最终授权绑定实际发送续审答复的原生会话');
 const workerSession=row(p,t).origin.sessionId;
 const chatSession=p.cp.discussionLog[0].calls.find(call=>call.role==='director').session;
 assert(workerSession&&chatSession&&result.reviewSessionId);
 assert.equal(new Set([workerSession,chatSession,result.reviewSessionId]).size,3,'拟单、后台审阅和前台对话分开占用上下文');
 assert.equal(actual.receipt.exitCode,0);
 assert.deepEqual(actual.receipt.result,{mean:5,median:2});
 assert.equal(actual.receipt.sourceSha256,createHash('sha256').update(t.inspected.code).digest('hex'));
 assert.equal((await task(t,'Q1')).jobs.filter(j=>j.id===job.id).length,1);
 assert.equal((await task(t,'Q2')).jobs.length,0);
}
try{
 await start();
 for(const test of cases.values()){
  if(test.kind==='reusedMandate'){
   const first=[...cases.values()].find(t=>t.kind==='environmentMandate');
   test.id=first.id;test.previous=first.inspected;
   const before=await open(test);
   const sent=await api('/api/run',{id:test.id,serial:before.serial,op:test.operation,question:test.question,action:'talk',model,reviewAfterClose:true});
   const turn=sent.cp.discussionLog.at(-1),receiptRef=(await detail(test,test.previous.id)).receiptRef;
   assert.deepEqual(turn.cited,[receiptRef]);assert.equal(turn.followUp,'return_result');
   test.ref=turn.dispatchRef;test.draft.resolve();test.review.resolve();
   const complete=await until(test,p=>row(p,test)?.data.outcome?.state==='accepted','首答已引用旧实测，新委托仍须独立交回并验收');
   const roots=Object.values(complete.cp.archivedEvidence).filter(e=>e.origin?.mandate);
   assert.equal(roots.length,2);assert.equal(complete.hostJobs.length,2);
   assert.equal(row(complete,test).data.outcome.finding,'均值 13 超过阈值 12。');
   assert.equal((await detail(test,test.previous.id)).attempt,1);
   for(const root of roots){
    const report=root.data.deliveryReports[receiptRef];
    assert.equal(root.data.outcome.receiptRef,receiptRef);assert.equal(root.data.outcomeHistory.length,1);
    assert.equal(report.mandateRef,root.ref);assert.equal(report.sessionId,root.origin.sessionId);
   }
   const ask=(snapshot,question)=>api('/api/run',{id:test.id,serial:snapshot.serial,op:randomUUID(),question,action:'talk',model,reviewAfterClose:true});
   const firstRound=await ask(complete,followupRoot);
   test.rootRef=firstRound.cp.discussionLog.at(-1).dispatchRef;
   const firstReview=await until(test,p=>p.cp.archivedEvidence[test.rootRef]?.data.outcome?.state==='needs_work','首问未交回缺口');
   const secondRound=await ask(firstReview,followupChild);
   const childRef=secondRound.cp.discussionLog.at(-1).dispatchRef;
   const revised=await until(test,p=>p.cp.archivedEvidence[test.rootRef]?.data.outcome?.state==='accepted','复用回执的补问没有独立验收');
   const revisedRoot=revised.cp.archivedEvidence[test.rootRef];
   assert.deepEqual(revisedRoot.data.outcomeHistory.map(o=>o.sourceRef),[test.rootRef,childRef]);
   assert.deepEqual(Object.values(revisedRoot.data.deliveryReports).map(r=>r.finding),['尚未核对差值。','均值减中位数为 11。']);
   assert.equal((await detail(test,test.previous.id)).attempt,1,'补充分析没有再次执行同一程序');
   assert.equal((await task(test,'Q4')).delegations[0].outcome.state,'needs_work');
   assert.equal((await task(test,'Q5')).delegations[0].outcome.state,'accepted');
   console.log('通过 · 同一委托追加问题复用同一回执，首问和补问分别保留报告、验收和原问归属。');
   console.log('通过 · 两张独立委托复用同一次 CPU 实测，第二次首答已引用旧回执，两个原岗会话仍分别回报并由负责人验收。');
   continue;
  }
  if(test.kind==='environmentMandate'){
   await api('/api/run',{id:test.id,serial:0,op:test.operation,question:test.question,action:'talk',model,reviewAfterClose:true});
   const preparing=await until(test,p=>test.envStarted&&p.environmentOrders?.length===1,'资源岗没有在原委托内接手');
   const root=Object.values(preparing.cp.archivedEvidence).find(e=>e.origin?.workType==='scientific_draft');
   assert.deepEqual(preparing.environmentOrders[0].mandateRefs,[root.ref]);
   const second=await talk(test,preparing.serial,followup);
   assert.equal(second.cp.discussionLog.at(-1).answer,explanation);
   test.draft.resolve();test.review.resolve();
   const finished=await until(test,p=>p.hostJobs?.length===2&&p.hostJobs.every(j=>j.status==='succeeded'),'环境与科学作业未获联合放行');
   await until(test,p=>Object.keys(p.cp.archivedEvidence[root.ref]?.data.deliveryReports||{}).length===1,'未自动收到原实验岗实测回报');
   await until(test,p=>p.cp.archivedEvidence[root.ref]?.data.outcome?.state==='accepted','一次委托也应取得负责人验收');
   assert.equal(test.ownerReport,true);
   assert.equal(test.draftRecoveries,1);
   assert.equal(finished.environmentOrders.length,1);assert.deepEqual(finished.environmentOrders[0].mandateRefs,[root.ref]);
   assert.equal(finished.cp.discussionLog.at(-1).answer,explanation);
   assert.equal(Object.values(finished.cp.archivedEvidence).filter(e=>e.origin?.workType==='scientific_draft').length,1);
   assert.deepEqual((await detail(test,test.inspected.id)).receipt.result,{mean:13,median:2});
   console.log('通过 · 一张科研目标工单内由实验岗请求资源岗准备环境，研究者可同时追问，环境与 CPU 实验按同一目标交付。');
   continue;
  }
  if(test.kind==='failedMeasurement'){
   test.draft.resolve();test.review.resolve();
   const sent=await api('/api/run',{id:test.id,serial:0,op:test.operation,question:test.question,action:'talk',model,reviewAfterClose:true});
   test.ref=sent.cp.discussionLog.at(-1).dispatchRef;
   const done=await until(test,p=>row(p,test)?.data.outcome?.state==='needs_work','失败后没有自动交负责人判断');
   assert.equal(row(done,test).data.outcome.finding,'未取得有效读数。');
   assert.deepEqual(done.hostJobs.map(j=>[j.attempt,j.status]),[[1,'failed']]);
   console.log('通过 · CPU 作业失败后自动交回原岗与负责人记录缺口，未擅自重跑。');
   continue;
  }
  if(test.kind!=='goal'){await drive(test);continue;}
  test.supplementReview=Promise.withResolvers();
  await talk(test,0,test.question,test.operation);
  const during=await until(test,p=>test.draftStarted&&p.cp.discussionLog?.some(turn=>turn.goalSource),'自然语言派单后未开始目标办理');
  assert.equal(during.cp.discussionLog[0].followUp,'pursue_goal');
  test.draft.resolve();test.review.resolve();
  const supplement=p=>Object.values(p.cp.archivedEvidence).find(e=>e.origin?.mandateRef);
  await until(test,p=>test.reviewCount===2&&supplement(p)?.data.stage==='reviewing','未进入原单补测审阅');
  assert.equal((await api('/api/goal',{id:test.id,action:'pause'})).state,'paused');
  test.supplementReview.resolve();
  const paused=await until(test,p=>supplement(p)?.data.status==='failed','暂停应使旧审阅失效');
  assert.equal(supplement(paused).data.stage,'blocked');
  assert.equal((await detail(test,test.inspected.id)).attempt,0,'先前的审阅决定不能越过暂停');
  await api('/api/goal',{id:test.id,action:'resume',model});
  await until(test,p=>p.cp.discussionLog.at(-1)?.cited.includes(test.goalEvidence),'实测结果没有自动回到目标讨论');
  const deadline=Date.now()+timeout;
  let state;
  do{state=await api('/api/goal?id='+test.id);if(state.state==='completed')break;await delay(60);}while(Date.now()<deadline);
  const finished=await open(test);
  assert.equal(state.state,'completed');assert.equal(finished.hostJobs.length,2);assert.equal(test.draftCount,2);
  const entries=Object.values(finished.cp.archivedEvidence).filter(e=>e.origin?.workType==='scientific_draft');
  assert.equal(entries.length,2);
  assert.equal(entries.filter(e=>e.origin.mandate).length,1);
  const root=entries.find(e=>e.origin.mandate),continuation=entries.find(e=>e.origin.mandateRef===root.ref);
  assert(continuation);
  assert.equal(continuation.data.stage,'approved');
  const [mandate]=workMandates(finished);
  assert.equal(mandate.state,'accepted');assert.equal(mandate.deliveryRef,test.goalEvidence);
  assert.deepEqual(mandate.jobAttempts.map(j=>[j.draftRef,j.attempt,j.status]),[[root.ref,1,'succeeded'],[continuation.ref,1,'succeeded']]);
  assert.equal((await task(test,continuation.origin.task.turn)).jobs.find(j=>j.id===continuation.data.jobId).receipts[0].ref,test.goalEvidence);
  assert.equal(root.origin.mandate.deliverable,'交付两组均值、中位数与实测依据');
  assert.deepEqual(root.data.outcomeHistory.map(row=>row.state),['needs_work','accepted']);
  assert.equal(root.data.outcome.receiptRef,test.goalEvidence);assert.equal(root.data.outcome.jobId,continuation.data.jobId);
  assert.equal(Object.keys(root.data.deliveryReports).length,2,'两次科学实测分别有实验主管交付的回报');
  assert.equal(test.reportingSessions.length,2,'同一回执重复查询须从原单取回既有报告');
  const report=root.data.deliveryReports[test.goalEvidence];
  assert.equal(report.finding,'本次均值为 6，中位数为 2。');
  assert.equal(report.sessionId,continuation.origin.sessionId,'由写本次补测代码的原实验岗会话交回');
  assert.equal(report.refs[0],test.goalEvidence);
  assert.equal(finished.cp.archivedEvidence[report.refs[1]].origin.sourceRef,test.goalEvidence,'实测报告的产物行引用必须回到本次补测');
  assert.equal(finished.cp.discussionLog.filter(t=>t.actor!=='system').length,1,'目标内的自动接续不能制造研究者发言');
  const sessions=finished.cp.discussionLog.map(turn=>turn.calls[0].session);
  assert.equal(new Set(sessions.filter(Boolean)).size,sessions.length,'每轮自动唤醒须与前台和其他目标轮次分开会话');
  assert.equal(finished.hostSessions.director,sessions[0],'自动唤醒不能替换原前台会话');
  const decision=(await detail(test,root.data.jobId)).authorization.decision;
  assert.equal(decision.sourceTurn,'Q1');assert.equal(decision.decidedInTurn,'Q1');
  assert.deepEqual((await detail(test,root.data.jobId)).receipt.result,{mean:4,median:2});
 }
 const priorityId=randomUUID(),initial={id:priorityId,goal:priorityQuestion,papers:[],cp:createWorkflow({experiment:null}).snapshot()};
 await api('/api/save',initial);
 const started=await talk(initial,1,priorityQuestion);
 await handle(priority.entered.promise,'自动回合没有开始');
 const before=await api('/api/status?id='+priorityId);assert.equal(before.backgroundGoal,true);
 const title='measure.txt',abstract='Wall time and steady-state latency';
 const text={id:'DOC-'+createHash('sha256').update(title+'\n'+abstract).digest('hex').slice(0,24),
  title,abstract,sourceKind:'使用者提供的阅读文本',coverage:'原始记录'};
 const pdf=await fetch(origin+'/api/pdf',{method:'POST',headers:{'Content-Type':'application/pdf'},body:calibrationPdf()});
 assert(pdf.ok);
 const {hash}=await pdf.json();
 const paper={id:'PDF-'+hash.slice(0,24),original:hash,title:'measurement.pdf',sourceKind:'PDF 原文文本',
  abstract:'Observed calibration: 31 ms.',coverage:'第 1 页',pageCount:1,textPageCount:1};
 const documents=[text,paper],attachments=documents.map(doc=>({kind:'document',id:doc.id}));
 const submission={id:priorityId,serial:started.serial,op:randomUUID(),question:followup,model,action:'talk',documents,attachments};
 await assert.rejects(api('/api/run',{...submission,serial:0}),/409/);
 await assert.rejects(api('/api/run',{...submission,documents:[{...text,abstract:'different'}]}),/400/);
 assert.equal((await api('/api/status?id='+priorityId)).op,before.op);
 assert.equal((await open(initial)).papers.length,0);
 const answered=await api('/api/run',submission);
 assert.deepEqual(priority.attachments.map(x=>x.id),documents.map(x=>x.id));
 assert.deepEqual(answered.cp.discussionLog.at(-1).attachments,priority.attachments);
 assert.equal((await api('/api/run',submission)).papers.length,2);
 assert.equal(answered.cp.discussionLog.at(-1).answer,explanation,'科研追问须抢先办理');
 const resumed=await until(initial,p=>p.cp.discussionLog.some(turn=>turn.goalSource?.turn==='Q1'&&turn.answer.includes('端到端墙钟')),'研究者追问后目标尚未自行接续');
 assert.equal(resumed.cp.discussionLog.filter(turn=>turn.actor!=='system').length,2);
 assert.deepEqual(resumed.papers.map(p=>p.id),documents.map(x=>x.id));
 console.log('通过 · 自动回合为带文本和 PDF 的追问让出资源，目标自行接续。过期窗口和冲突材料被拒绝，重放无重复。');
 console.log('通过 · 补测审阅期间暂停，恢复后新会话重新核准原稿，原实验岗逐次回读两次 CPU 实测的 CSV，负责人验收原单并完成目标。');
 console.log('通过 · 真实工作台和 OpenCode 验证了后台拟单时的独立追问、冻结代码审阅、一次放行与 CPU 实测。审阅输出截断时仅在原会话续审一次。拒绝、改向、撤回、拟单失败、指纹错配及续审仍无有效决定均未启动实验。');
}finally{
 priority.hold.resolve();
 for(const t of cases.values()){t.draft.resolve();t.submitAfterPreview.resolve();t.review.resolve();t.supplementReview?.resolve();t.ack.resolve();t.lateForeground.resolve();}
 if(child&&child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await handle(done,'工作台没有退出');}
 llm.closeAllConnections();await new Promise(resolve=>llm.close(resolve));
 await rm(home,{recursive:true,force:true});
}
