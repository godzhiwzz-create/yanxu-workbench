import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runResearchCommand} from '../bin/research.mjs';
import {runAgentCommand} from '../bin/agent.mjs';
import {lockRun} from '../bin/run-lock.mjs';
import {projectBoard,readBoardDetail} from '../app/workflow/board.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';

const root=new URL('../',import.meta.url);
const directory=await mkdtemp(join(tmpdir(),'research-agent-'));
const run=join(directory,'session.json'),reply=join(directory,'reply.json');
const call=options=>runAgentCommand({run,...options});
const checkpoint=async()=>JSON.parse(await readFile(run,'utf8'));
const roles=new Set();
const requested=new Set();
let correctedPreflight=false,checkedRaw=false,experimentCheckedRaw=false;
async function deliver(request,data,requestId=request.requestId){
  await writeFile(reply,JSON.stringify({requestId,data}));
  return call({reply});
}
// These test answers represent separate host deliveries. The engine owns facts and transitions.
function host({role,input}){
  roles.add(role);
  if(input.materials)return {notes:input.materials.filter(p=>!p.registeredNote).map(p=>({id:p.id,claim:p.title,limit:p.coverage})),
    select:['PROTOCOL'],scopeRequests:[{id:'PROTOCOL',scopes:['passage_001']}],synthesis:'查询要在同一负载下配对，工作负载覆盖范围限制了外推。'};
  if(input.notes)return {entries:input.notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'项目协议',tags:['查询计时']}))};
  if(input.goal && input.protocol)return {question:'两种索引的查询耗时有何差异？',rationale:'用同一查询配对降低工作负载差异。',
    support:'多数查询的耗时变小。',oppose:'多数查询的耗时变大。',uncertain:'差异随查询而变化。',
    expectations:input.requirements.map(r=>({key:r.key,expect:'根据本批配对观测验证。'}))};
  if(input.directory)return {refs:[input.directory.find(entry=>entry.ref==='PROTOCOL@1/passage_001').ref]};
  if(input.context && input.evidence)return {answer:'比较应限于同一查询及协议规定的计时条件。 [PROTOCOL@1/passage_001]',cited:input.evidence.map(e=>e.ref)};
  if(input.objective)return {executionRequest:'在已冻结的查询对照表上逐项核查。',checks:['核对样本、批次和单位。'],returnNeeds:['原始记录与配对统计。'],returnMeasures:[{op:'artifacts',paths:['observation/rows','observation/metrics']}]};
  if(input.localFacts){
    assert.equal(input.order.id,'R1');
    assert.equal(input.order.parentId,'W1');
    assert.equal(input.order.planRef,'P1@3');
    assert.deepEqual(input.order.returnNeeds,['原始记录与配对统计。']);
    if(input.formatCorrection)correctedPreflight=true;
    return {ready:input.formatCorrection?true:'true',reason:'记录的批次和对象数与原协议一致。',retain:['原始记录和统计表。'],returnCriteria:[{key:'R1-D1',expected:{op:'artifacts',paths:['observation/metrics','observation/rows']}}]};
  }
  if(input.measurement){
    assert.equal(role,'experiment');
    assert.equal(input.order.id,'W1');
    assert.equal(input.reference,'R1');
    if(!input.objectEvidence){
      assert(input.objectDirectory.ids.includes('Q02'));
      return {requestObjects:['Q02','missing']};
    }
    assert.deepEqual(input.objectEvidence.rows.map(row=>[row.id,row.delta,row.outcome]),[['Q02',1,'worsened']]);
    assert.deepEqual(input.objectEvidence.missing,['missing']);
    experimentCheckedRaw=true;
    return {items:input.requirements.map(({key})=>({key,finding:'使用封存数据。',interpretation:'根据逐行及汇总对照解释。'})),limit:'仅适用于该批观测。'};
  }
  if(input.preRegistered){
    if(!input.objectEvidence)return {requestObjects:['Q02']};
    assert.equal(input.objectEvidence.rows[0].id,'Q02');
    checkedRaw=true;
    return {accept:true,conclusion:'本批配对差量有正有负。',limit:'只代表所测工作负载。',reason:'已核对冻结要求和一条原始观测。',nextQuestion:'其他批次方向是否一致？'};
  }
  if(input.experimentId)return {claim:input.summary,limit:input.scope,tags:['项目观测']};
  if(input.prior)return {question:'其他批次是否有同样的差异？',prediction:'考察平均差量方向能否重现。',priorEvidence:input.prior.summary,stop:'所有批次完成后停止。'};
  throw Error('意外岗位请求：'+role+' '+Object.keys(input));
}
async function complete(state){
  for(let i=0;state.status==='needs_role';i++){
    assert(i<20);
    const {request}=state;
    assert(!requested.has(request.requestId),'另一次调用复用了旧回单身份');
    requested.add(request.requestId);
    assert.deepEqual(await call({}),state,'恢复应返回完全相同的请求');
    for(const file of request.policyFiles)assert.match(await readFile(new URL(file,root),'utf8'),/^# /);
    const routed=await call({route:true});
    const envelope=routed.request;
    assert.deepEqual(Object.keys(envelope).sort(),['agent','replyFile','requestFile','requestId','role',...(request.role==='knowledge'?['service']:[])]);
    assert.equal(envelope.role,request.role);
    assert.equal(envelope.requestId,request.requestId);
    assert.equal(envelope.agent,['knowledge','director'].includes(request.role)?null:'research-'+request.role);
    if(request.role==='knowledge')assert.equal(envelope.service,'shared-knowledge');
    if(envelope.agent){
      const definition=await readFile(new URL('.qoder/agents/'+envelope.agent+'.md',root),'utf8');
      assert(definition.includes('name: '+envelope.agent+'\n'));
      assert(definition.includes('tools: Read, Write\n'));
      for(const file of request.policyFiles)assert(definition.includes(file));
    }
    const packet=JSON.parse(await readFile(envelope.requestFile,'utf8'));
    assert.deepEqual(packet,{...request,replyFile:envelope.replyFile});
    if(process.platform!=='win32')assert.equal((await stat(envelope.requestFile)).mode & 0o077,0);
    await writeFile(envelope.replyFile,JSON.stringify({requestId:packet.requestId,data:host(packet)}));
    const result=await call({reply:envelope.replyFile,route:true});
    state=result.status==='needs_role'?await call({}):result;
  }
  assert.equal(state.status,'waiting');
  return state;
}

const fetchLease=globalThis.fetch;
globalThis.fetch=()=>{throw Error('本机宿主接力不应调用网络');};
try{
  await cp(fileURLToPath(new URL('examples/paired-latency',root)),join(directory,'sample'),{recursive:true});
  const project=join(directory,'sample/project.json');
  const source=JSON.parse(await readFile(project,'utf8'));
  const bare=join(directory,'sample/reading.json');
  await writeFile(bare,JSON.stringify({...source,experiment:null}));
  const exported=join(directory,'fresh-checkpoint.json');
  await writeFile(exported,JSON.stringify(createWorkflow({experiment:null}).snapshot()));
  await assert.rejects(runAgentCommand({run:exported}),/项目清单/);
  assert.equal((await runAgentCommand({run:exported,project:bare})).request.role,'director');
  let state=await call({project:bare});
  assert.equal(state.request.role,'director');
  assert.equal((await checkpoint()).audit.length,0);
  const frozen=await readFile(run,'utf8');
  await assert.rejects(runResearchCommand({resume:run}),/回到原宿主会话完成当前交付/);
  await assert.rejects(runResearchCommand({resume:run,ask:'能否继续？'}),/回到原宿主会话完成当前交付/);
  await assert.rejects(deliver(state.request,{},'other-run'),/身份已过期/);
  await assert.rejects(deliver(state.request,{}));
  await assert.rejects(call({approve:true}),/仍待回单/);
  assert.equal(await readFile(run,'utf8'),frozen);
  const unlock=lockRun(run+'.lock');
  try{await assert.rejects(call({}),/加锁/);}finally{unlock();}
  const signature=state.request.requestId;
  const hold={outcome:'decision',reason:'先确认时钟口径。',evidence:['PROTOCOL'],nextOwner:'director',nextAction:'确认相同计时边界。'};
  state=await deliver(state.request,hold);
  assert.equal(state.phase,'role_hold');
  assert.equal(state.handoff.reason,hold.reason);
  await assert.rejects(call({reply}),/身份已过期/);
  state=await call({resolution:'确认两侧记录采用同一计时边界。'});
  assert.notEqual(state.request.requestId,signature);
  assert.equal(state.request.input.handoff.reason,hold.reason);
  state=await complete(state);
  assert.equal(state.phase,'awaiting_data');
  assert.equal(state.plan.revision,1);
  await assert.rejects(call({approve:true}),/补交/);
  const changed=join(directory,'sample/changed.json');
  await writeFile(changed,JSON.stringify({...source,goal:'另一个研究问题'}));
  await assert.rejects(call({project:changed}),/原运行/);
  state=await complete(await call({project}));
  assert.equal(state.phase,'awaiting_approval');
  assert.equal(state.plan.revision,2);
  assert(!(await checkpoint()).database.orders.some(o=>o.id==='W1'));
  // A held R1 may explicitly ask a named colleague for evidence. The colleague cannot accept the order.
  {
    const consultationRun=join(directory,'consultation.json'),file=join(directory,'consultation.reply.json');
    const cp=await checkpoint();
    cp.phase='role_hold';cp.handoff={outcome:'decision',role:'resources',task:'preflight',resumePhase:'preflight',reason:'核对时窗',nextAction:'从登记原段确认口径',nextOwner:'knowledge',evidence:['PROTOCOL@1/passage_001']};
    await writeFile(consultationRun,JSON.stringify(cp));
    const consult=opts=>runAgentCommand({run:consultationRun,...opts});
    const ticket=await consult({consult:true});
    assert.equal(ticket.request.role,'knowledge');
    assert.deepEqual(ticket.request.input.evidence.map(e=>e.ref),cp.handoff.evidence);
    const send=async data=>{await writeFile(file,JSON.stringify({requestId:ticket.request.requestId,data}));return consult({reply:file});};
    await assert.rejects(send({resolved:true,summary:'虚构',cited:['other']}),/实际取回/);
    const reply=await send({resolved:true,summary:'按原文采用同一时窗',cited:cp.handoff.evidence});
    assert.equal(reply.handoff.consultation.role,'knowledge');
    assert.equal(reply.phase,'role_hold');
    assert.equal((await consult({consult:true})).handoff.consultation.summary,'按原文采用同一时窗');
    const discussion=await consult({ask:'哪一岗已核过时窗？'});
    assert.deepEqual(discussion.request.input.context.handoff.consultation.cited,cp.handoff.evidence);
    await writeFile(file,JSON.stringify({requestId:discussion.request.requestId,data:{outcome:'decision',reason:'等负责人确认',nextAction:'回读核对',nextOwner:'resources',evidence:cp.handoff.evidence}}));
    const heldTurn=await consult({reply:file});
    assert.deepEqual(heldTurn.discussion.handoff.evidence,cp.handoff.evidence);
    assert.equal(heldTurn.discussion.handoff.nextOwner,'resources');
    // Only a brief catalogue entry is passed until the director actually selects the old discussion.
    const stored=JSON.parse(await readFile(consultationRun,'utf8'));
    for(let i=2;i<=5;i++)stored.discussionLog.push({id:'Q'+i,question:'周会 '+i,answer:'其他进展 '+i,cited:[]});
    await writeFile(consultationRun,JSON.stringify(stored));
    const selectOld=await consult({ask:'回到 Q1 的核对过程，说明是哪位接手？'});
    assert(selectOld.request.input.directory.some(e=>e.ref==='X:discussion/Q1'));
    assert(!selectOld.request.input.context.recent.some(e=>e.question===heldTurn.discussion.question));
    await writeFile(file,JSON.stringify({requestId:selectOld.request.requestId,data:{refs:['X:discussion/Q1']}}));
    const readOld=await consult({reply:file});
    assert.equal(readOld.request.input.evidence[0].data.question,heldTurn.discussion.question);
    assert.deepEqual(readOld.request.input.evidence[0].data.handoff,heldTurn.discussion.handoff);
  }
  const before=await checkpoint();
  state=await complete(await call({ask:'现有协议支持怎样的比较？'}));
  assert.deepEqual(state.discussion.cited,['PROTOCOL@1/passage_001']);
  assert.deepEqual(state.discussion.calls.map(c=>c.task),['discussion.select','discussion.answer']);
  assert.deepEqual((await checkpoint()).database,before.database);
  state=await complete(await call({amend:'单列 Q02 与整体差量。',revision:'2'}));
  assert.equal(state.plan.revision,3);
  await assert.rejects(call({approve:true,revision:'2'}),/版本/);
  state=await complete(await call({approve:true,revision:'3'}));
  assert.equal(state.phase,'next_proposal');
  assert.equal(state.archive.id,'E1');
  assert(correctedPreflight && checkedRaw && experimentCheckedRaw);
  const archived=await checkpoint();
  const experimentRead=archived.audit.find(a=>a.role==='experiment'&&a.evidenceRead);
  assert.deepEqual(experimentRead.evidenceRead,{ref:'R1',batch:archived.experiment.batches[0].id,ids:['Q02'],missing:['missing']});
  assert(experimentRead.inputRefs.includes('R1/observation/rows/Q02'));
  assert.equal(archived.database.orders.find(o=>o.id==='W1').planRef,'P1@3');
  assert.equal(archived.database.experiments[0].metrics.meanDelta,-3);
  assert.equal(readBoardDetail(archived,'R1/observation/rows/Q02').data.delta,1);
  assert.equal(projectBoard(archived).phase,'next_proposal');
  assert(archived.audit.every(a=>a.model==='host-agent' && a.role===a.policy.role && a.policy.roleSha256.length===64));
  assert.deepEqual([...roles].sort(),['director','experiment','knowledge','resources']);
  assert(!Object.hasOwn(archived,'agentSession'));
  state=await complete(await call({correct:'只比较配对的同一查询，外推仍待核实。',revision:'1'}));
  assert.equal(state.next.observationRef,'OBS-E1@2');
  state=await complete(await call({next:true}));
  assert.equal(state.phase,'awaiting_approval');
  assert.equal(state.plan.prior.observation.revision,2);
  assert.equal(state.plan.id,'P2');
  assert(!(await checkpoint()).database.orders.some(o=>o.id==='W2'));
  // A distinct run can consume the real accepted knowledge registrations.
  const reused=await runAgentCommand({project,library:[run],run:join(directory,'other.json')});
  assert(reused.request.input.materials.every(p=>p.registeredNote));
  console.log('通过 · 本机宿主四岗接力、重启取回、重复回单、拒收补件、协议重审、取证讨论、多次模型调用、原表、归档、下一轮及知识复用。');
}finally{
  globalThis.fetch=fetchLease;
  await rm(directory,{recursive:true,force:true});
}
