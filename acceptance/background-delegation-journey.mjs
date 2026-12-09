// A real local workbench and OpenCode talk to a controlled model. The researcher
// changes projects and direction while a worker is deliberately held at the model.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {unzipSync} from 'fflate';
import {calibrationPdf} from './reader-fixture.mjs';
import {extractPdf} from '../app/research/literature.mjs';

const home=await mkdtemp(join(tmpdir(),'yanxu-delegation-journey-'));
const projectA=randomUUID(),projectB=randomUUID();
const direction='核对配对观察的来源与误差';
const revisedDirection='研究有分歧的测量条件';
const subject={
 setup:'先研究配对观察的来源与误差。',
 dispatch:'请两岗分头调查，给我留着讨论窗口。',
 partial:'资源岗的核查先告诉我，实验岗仍在查。',
 revise:'把研究方向改为有分歧的测量条件。',
 unrelated:'这个独立项目的研究目标是什么？',
 history:'请回读旧调查交付时保存的第一轮方向。',
 unfinished:'请后台再调查一份将在服务重启时中断的事项。',
 stop:'单独委派一项稍后会撤回的调查。'
};
const paper={id:'test-paper',title:'配对观察数据说明',url:'project/test-paper'};
const goal={fast:'核查资料目录并回读项目材料 test-paper 的第一页',slow:'检查配对观测的可比条件',unfinished:'单独调查误差记录的适用条件',stop:'复查待撤回的测量条件'};
const autoQuestion='确认样本的采集条件；若目前无法核实，交付一条可以执行的补采建议。';
const autoGoal='核查样本的采集条件及所需记录';
const blocker='样本缺少相机曝光记录';
const remedy='补采包含曝光时长的一对原始观测';
const allowBlock=Promise.withResolvers(),finishWorker=Promise.withResolvers();
let autoCycles=0,autoRef;
const pageText='Paired measurement record.';
const originalDiscussion='X:discussion/Q1';
const fastObservation='资源岗已核查资料目录和第一页面的配对记录。',lateObservation='实验岗发现原先的比较还需核对条件。';
const gates=new Map([goal.slow,goal.unfinished,goal.stop].map(value=>[value,{
 release:Promise.withResolvers(),disconnected:Promise.withResolvers(),stage:'not_started'
}]));
const workerStarts=new Map(),errors=[];
const tool=(name,args)=>({name,args});
const answer=content=>({content});
let child,origin,sourceOp,fastRef,pageRef,fixedDiscussion,dispatchSent=0;
const fastReport=()=>fastObservation+' ['+pageRef+']';
async function poll(read,check,label,timeout=30000){
 const deadline=Date.now()+timeout;
 let last;
 while(Date.now()<deadline){
  if(errors.length)throw errors[0];
  last=await read();
  if(check(last))return last;
  const failed=last.cp&&comms(last).find(row=>row.data.status==='failed');
  if(failed)throw Error(label+' 收到失败回执：'+failed.data.summary);
  await delay(80);
 }
 const observed=last?.cp?comms(last).map(({data})=>({goal:data.title,receipt:data.status,model:gates.get(data.title)?.stage,modelStarts:workerStarts.get(data.title)||0})):[];
 throw Error('等待验收超时：'+label+' '+JSON.stringify(observed));
}
async function bounded(promise,label,ms=30000){
 let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),ms);})]);}
 finally{clearTimeout(timer);}
}
function directorResponse(packet,last){
 const observed=last.role==='tool';
 switch(packet.question){
 case subject.setup:case subject.revise:
  return observed?answer('已记录此研究方向。'):tool('yanxu_record_direction',{
   direction:packet.question===subject.setup?direction:revisedDirection,mode:'proceed'
  });
 case subject.dispatch:
  if(observed){
   // Tool receipt must acknowledge each task without waiting for its report.
   const receipts=JSON.parse(last.content);
   assert.equal(receipts.length,2,JSON.stringify(receipts));
   assert(receipts.every(row=>row.ref));
   dispatchSent++;
   return answer('两项调查都已登记，可以继续讨论。');
  }
  return tool('yanxu_delegate_research',{mode:'background',assignments:[
   {role:'resources',goal:goal.fast},{role:'experiment',goal:goal.slow,evidenceRefs:[originalDiscussion]}
  ]});
 case subject.partial:
  assert(packet.workAlerts?.items.some(row=>row.role==='experiment'&&row.reason==='两批观测需核对原始实验条件'));
  if(!observed)return tool('yanxu_project_state',{turn:'Q2'});
  {
   const state=JSON.parse(last.content);
   assert.equal(state.operation,sourceOp);
   const fast=state.delegations.find(row=>row.goal===goal.fast);
   if(fast){
    assert.equal(fast.status,'returned');
    fastRef=fast.ref;
    return tool('yanxu_read_evidence',{refs:[fast.ref]});
   }
  }
  break;
 case subject.unrelated:
  if(!observed)return tool('yanxu_project_state',{});
  assert(!last.content.includes(goal.slow));
  return answer('这里是另一个研究项目。');
 case subject.history:{
  if(!observed)return tool('yanxu_read_evidence',{refs:[fixedDiscussion]});
  const [entry]=JSON.parse(last.content);
  assert.equal(entry.ref,fixedDiscussion);assert.equal(entry.origin.sourceRef,originalDiscussion);
  assert.equal(entry.data.question,subject.setup);assert.equal(entry.data.answer,'已记录此研究方向。');
  return answer('第一轮的原问题是「'+entry.data.question+'」 ['+entry.ref+']');
 }
 case subject.unfinished:case subject.stop:
  if(observed)return answer('后台已接收这项调查。');
  return tool('yanxu_delegate_research',{mode:'background',assignments:[
   {role:'experiment',goal:packet.question===subject.unfinished?goal.unfinished:goal.stop}
  ]});
 default:throw Error('未识别的负责人问题：'+packet.question);
 }
 throw Error('未识别的负责人回执。');
}
async function modelResponse(body,res){
 const user=body.messages.findLast(m=>m.role==='user'),last=body.messages.at(-1);
 const packet=JSON.parse(user.content);
 const names=(body.tools||[]).map(t=>t.function.name);
 if(packet.autonomousGoal){
  assert.equal(packet.question,autoQuestion);
  const report=packet.workAlerts?.items.find(row=>row.reason===blocker);
  if(last.role!=='tool'){
   autoCycles++;
   if(report){assert.equal(report.ref,autoRef);return tool('yanxu_read_evidence',{refs:[report.ref]});}
   return tool('yanxu_update_research_goal',{objective:autoQuestion,criterion:'核实采集条件或给出针对具体缺口的补采建议',decision:'wait',note:'等待采集条件回执'});
  }
  const result=JSON.parse(last.content);
  if(Array.isArray(result)&&result[0]?.kind==='delegation'){
   assert.equal(result[0].data.workBlocker.reason,blocker);
   return tool('yanxu_update_research_goal',{decision:'complete',note:remedy,refs:[autoRef]});
  }
  if(result.decision==='complete')return answer(remedy+' ['+autoRef+']');
  if(result.decision==='wait'){
   if(autoRef)return answer('等待原委托。');
   return tool('yanxu_delegate_research',{mode:'background',assignments:[{role:'experiment',goal:autoGoal}]});
  }
  assert(result[0]?.ref);autoRef=result[0].ref;return answer('已安排采集条件核查。 ['+autoRef+']');
 }
 if(packet.goal===autoGoal){
  if(last.role!=='tool'){
   await allowBlock.promise;
   return tool('experiment_report_work_status',{state:'blocked',reason:blocker,nextAction:remedy});
  }
  assert.equal(JSON.parse(last.content).state,'blocked');
  await finishWorker.promise;
  return answer('已交回受阻原因和补采建议。');
 }
 if(packet.question&&!packet.orderId){
  if(packet.question===subject.partial&&last.role==='tool'){
   const content=JSON.parse(last.content);
   if(Array.isArray(content)){
    const read=content[0];
    if(read.kind==='delegation'){
     assert.equal(read.data.summary,fastReport());
     assert.deepEqual(read.data.evidenceRefs,[pageRef]);
     return tool('yanxu_read_evidence',{refs:read.data.evidenceRefs});
    }
    assert.equal(read.ref,pageRef);
    assert(read.data.body.includes(pageText));
    return answer(fastReport()+' ['+fastRef+']');
   }
  }
  return directorResponse(packet,last);
 }
 assert(packet.orderId,'后台岗位须收到可回读的原单号');
 assert(Object.values(goal).includes(packet.goal));
 assert(!names.some(name=>/(submit_python_job|run_host_job|provision_environment|record_direction|put_widget|delegate_research)$/.test(name)),'调查岗位仅获得读取权限');
 if(last.role!=='tool')workerStarts.set(packet.goal,(workerStarts.get(packet.goal)||0)+1);
 if(packet.goal===goal.fast){
  if(last.role!=='tool'){
   const lookup=names.find(n=>n.endsWith('_lookup'));
   assert(lookup,'后台调查应有可调用的只读资料目录');
   return tool(lookup,{query:'配对观察'});
  }
  const reading=JSON.parse(last.content);
  if(Array.isArray(reading.papers)){
   const readPaper=names.find(name=>name.endsWith('_read_paper'));
   assert(readPaper);
   return tool(readPaper,{key:paper.id,pages:[1]});
  }
  assert.equal(reading.evidence[0].heading,'PDF 第 1 页');
  assert(reading.evidence[0].body.includes(pageText));
  pageRef=reading.evidence[0].ref;
  return answer(fastReport());
 }
 if(packet.goal===goal.slow&&last.role!=='tool'){
  return tool('experiment_report_work_status',{state:'blocked',reason:'两批观测需核对原始实验条件',nextAction:'调取原始讨论'});
 }
 if(packet.goal===goal.slow&&last.role==='tool'&&JSON.parse(last.content).state==='resumed')
  return tool('experiment_read_evidence',{refs:packet.evidenceRefs});
 if(packet.goal===goal.slow&&last.role==='tool'&&Array.isArray(JSON.parse(last.content))){
  gates.get(goal.slow).stage='evidence_received';
  const [read]=JSON.parse(last.content);
  assert.equal(read.data.question,subject.setup);assert.equal(read.data.answer,'已记录此研究方向。');
  return answer(lateObservation+' ['+read.ref+']');
 }
 const gated=gates.get(packet.goal);
 // A gated *active* model stream can span several cold native sessions on CI.
 // Start SSE before waiting and keep the transport alive without supplying text or a tool result.
 assert(body.stream,'岗位等待使用流式模型调用');
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
 res.write(': worker is active\n\n');
 const heartbeat=setInterval(()=>res.write(': worker is active\n\n'),1000);
 const disconnected=Promise.withResolvers();
 function onClose(){
  disconnected.resolve();
  gated.disconnected.resolve();
 }
 gated.stage='waiting_for_release';
 gated.connection=res;
 res.once('close',onClose);
 try{await Promise.race([gated.release.promise,disconnected.promise]);}
 finally{clearInterval(heartbeat);}
 if(res.destroyed){
  gated.stage='connection_closed';
  if(packet.goal===goal.slow)throw Error('原方向实验岗在释放前已与受控模型断开。');
  return;
 }
 gated.stage='model_reply_sent';
 if(packet.goal===goal.slow){
  assert.equal(packet.direction,direction);
  assert.deepEqual(packet.evidenceRefs,[originalDiscussion]);
  return tool('experiment_report_work_status',{state:'resumed',reason:'已取得原始讨论的位置'});
 }
 return answer(lateObservation);
}
const llm=createServer(async(req,res)=>{
 try{
  const bytes=[];for await(const chunk of req)bytes.push(chunk);
  const body=JSON.parse(Buffer.concat(bytes));
  const response=await modelResponse(body,res);
  if(res.destroyed)return;
  const call=response.name&&{id:'call_'+randomUUID().replaceAll('-',''),type:'function',function:{name:response.name,arguments:JSON.stringify(response.args)}};
  const message=call?{role:'assistant',tool_calls:[call]}:{role:'assistant',content:response.content};
  const reason=call?'tool_calls':'stop';
  if(!body.stream){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message,finish_reason:reason}]}));return;}
  if(call)call.index=0;
  if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream'});
  for(const [delta,finish] of [[message,null],[{},reason]])res.write('data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta,finish_reason:finish}]})+'\n\n');
  res.end('data: [DONE]\n\n');
 }catch(error){errors.push(error);if(!res.destroyed){res.statusCode=400;res.end('controlled model fixture rejected the call');}}
});
await new Promise(resolve=>llm.listen(0,'127.0.0.1',resolve));
const model={model:'test',base:'http://127.0.0.1:'+llm.address().port+'/v1',token:'local-fixture-only',protocol:'chat-completions'};
async function start(){
 child=spawn(process.execPath,['bin/opencode-workbench.mjs'],{env:{...process.env,PORT:'0',YANXU_OPENCODE_HOME:home,YANXU_LIBRARY_DIR:join(home,'library')},stdio:['ignore','pipe','pipe']});
 origin=await bounded(new Promise((resolve,reject)=>{
  child.once('exit',code=>reject(Error('工作台启动失败 '+code)));
  child.stdout.on('data',chunk=>{const address=chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/);if(address)resolve(address[0]);});
 }), '工作台启动超时');
}
async function stop(signal='SIGTERM'){
 if(!child||child.exitCode!==null||child.signalCode)return;
 const done=once(child,'exit');
 child.kill(signal);await bounded(done,'工作台关闭超时');
}
async function api(method,path,body){
 const response=await fetch(origin+path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(35000)});
 const json=await response.json();
 if(errors.length)throw errors[0];
 assert(response.ok,path+' '+response.status+' '+(json.error||json.code||''));
 return json;
}
const open=id=>api('GET','/api/project?id='+id);
const execution=(id,turn)=>api('GET','/api/execution-task?id='+id+'&turn='+turn);
const comms=project=>Object.values(project.cp.archivedEvidence||{}).filter(row=>row.kind==='delegation'&&row.origin.execution==='background');
function waitForWorker(target,label){
 return poll(()=>open(projectA),()=>Boolean(gates.get(target).connection),label);
}
async function talk(id,serial,question,op=randomUUID()){
 return api('POST','/api/run',{id,action:'talk',op,serial,question,model});
}
try{
 await start();
 let project=await talk(projectA,0,subject.setup);
 const originalRevision=project.cp.researchDirection.revision;
 const autoId=randomUUID();
 await talk(autoId,0,subject.unrelated);
 const control=(action,more={})=>api('POST','/api/goal',{id:autoId,action,...more});
 const readGoal=()=>api('GET','/api/goal?id='+autoId);
 await control('start',{model,objective:autoQuestion});
 await poll(readGoal,g=>g.state==='waiting','目标等待原单');
 allowBlock.resolve();
 const alerted=await poll(()=>api('GET','/api/experiment-board?id='+autoId),b=>b.progress.alerts.some(row=>row.reason===blocker),'岗位在返回正文前通知看板');
 assert.equal(alerted.progress.alerts.find(row=>row.reason===blocker).ref,autoRef);
 await poll(readGoal,g=>g.state==='completed'&&g.note===remedy,'负责人自动回查阻塞，交付补采建议',60000);
 const settledCycles=autoCycles;
 const autoProject=await open(autoId);
 assert.equal(autoProject.cp.discussionLog.filter(t=>t.actor!=='system').length,1);
 assert.match(autoProject.cp.discussionLog.at(-1).answer,/补采/);
 assert.equal(comms(autoProject).length,1);
 finishWorker.resolve();
 await poll(()=>open(autoId),p=>comms(p)[0]?.data.status==='blocked','原委托以受阻结案');
 assert.equal(autoCycles,settledCycles,'目标达成后，后续岗位终态不触发重复调用');
 const pdf=Buffer.from(calibrationPdf([pageText]),'ascii');
 const upload=await fetch(origin+'/api/pdf',{method:'POST',headers:{'Content-Type':'application/pdf'},body:pdf});
 assert(upload.ok);
 const uploaded=await upload.json();
 const hash=createHash('sha256').update(pdf).digest('hex');
 assert.equal(uploaded.hash,hash);
 project=await api('POST','/api/save',{...project,papers:[{...paper,...await extractPdf(Uint8Array.from(pdf)),original:hash}]});
 sourceOp=randomUUID();
 const before=project.serial;
 project=await talk(projectA,before,subject.dispatch,sourceOp);
 const first=project.cp.discussionLog.at(-1);
 assert.equal(first.question,subject.dispatch);assert.equal(first.id,'Q2');
 assert.equal(dispatchSent,1);
 const repeated=await talk(projectA,before,subject.dispatch,sourceOp);
 assert.equal(repeated.cp.discussionLog.filter(turn=>turn.operation===sourceOp).length,1);
 await waitForWorker(goal.slow,'慢岗没有开始');
 project=await poll(()=>open(projectA),p=>comms(p).some(row=>row.data.title===goal.fast&&row.data.status==='returned'),'快岗独立回执');
 const slow=comms(project).find(row=>row.data.title===goal.slow),fast=comms(project).find(row=>row.data.title===goal.fast);
 assert.equal(slow.data.status,'running');assert.equal(fast.data.summary,fastReport());
 assert.equal(project.cp.archivedEvidence[pageRef].origin.original,hash);
 for(const row of [slow,fast]){
  assert.equal(row.origin.directionRevision,originalRevision);assert.equal(row.origin.task.turn,'Q2');assert.equal(row.origin.task.operation,sourceOp);
  assert.equal(row.origin.projectId,projectA);assert.equal(row.origin.attempt,1);
 }
 let other=await talk(projectB,0,subject.unrelated);
 other=await talk(projectB,other.serial,subject.unrelated,sourceOp);
 assert.equal(other.cp.discussionLog.at(-1).id,first.id);
 assert.equal((await execution(projectB,first.id)).delegations.length,0);
 assert.equal(comms(other).length,0);assert(!JSON.stringify(other.cp).includes(fastObservation));
 const reopened=await open(projectA);
 const saved=await api('POST','/api/save',{id:reopened.id,goal:reopened.goal,papers:reopened.papers,cp:reopened.cp,serial:reopened.serial});
 assert.equal(saved.cp.archivedEvidence[slow.ref].data.status,'running','正常保存必须返回账本里的实际进度');
 project=await talk(projectA,saved.serial,subject.partial);
 const partial=project.cp.discussionLog.at(-1);
 assert.match(partial.answer,/资源岗已核查资料目录/);
 assert(partial.cited.includes(fast.ref),'追问应能引用快岗已交的实际回执');
 assert(partial.cited.includes(pageRef),'原岗位读到的 PDF 原段应能被负责人回读和引用');
 project=await talk(projectA,project.serial,subject.revise);
 assert(project.cp.researchDirection.revision>originalRevision);
 const authoritative=project.cp.discussionLog.at(-1);
 gates.get(goal.slow).release.resolve();
 // A cold native host still has to execute the evidence read and publish its report after release.
 project=await poll(()=>open(projectA),p=>comms(p).find(r=>r.ref===slow.ref)?.data.status==='returned','原方向的岗位结果',90000);
 assert.equal(project.cp.researchDirection.direction,revisedDirection);
 assert.deepEqual(project.cp.discussionLog.find(turn=>turn.id===authoritative.id),authoritative);
 const oldTask=await execution(projectA,first.id);
 assert(oldTask.delegations.some(r=>r.ref===slow.ref&&r.status==='returned'));
 assert.equal((await execution(projectA,authoritative.id)).delegations.length,0);
 assert.equal(comms(project).find(r=>r.ref===slow.ref).origin.directionRevision,originalRevision);
 const slowReport=project.cp.archivedEvidence[slow.ref].data;
 assert.equal(slowReport.evidenceRefs.length,1);
 [fixedDiscussion]=slowReport.evidenceRefs;
 assert.match(fixedDiscussion,/^X:investigation\/[a-f0-9]{64}$/);
 assert.equal(slowReport.summary,lateObservation+' ['+fixedDiscussion+']');
 const historicalDiscussion=project.cp.archivedEvidence[fixedDiscussion];
 assert.equal(historicalDiscussion.origin.sourceRef,originalDiscussion);
 assert.equal(historicalDiscussion.origin.sourceKind,'discussion');
 assert.equal(historicalDiscussion.origin.projectId,projectA);
 assert.equal(historicalDiscussion.origin.turn,first.id);
 assert.equal(historicalDiscussion.origin.directionRevision,originalRevision);
 assert.equal(historicalDiscussion.data.question,subject.setup);
 assert.equal(historicalDiscussion.data.answer,'已记录此研究方向。');
 assert.equal(comms(await open(projectB)).length,0);

 project=await talk(projectA,project.serial,subject.unfinished);
 await waitForWorker(goal.unfinished,'后续调查没有开始');
 project=await open(projectA);
 const pending=comms(project).find(r=>r.data.title===goal.unfinished);
 assert.equal(pending.data.status,'running');
 // Only the cited passage still points to the original PDF when the user takes it off the attachment list.
 project=await api('POST','/api/save',{id:project.id,serial:project.serial,goal:project.goal,cp:project.cp,papers:[]});
 assert.equal(project.papers.length,0);
 const backup=await fetch(origin+'/api/export?id='+projectA);
 assert(backup.ok);
 const zip=new Uint8Array(await backup.arrayBuffer());
 const entries=unzipSync(zip);
 assert.equal(createHash('sha256').update(entries['originals/'+hash+'.pdf']).digest('hex'),hash,'原段引用须独立保住 ZIP 内 PDF 的原始字节');
 const manifest=JSON.parse(new TextDecoder().decode(entries['project.json']));
 assert.deepEqual(manifest.cp.archivedEvidence[fixedDiscussion],historicalDiscussion);
 const restored=await fetch(origin+'/api/restore',{method:'POST',headers:{'Content-Type':'application/zip'},body:zip});
 if(!restored.ok)throw Error('恢复失败 '+restored.status+' '+await restored.text());
 const copy=await restored.json();
 assert.notEqual(copy.id,projectA);assert.equal(copy.papers.length,0);
 assert.equal(copy.cp.archivedEvidence[pageRef].origin.original,hash);
 const original=await fetch(origin+'/originals/'+hash+'.pdf');
 assert(original.ok);assert.equal(createHash('sha256').update(Buffer.from(await original.arrayBuffer())).digest('hex'),hash);
 assert.equal(copy.cp.archivedEvidence[pending.ref].data.status,'interrupted');
 assert.deepEqual(copy.cp.archivedEvidence[fixedDiscussion],historicalDiscussion);
 const history=await talk(copy.id,copy.serial,subject.history);
 assert(history.cp.discussionLog.at(-1).cited.includes(fixedDiscussion));
 assert.equal(comms(await open(projectA)).find(r=>r.ref===pending.ref).data.status,'running');
 const interruptedWorker=gates.get(goal.unfinished);
 assert.equal(interruptedWorker.connection.destroyed,false,'宿主遇到强制退出时岗位仍与模型连接');
 await stop('SIGKILL');
 await bounded(interruptedWorker.disconnected.promise,'工作台已被强制终止，岗位仍占用已发出的模型请求',10000);
 await start();
 project=await open(projectA);
 assert.equal(project.cp.archivedEvidence[pending.ref].data.status,'interrupted');
 assert.equal(project.cp.archivedEvidence[fast.ref].data.summary,fastReport());
 assert.equal(project.cp.archivedEvidence[slow.ref].data.summary,slowReport.summary);
 assert.equal(workerStarts.get(goal.fast),1);assert.equal(workerStarts.get(goal.slow),1);assert.equal(workerStarts.get(goal.unfinished),1);
 assert(!JSON.stringify(project).includes(model.token));

 await talk(projectA,project.serial,subject.stop);
 await waitForWorker(goal.stop,'待撤回的调查没有开始');
 const cancellable=comms(await open(projectA)).find(row=>row.data.title===goal.stop);
 const wrongProject=await fetch(origin+'/api/delegations/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:projectB,ref:cancellable.ref})});
 assert.equal(wrongProject.status,404);
 assert.equal((await open(projectA)).cp.archivedEvidence[cancellable.ref].data.status,'running');
 await api('POST','/api/delegations/stop',{id:projectA,ref:cancellable.ref});
 gates.get(goal.stop).release.resolve();
 project=await poll(()=>open(projectA),p=>p.cp.archivedEvidence[cancellable.ref].data.status==='stopped','岗位实际退出');
 assert.notEqual(project.cp.archivedEvidence[cancellable.ref].data.summary,lateObservation);
 await api('POST','/api/delegations/stop',{id:projectA,ref:cancellable.ref});
 assert.equal(workerStarts.get(goal.stop),1);
 console.log('通过 · 真实 OpenCode 后台岗位独立接单，快岗回执可在慢岗办理时被下一问引用。切换项目、修订方向、备份恢复和撤回均保留原问归属。强制终止工作台后，岗位断开模型流，重启按原单恢复中断状态。');
}finally{
 allowBlock.resolve();finishWorker.resolve();
 for(const gate of gates.values())gate.release.resolve();
 try{await stop();}finally{
  llm.closeAllConnections();await new Promise(resolve=>llm.close(resolve));await rm(home,{recursive:true,force:true});
 }
}
