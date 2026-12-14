import {roles} from '../app/workflow/roles.mjs';
import {forkResearch,experimentOrigin} from '../app/workflow/vault.mjs';
import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createWorkflow,runUntilDecision} from '../app/workflow/engine.mjs';
import {applyWidgetChange,readWidget} from '../app/workflow/widgets.mjs';
import {directorHandoffDecision,handoffReference} from '../app/workflow/handoff.mjs';
import {recordResearchDirection} from '../app/workflow/research-direction.mjs';
import {interruptedDecisionTurn,directorDispatchDecision,planDecisionContext,dispatchView,dispatchReceipt,preparePlan} from '../app/workflow/plan-dispatch.mjs';
import {formalPlanMandates} from '../app/workflow/plan-mandate.mjs';
import {projectBoard,readBoardDetail} from '../app/workflow/board.mjs';
import {freezeReturnCriteria,resourceReturns,pairedCountConflict} from '../app/workflow/measurements.mjs';
import {pairedValues,pairedReplayScript} from '../app/workflow/adapters/paired-values.mjs';

const rows=[{id:'零件 一',baseline:12,candidate:9},{id:'零件二',baseline:10,candidate:12},{id:'零件三',baseline:5,candidate:5}];
const experiment={type:'paired-values',metric:'加工耗时',unit:'秒',better:'lower',batches:[
 {id:'第一批',rows},
 {id:'第二批',rows:rows.map((r,i)=>({...r,candidate:[12,9,3][i]}))},
 {id:'复查',rows:rows.map((r,i)=>({...r,candidate:[14,8,4][i]}))}
]};
const expectedStats=[[26/3,-1/3,1,1,1],[8,-1,2,1,0],[26/3,-1/3,2,0,1]];
const papers=[{id:'timing',title:'计时说明',url:'https://example.org/timing',sourceKind:'使用者提供的阅读文本',abstract:'固定机器与负载，成对记录加工时长。',coverage:'本次提供的计时方法说明全文'}];
const goal='比较同件加工的用时变化';
async function invoke({input}){
 let data;
 if(input.materials){
  assert(input.materials[0].availableScopes.includes('passage_001'));
  data={notes:[{id:'timing',claim:'同一零件对照加工用时',limit:'只说明计时方法'}],select:['timing'],
   scopeRequests:[{id:'timing',scopes:['passage_001']}],synthesis:'以零件为配对单位，先约定什么叫改善。'};
 }
 else if(input.notes)data={entries:[{...sampleKnowledge(input.notes[0]),id:'timing',kind:'读本',tags:['计时']}]};
 else if(input.protocol && input.goal){
  assert(!JSON.stringify(input.protocol).includes('零件 一'));
  assert.equal(input.evidence[0].scopes.passage_001.body,papers[0].abstract);
  data={question:'配对加工时长是否缩短？',rationale:'在同件和相同计时方法下对照。',expectations:input.requirements.map(r=>({key:r.key,expect:'对照同一零件的用时差量。'})),
   support:'候选用时下降。',oppose:'候选用时增加。',uncertain:'方向不一致。'};
 }else if(input.objective)data={executionRequest:'核对并计算本批加工记录。',checks:['配对与单位'],returnNeeds:['封存原表及统计'],returnMeasures:[{op:'artifacts',paths:['observation/rows','observation/metrics']}]};
 else if(input.localFacts){
  assert.equal(input.order.protocol.dataSha256,input.localFacts.verified.dataSha256);
  assert(!JSON.stringify(input.localFacts).includes('零件 一'));
  data={ready:true,reason:'已核对批次、指标和配对数。',retain:['原表、记录及汇总'],returnCriteria:[{key:input.order.id+'-D1',expected:{op:'artifacts',paths:['observation/metrics','observation/rows']}}]};
 }else if(input.measurement)data={items:input.requirements.map(({key})=>({key,finding:'拟写',interpretation:'按预期比较。'})),limit:'只适用于本批'};
 else if(input.preRegistered && !input.objectEvidence)data={requestObjects:['零件 一','缺行']};
 else if(input.objectEvidence){
  const raw=experiment.batches.find(b=>b.id===input.objectEvidence.batch).rows[0];
  const delta=raw.candidate-raw.baseline;
  assert.deepEqual(input.objectEvidence.rows,[{...raw,delta,outcome:delta===0?'unchanged':(input.preRegistered.protocol.better==='higher')===(delta>0)?'improved':'worsened'}]);
  assert.deepEqual(input.objectEvidence.missing,['缺行']);
  data={accept:true,conclusion:'同件加工差量有正有负。',limit:'这组描述性配对观测。',nextQuestion:'另一个批次是否一致？',reason:'原表可核对。'};
 }else if(input.experimentId)data={claim:'本批耗时改善方向分化。',limit:'仅限该批配对观测。',tags:['计时']};
 else if(input.prior)data={question:input.nextBatch?'继续另一批。':'本次输入到此。',prediction:'考察变化方向。',priorEvidence:input.prior.summary,stop:'批次用尽时停止。'};
 else throw Error('未知输入');
 return {data,model:'本地模拟 / 自有研究验收',usage:{}};
}
let sample=0;
// An older probe can report very few free pages. Keep the protocol and allow the verified CPU trial.
const inspectHardware=async()=>({cpuModel:'测试 CPU',sample:++sample,platform:'darwin',totalMemoryBytes:32*2**30,freeMemoryBytes:1024});
const checkResourceInputs=async args=>{
 const {input}=args;
 if(input.protocol&&input.goal||input.objective)assert.equal(input.localHardware.cpuModel,'测试 CPU');
 if(input.localFacts)assert.equal(input.localFacts.localHardware.sample,sample);
 for(const device of [input.localHardware,input.previousPlan?.localHardware,input.localFacts?.localHardware,input.preRegistered?.localHardware].filter(Boolean)){
  assert.equal(device.availableMemoryBytes,null);assert.equal(device.totalMemoryGiB,32);
  assert.equal(device.memoryPressure,null);assert.match(device.memorySummary,/瞬时空闲 <0\.01 GiB/);
  assert(device.freeMemoryGiB>0&&device.freeMemoryGiB<0.01);
 }
 return invoke(args);
};
let flow=createWorkflow({experiment:null,invoke:checkResourceInputs,inspectHardware});
const move=async phase=>{for(let i=0;i<15&&flow.phase!==phase;i++)await flow.step();assert.equal(flow.phase,phase);};
const resume=()=>{flow=createWorkflow({checkpoint:JSON.parse(JSON.stringify(flow.snapshot())),invoke:checkResourceInputs,inspectHardware});};
await flow.step({papers,goal});await move('awaiting_data');
const branchBeforeFirst=forkResearch(structuredClone(flow.snapshot()),'restored-project');
assert.notEqual(experimentOrigin(branchBeforeFirst,{}),experimentOrigin(flow.snapshot(),{}));
assert.equal(flow.snapshot().outputs.plan.protocol.executor,'unconfigured');
assert.equal(flow.snapshot().outputs.plan.revision,1);
assert.equal(flow.snapshot().database.knowledge[0].scopes.passage_001.sourceKind,papers[0].sourceKind);
await assert.rejects(flow.step({approve:true}));
await assert.rejects(flow.step({experiment,approve:true}));
resume();await flow.step({experiment});
assert.equal(flow.phase,'awaiting_approval');assert.equal(flow.snapshot().outputs.plan.revision,2);
assert.equal(flow.snapshot().commits[0].experiment,null);
const cfg=flow.snapshot().commits.at(-1).experiment;
assert.deepEqual(cfg,{type:'paired-values',metric:'加工耗时',unit:'秒',better:'lower',batchCount:3});
const unknown='按未知工厂分组比较';
await flow.step({amendment:{text:unknown}});
for(let n=1;n<=3;n++){
 if(n>1){await flow.step({nextRound:true});assert.equal(flow.phase,'awaiting_approval');}
 await flow.step({approve:true});await move('execute');
 const frozen=flow.snapshot();
 assert(frozen.outputs.plan.localHardware.sample<frozen.audit.findLast(c=>c.task==='preflight').localFacts.localHardware.sample);
 assert.equal(readBoardDetail(frozen,'localFacts/batch/'+n).data.localHardware.availableMemoryBytes,null);
 assert.equal(projectBoard(frozen).plans.at(-1).localHardware.totalMemoryGiB,32);
 const replaced=structuredClone(frozen);
 replaced.experiment.batches[n-1].rows[0].candidate++;
 await assert.rejects(createWorkflow({checkpoint:replaced,invoke}).step(),/冻结/);
 resume();
 await flow.step();await move('next_proposal');
 const cp=flow.snapshot(),r=cp.database.orders.find(o=>o.id==='R'+n).report;
 assert.equal(r.executionReceipt.executor,'paired-values-v1');assert.equal(r.observation.batch,experiment.batches[n-1].id);
 const device=readBoardDetail(cp,'R'+n+'/executionReceipt').data.device;
 if(device.totalMemoryBytes)assert.equal(device.totalMemoryGiB,Number((device.totalMemoryBytes/2**30).toFixed(2)));
 assert(!Object.hasOwn(device,'freeMemoryBytes'));
 const metrics=r.observation.metrics;
 assert.deepEqual([metrics.n,metrics.baselineMean,metrics.candidateMean,metrics.meanDelta,metrics.improved,metrics.unchanged,metrics.worsened],[3,9,...expectedStats[n-1]]);
 assert(!Object.hasOwn(r.observation,'arms'));
 assert.equal(cp.outputs.next.nextBatch,n<3?n+1:null);
 const e=cp.database.experiments.find(x=>x.id==='E'+n);
 assert.deepEqual(e.metrics,metrics);assert.equal(e.items.find(x=>x.question===unknown).status,'unmeasured');
 if(n===1)await flow.step({correction:{text:'核对平均差量单位为秒。',evidenceRefs:['R1/observation/metrics/meanDelta']}});
 await assert.rejects(flow.step({experiment}),/冻结/);
}
await assert.rejects(flow.step({nextRound:true}),/后续批次/);
const branchAfterArchive=forkResearch(structuredClone(flow.snapshot()),'second-copy');
assert.equal(experimentOrigin(branchAfterArchive,branchAfterArchive.database.experiments[0]),flow.snapshot().runId);
assert.equal(experimentOrigin(branchAfterArchive,{}),'second-copy');
const one=pairedValues({...experiment,better:'higher',batches:[experiment.batches[0]]});
const out=one.run(await one.protocol(1));
assert.equal(out.rows[0].outcome,'worsened');
assert.deepEqual(one.measure({question:'报告平均差量'},out,'R1').evidenceRefs,['R1/observation/metrics/meanDelta']);
assert.deepEqual(one.measure({question:'核对配对“零件 一”'},out,'R1').evidenceRefs,['R1/observation/rows/零件 一']);
const proposalSeed=createWorkflow({experiment}).snapshot();
proposalSeed.pendingPlanRequest='基线为 A，候选为 B，按候选减基线回报。';
const configured=createWorkflow({checkpoint:proposalSeed,invoke:async args=>{
 if(args.task===roles.director.propose)assert.equal(args.input.researcherRequest,proposalSeed.pendingPlanRequest);
 return invoke(args);
}});
await configured.step({papers,goal});await configured.step();await configured.step();
assert.equal(configured.phase,'awaiting_approval');
assert.equal(configured.snapshot().outputs.plan.revision,1);
assert.equal(configured.snapshot().outputs.plan.researcherRequest,proposalSeed.pendingPlanRequest);
assert.equal(configured.snapshot().pendingPlanRequest,undefined);
assert.deepEqual(configured.snapshot().commits[0].experiment,cfg);
for(const bad of [
 {...experiment,better:'sideways'},{...experiment,batches:[]},{...experiment,batches:[{id:'D',rows:[rows[0],rows[0]]}]},
 {...experiment,batches:[{id:'D',rows:[{...rows[0],baseline:Infinity}]}]},
 {...experiment,batches:[{id:'D',rows:[{...rows[0],id:'unsafe/path'}]}]},
 {type:'arbitrary-code',script:'1+1'}
])assert.throws(()=>createWorkflow({experiment:bad,invoke}));
const example=process.argv.indexOf('--write-example');
if(example!==-1)await writeFile(process.argv[example+1],JSON.stringify(flow.snapshot(),null,2)+'\n',{flag:'wx'});
// A protocol revision binds the director, executor, original row, archive and historical replay.
const requestedDirection={better:'higher',expectedRevision:1};
const revisingInvoke=async args=>{
 if(args.input.amendment?.better){
  assert.equal(args.input.protocol.better,args.input.amendment.better);
  assert.match(args.input.protocol.boundary,/越高越好/);
  assert.equal(args.input.previousPlan.protocol.better,'lower');
 }
 return invoke(args);
};
flow=createWorkflow({checkpoint:configured.snapshot(),invoke:revisingInvoke});
const beforeRevision=flow.snapshot(),oldPlan=beforeRevision.outputs.plan;
for(const amendment of [
 {better:'higher'}, {...requestedDirection,expectedRevision:2}, {...requestedDirection,better:'other'},
 {...requestedDirection,text:'追加回报'}, {...requestedDirection,better:'lower'}, {text:'测耗时',unit:'分钟'}
]){
 await assert.rejects(flow.step({amendment}));
 assert.deepEqual(flow.snapshot(),beforeRevision);
}
await flow.step({amendment:requestedDirection});
const amended=flow.snapshot().outputs.plan;
assert.equal(flow.phase,'awaiting_approval');
assert.equal(amended.revision,2);
assert.deepEqual(amended.requirements,oldPlan.requirements);
assert.notEqual(amended.protocol.dataSha256,oldPlan.protocol.dataSha256);
assert.equal(projectBoard(flow.snapshot()).plans.at(-1).protocol.better,'higher');
await assert.rejects(flow.step({approve:true,expectedRevision:1}),/当前版本/);
await flow.step({amendment:{text:'报告候选均值',expectedRevision:2}});
assert.deepEqual(flow.snapshot().outputs.plan.protocol,amended.protocol);
flow=createWorkflow({checkpoint:JSON.parse(JSON.stringify(flow.snapshot())),invoke});
await flow.step({approve:true,expectedRevision:3});await move('next_proposal');
const changed=flow.snapshot(),work=changed.database.orders.find(o=>o.id==='W1');
const observation=changed.database.orders.find(o=>o.id==='R1').report.observation;
assert.equal(work.planRef,'P1@3');
const [amendedMandate]=formalPlanMandates(changed);
assert.equal(amendedMandate.objective,work.goal);
assert.equal(amendedMandate.ref,'P1@3');assert.equal(amendedMandate.state,'completed');
assert.deepEqual(amendedMandate.orderRefs,['W1','R1','K2']);assert.equal(amendedMandate.archiveRef,'E1');
assert(amendedMandate.requirements.some(r=>r.question==='报告候选均值'));
assert.equal(work.protocol.better,'higher');
assert.deepEqual(observation.rows.map(r=>r.outcome),['worsened','improved','unchanged']);
assert.deepEqual(changed.database.experiments[0].metrics,observation.metrics);
assert.match(changed.database.experiments[0].items.find(r=>r.key==='direction').finding,/越高越好/);
const replayDir=await mkdtemp(join(tmpdir(),'yanxu-direction-replay-'));
try{
 const backup=join(replayDir,'project.json'),script=join(replayDir,'replay.mjs');
 await writeFile(backup,JSON.stringify({cp:changed}));
 for(const plan of [oldPlan,amended]){
  await writeFile(script,pairedReplayScript(plan.protocol));
  const result=JSON.parse(execFileSync(process.execPath,[script,backup],{cwd:new URL('../',import.meta.url),encoding:'utf8'}));
  assert.equal(result.metrics.better,plan.protocol.better);
  assert.equal(result.rows[0].outcome,plan===oldPlan?'improved':'worsened');
 }
}finally{await rm(replayDir,{recursive:true,force:true});}
await flow.step({nextRound:true});
assert.equal(flow.snapshot().outputs.plan.protocol.better,'higher');
await flow.step({approve:true,expectedRevision:1});await move('next_proposal');
assert.equal(flow.snapshot().database.experiments[1].metrics.worsened,2);
assert.deepEqual(flow.snapshot().database.experiments[0],changed.database.experiments[0]);
// A trusted host can extend the capability through its own factory and restore the same type.
// One version-bound grant covers both worker orders, an internal evidence query, and archiving.
// Stopping once the executor has delivered still leaves just one raw result on continuation.
{
 const local={cp:configured.snapshot()},ref='P1@1',grant={source:'plan_control',scope:'execute',planRef:ref};
 let prepCalls=0,probeCalls=0;
 const prepOptions={project:local,ref,authorization:grant,inspect:async()=>{
  if(!probeCalls++)throw Error('设备连接暂时中断');
  return {logicalCpus:2};
 },save(){},invoke:async({role})=>{if(role==='experiment')prepCalls++;return {data:{summary:'配对输入与测量口径可核。'}};}};
 await assert.rejects(preparePlan(prepOptions),/设备连接暂时中断/);
 const [blocked]=formalPlanMandates(local.cp);
 assert.equal(blocked.state,'blocked');assert.deepEqual(blocked.orderRefs,['WP1-1','RP1-1']);
 assert.equal(local.cp.phase,'awaiting_approval');assert.deepEqual(local.cp.planAuthorization,grant);
 local.cp=JSON.parse(JSON.stringify(local.cp));
 await preparePlan(prepOptions);
 const [prepared]=formalPlanMandates(local.cp);
 assert.equal(prepared.ref,blocked.ref);assert.equal(prepared.state,'waiting');assert.equal(prepared.archiveRef,null);
 assert.equal(prepared.objective,local.cp.outputs.plan.question);
 const revised=createWorkflow({checkpoint:structuredClone(local.cp),invoke});
 await revised.step({amendment:{better:'higher',expectedRevision:1}});
 const other={cp:revised.snapshot()};
 await preparePlan({...prepOptions,project:other,ref:'P1@2',authorization:{...grant,planRef:'P1@2'},
  invoke:async({input})=>{
   assert.deepEqual(input.mandate,{ref:'P1@2',owner:'experiment'});
   assert.equal(input.question,other.cp.outputs.plan.question);
   return {data:{summary:'按修订后的比较方向完成准备。'}};
  }});
 const versions=formalPlanMandates(other.cp);
 assert.deepEqual(versions.map(m=>[m.ref,m.state,m.orderRefs]),[
  ['P1@2','waiting',['WP1-2','RP1-2']],['P1@1','superseded',['WP1-1','RP1-1']]
 ]);
 assert.notEqual(versions[0].boundary,versions[1].boundary);
 assert.equal(prepCalls,1);
 const controller=new AbortController();
 let last,asked=false,consults=0,executions=0,available=false;
 const worker=async args=>{
  if(args.input.from==='experiment'){
   consults++;assert.equal(args.role,'resources');
   assert.equal(args.input.orderId,'W1');
   if(!available)return {data:{summary:'原表复核尚未完成',cited:[],resolved:false}};
   return {data:{summary:'回执原表保留本批配对数。',cited:['R1/observation/metrics'],resolved:true}};
  }
  if(args.input.measurement){
   if(!asked){
    asked=true;return {data:{outcome:'blocked',reason:'需要原表计数',nextOwner:'resources',nextAction:'核对本批配对数',evidence:[]}};
   }
   assert.equal(args.input.handoffEvidence[0].data.n,rows.length);
  }
  return invoke(args);
 };
 const run=createWorkflow({checkpoint:local.cp,invoke:worker,onCheckpoint:async c=>{
  last=c;if(c.phase==='report'){executions++;controller.abort();}
 }});
 await assert.rejects(runUntilDecision(run,{approve:true,expectedRevision:1},controller.signal),{name:'AbortError'});
 const resumeContext=planDecisionContext(last,'按原方向恢复报告');
 assert.equal(directorDispatchDecision(resumeContext,last,{planRef:'P1@1',scope:'execute'}).scope,'execute');
 assert.throws(()=>directorDispatchDecision(resumeContext,last,{planRef:'P1@1',scope:'prepare'}),/执行范围/);
 const raw=structuredClone(last.database.orders.find(o=>o.id==='R1').report);
 assert.equal(raw.observation.rows.length,rows.length);
 const restoreFlow=c=>createWorkflow({checkpoint:JSON.parse(JSON.stringify(c)),invoke:worker,
  onCheckpoint:async state=>{if(state.phase==='execute')executions++;}});
 let resumeFlow=restoreFlow(last);
 await runUntilDecision(resumeFlow);
 assert.equal(resumeFlow.phase,'role_hold');assert.equal(consults,1);
 resumeFlow=restoreFlow(resumeFlow.snapshot());
 await runUntilDecision(resumeFlow,{});
 assert.equal(resumeFlow.phase,'role_hold');assert.equal(consults,2);
 available=true;resumeFlow=restoreFlow(resumeFlow.snapshot());
 await runUntilDecision(resumeFlow,{});
 const complete=resumeFlow.snapshot();
 assert.equal(complete.phase,'next_proposal');
 assert.deepEqual(complete.database.experiments.map(e=>e.id),['E1']);
 const receipt=dispatchReceipt(complete,'execute');
 const [done]=formalPlanMandates(complete);
 assert.equal(done.state,'completed');assert.equal(done.ref,prepared.ref);
 assert.deepEqual(done.orderRefs,['WP1-1','RP1-1','W1','R1','K2']);assert.equal(done.archiveRef,'E1');
 const legacy=structuredClone(complete);
 for(const step of legacy.database.orders)delete step.planRef;
 delete legacy.database.orders.find(o=>o.id==='K2').parentId;
 delete legacy.database.experiments[0].planRef;
 assert.deepEqual(formalPlanMandates(legacy),[done]);
 assert.match(receipt,/P1@1 已归档为 E1/);
 assert.match(receipt,/已封存 3 行观测/);assert.doesNotMatch(receipt,/未启动实验/);
 for(const id of ['W1','R1'])assert.deepEqual(complete.database.orders.find(o=>o.id===id).authorization,grant);
 assert.deepEqual(complete.database.orders.find(o=>o.id==='R1').report,raw);
 assert.equal(consults,3);assert.equal(executions,1);
 const human=createWorkflow({checkpoint:last,invoke:async()=>({data:{outcome:'decision',nextOwner:'researcher',reason:'是否改变冻结的对照条件',nextAction:'决定新比较口径',evidence:['R1/observation/metrics']}})});
 await runUntilDecision(human);
 assert.equal(human.phase,'role_hold');assert.equal(human.snapshot().handoff.nextOwner,'researcher');
 assert.equal(human.snapshot().database.experiments.length,0);
 await assert.rejects(runUntilDecision(createWorkflow({checkpoint:human.snapshot(),invoke:assert.fail}),{}),/等待有依据/);
 const holding=human.snapshot(),question='沿原方向保留当前对照';
 const choice={handoffRef:handoffReference(holding),kind:'direction',resolution:'沿冻结对照作比较',refs:['R1/observation/metrics']};
 assert.throws(()=>directorHandoffDecision(holding,{...choice,handoffRef:'old'},{question}),/核对当前/);
 assert.throws(()=>directorHandoffDecision(holding,{...choice,refs:['unknown']},{question}),/可回读/);
 assert.throws(()=>directorHandoffDecision(holding,choice,{question}),/方向选择/);
 recordResearchDirection(holding,{direction:'比较原对照',mode:'proceed'},{question,operation:'continue-original'});
 const directorResolution=directorHandoffDecision(holding,choice,{question,operation:'continue-original'});
 let checked=false;
 const renewed=createWorkflow({checkpoint:holding,invoke:task=>{
  if(task.input.directorResolution){
   checked=true;assert.equal(task.input.handoffEvidence[0].data.n,rows.length);
   assert.equal(task.input.directorResolution.actor,'director');assert.equal(task.input.resolution,choice.resolution);
  }
  return invoke(task);
 }});
 await runUntilDecision(renewed,{directorResolution});
 assert(checked);assert.equal(renewed.phase,'next_proposal');
 assert.deepEqual(renewed.snapshot().database.orders.find(o=>o.id==='R1').report,raw);
 assert(renewed.snapshot().audit.some(call=>call.directorResolution?.handoffRef===choice.handoffRef));
 assert.equal(directorHandoffDecision(human.snapshot(),{...choice,kind:'operational',resolution:'保留原对照，从原表复核'},{question}).kind,'operational');
 const nonhuman={...holding,handoff:{...holding.handoff,nextOwner:'resources',outcome:'blocked'}};
 assert.throws(()=>directorHandoffDecision(nonhuman,{...choice,kind:'operational',refs:[]},{question}),/先取得/);
 assert.equal(directorHandoffDecision(nonhuman,{...choice,kind:'operational'},{question}).cited[0],'R1/observation/metrics');
 for(const [phase,allowed] of [['catalog',true],['amendment',true],['review',true],['preflight',false],['execute',false]]){
  const state={...holding,researchDirection:{mode:'prepare'},handoff:{...holding.handoff,resumePhase:phase}};
  const resolve=()=>directorHandoffDecision(state,{...choice,kind:'operational',handoffRef:handoffReference(state)},{question});
  if(allowed)assert.equal(resolve().kind,'operational');
  else assert.throws(resolve,/仅做准备/);
 }
 const badReport=async task=>{
  if(task.input.measurement)return {data:{items:task.input.requirements.map(({key})=>({key,finding:'原表已回收',interpretation:'999 对全部改善'})),limit:'只针对本批'}};
  return invoke(task);
 };
 const erroneous=createWorkflow({checkpoint:last,invoke:badReport});
 await runUntilDecision(erroneous);
 assert.equal(erroneous.phase,'role_hold');assert.equal(erroneous.snapshot().handoff.recheckEvidence,true);
 const corrected=createWorkflow({checkpoint:erroneous.snapshot(),invoke:task=>{
  if(task.input.measurement)assert.equal(task.input.handoffEvidence[0].data.n,rows.length);
  return invoke(task);
 }});
 await runUntilDecision(corrected,{});
 assert.equal(corrected.phase,'next_proposal');
 assert.deepEqual(corrected.snapshot().database.orders.find(o=>o.id==='R1').report,raw);
}
const project={cp:configured.snapshot()};
project.cp.discussionLog=[{id:'Q1',phase:project.cp.phase,afterCursor:project.cp.commits.at(-1).id,question:'按刚商定的预算开跑',answer:'已记录'}];
const context=planDecisionContext(project.cp,'按当前方向接着做工程准备');
const prepareDecision=directorDispatchDecision(context,project.cp,{planRef:'P1@1',approvalTurn:'Q1',reason:'先准备可复现实验'});
assert.deepEqual(prepareDecision,{source:'director_decision',actor:'director',scope:'prepare',planRef:'P1@1',sourceTurn:'Q2',quote:context.current.question,informedByTurn:'Q1',reason:'先准备可复现实验'});
assert.throws(()=>directorDispatchDecision(context,project.cp,{planRef:'P1@1',approvalTurn:'伪造的发言'}),/真实研究者/);
assert.throws(()=>directorDispatchDecision(context,project.cp,{planRef:'P1@2'}),/当前方案/);
assert.throws(()=>directorDispatchDecision(null,project.cp,{planRef:'P1@1'}),/本轮对话/);
const consent=structuredClone(project.cp);
consent.discussionLog.push({id:'Q2',planRef:'P1@1',dispatchScope:'prepare',question:context.current.question,answer:'两岗已准备'},
 {id:'Q3',planRef:'P1@1',actor:'system',question:'论文批次汇报',answer:'入库完成'});
const followUp=planDecisionContext(consent,'原定方向继续；具体操作你定');
assert.equal(followUp.recent.find(t=>t.turn==='Q2').dispatchScope,'prepare');
const executeDecision=directorDispatchDecision(followUp,consent,{planRef:'P1@1',scope:'execute'});
assert.equal(executeDecision.scope,'execute');
assert.equal(executeDecision.sourceTurn,'Q4');
assert.equal(executeDecision.quote,followUp.current.question);
assert.throws(()=>directorDispatchDecision(followUp,consent,{planRef:'P1@1',approvalTurn:'Q3'}),/真实研究者/);
for(const mode of ['discuss','paused']){
 const paused={...consent,researchDirection:{mode}};
 for(const scope of ['prepare','execute'])assert.throws(()=>directorDispatchDecision(followUp,paused,{planRef:'P1@1',scope}),/只讨论|暂停/);
}
const preparing={...consent,researchDirection:{mode:'prepare'}};
assert.equal(directorDispatchDecision(followUp,preparing,{planRef:'P1@1',scope:'prepare'}).scope,'prepare');
assert.throws(()=>directorDispatchDecision(followUp,preparing,{planRef:'P1@1',scope:'execute'}),/仅做准备/);
const issued=directorDispatchDecision(followUp,consent,{planRef:'P1@1',scope:'execute'},{operation:'op-fixture'});
const unfinished={...consent,planAuthorization:issued};
const interrupted=interruptedDecisionTurn(unfinished,{operation:'op-fixture',question:issued.quote,answer:'岗位回执已保存，服务中断'});
assert.deepEqual(interrupted.dispatchDecision,issued);assert.equal(interrupted.question,issued.quote);
assert.equal(interruptedDecisionTurn({...unfinished,discussionLog:[...consent.discussionLog,{id:issued.sourceTurn,...interrupted}]},{operation:'op-fixture'}),null);
let resourceAttempts=0,codeAttempts=0;
const prep={project,ref:'P1@1',authorization:prepareDecision,inspect:async()=>({logicalCpus:8}),save(){},invoke:async({role})=>{
 if(role==='experiment'){codeAttempts++;return {data:{summary:'交付比较程序',code:'print(1)'}};}
 if(++resourceAttempts===1)throw Error('资源核对中断');
 return {data:{summary:'核对到八个逻辑核心'}};
}};
const beforeStop=structuredClone(project.cp);
await assert.rejects(preparePlan({...prep,signal:AbortSignal.abort()}),{name:'AbortError'});
assert.deepEqual(project.cp,beforeStop);
await assert.rejects(preparePlan(prep),/资源核对中断/);
assert.deepEqual(dispatchView(project.cp).rows.map(row=>row.status),['delivered','blocked']);
const note=applyWidgetChange([],{op:'put',id:'comparison',title:'配对实验',body:'资源核对中断'},[],project.cp)[0];
assert.equal(readWidget(note,project.cp).historical,undefined);
const beforeRetry=structuredClone(project.cp);
const originalIds=dispatchView(project.cp).rows.map(row=>row.id);
await preparePlan(prep);
const recovered=JSON.parse(JSON.stringify(project.cp));
assert.equal(readWidget(note,beforeRetry,dispatchView(recovered)).historical,true);
assert.equal(readWidget(note,beforeRetry,{...dispatchView(recovered),ref:'P2@1'}).historical,undefined);
assert.deepEqual(dispatchView(recovered).rows.map(row=>row.id),originalIds);
assert.deepEqual(recovered.database.events.filter(e=>e.type==='order.interrupted').map(e=>e.entityRef),[originalIds[1]]);
for(const card of [note,{id:'old-format',title:'旧卡片',body:note.body}]){
 const view=readWidget(card,recovered);
 assert.equal(view.historical,true);
 assert.equal(view.body,note.body);
 assert.deepEqual(view.currentDispatch.rows.map(row=>row.label),['已交付实验代码','已提交资源核对结果']);
}
assert.deepEqual([resourceAttempts,codeAttempts],[2,1]);
const replay=project.cp.database.orders.find(o=>o.id===originalIds[0]).report;
assert.equal(replay.codeLanguage,'javascript');
assert.deepEqual(project.cp.database.orders.find(o=>o.id===originalIds[0]).authorization,prepareDecision);
const temp=await mkdtemp(join(tmpdir(),'yanxu-cpu-replay-'));
try{
 const file=join(temp,'replay.mjs'),backup=join(temp,'project.json');
 await writeFile(file,replay.code);await writeFile(backup,JSON.stringify({cp:recovered}));
 const actual=JSON.parse(execFileSync(process.execPath,[file,backup],{cwd:new URL('../',import.meta.url),encoding:'utf8'}));
 assert.deepEqual(actual.rows.map(row=>row.id),rows.map(row=>row.id));
 assert.deepEqual(actual.rows.map(row=>row.delta),rows.map(row=>row.candidate-row.baseline));
}finally{await rm(temp,{recursive:true,force:true});}
assert(projectBoard(project.cp).cursor);
assert.equal(projectBoard(project.cp).orders.find(o=>o.id===originalIds[1]).observationRef,undefined);
flow=createWorkflow({checkpoint:project.cp,invoke});
await flow.step({approve:true,expectedRevision:1});await move('next_proposal');
assert.equal(flow.snapshot().database.experiments[0].metrics.n,3);
assert.equal(projectBoard(flow.snapshot()).orders.find(o=>o.id==='R1').observationRef,'R1/observation');
assert.deepEqual(dispatchView(flow.snapshot()).rows.map(row=>row.status),['accepted','accepted']);
// A fresh collection can arrive after every input known at project creation was archived.
const [firstBatch,laterBatch]=experiment.batches;
flow=createWorkflow({experiment:{...experiment,batches:[firstBatch]},invoke});
await flow.step({papers,goal});await move('awaiting_approval');
await flow.step({approve:true,expectedRevision:1});await move('next_proposal');
const archived=flow.snapshot(),firstCursor=projectBoard(archived).cursor;
assert.equal(archived.outputs.next.nextBatch,null);
for(const [input,reason] of [
 [{nextRound:true},/后续批次/],
 [{nextBatch:{...firstBatch,rows:firstBatch.rows.toReversed()}},/已经登记/],
 [{nextBatch:{...firstBatch,rows:laterBatch.rows}},/不同观测/],
 [{nextBatch:{...laterBatch,unit:'小时'}},/冻结协议/],
 [{nextBatch:laterBatch,approve:true},/一次只能/]
]){
 await assert.rejects(flow.step(input),reason);
 assert.deepEqual(flow.snapshot(),archived);
}
await flow.step({nextBatch:laterBatch});
const pending=flow.snapshot();
assert.equal(flow.phase,'awaiting_approval');
assert.equal(pending.outputs.plan.id,'P2');
assert.equal(pending.outputs.plan.revision,1);
assert.equal(pending.outputs.plan.prior.archive.experimentId,'E1');
assert.equal(pending.outputs.plan.protocol.batchId,laterBatch.id);
assert.notEqual(pending.outputs.plan.protocol.dataSha256,archived.outputs.plan.protocol.dataSha256);
assert.deepEqual(pending.database,archived.database);
assert.deepEqual(pending.commits.slice(0,-1),archived.commits);
assert.equal(projectBoard(pending).project.experiment.batchCount,2);
assert.equal(projectBoard(pending,{at:firstCursor}).project.experiment.batchCount,1);
await assert.rejects(flow.step({nextBatch:laterBatch}),/归档后/);
flow=createWorkflow({checkpoint:JSON.parse(JSON.stringify(pending)),invoke});
await flow.step({approve:true,expectedRevision:1});await move('next_proposal');
const secondArchive=flow.snapshot();
assert.deepEqual(secondArchive.database.experiments.map(e=>e.id),['E1','E2']);
assert.deepEqual(secondArchive.database.experiments[0],archived.database.experiments[0]);
assert.deepEqual(secondArchive.database.orders.filter(o=>archived.database.orders.some(old=>old.id===o.id)),archived.database.orders);
assert.equal(secondArchive.database.orders.find(o=>o.id==='R2').report.observation.batch,laterBatch.id);
await assert.rejects(flow.step({nextBatch:laterBatch}),/已经登记/);
await flow.step({nextBatch:{id:'新采集的第三批',rows:firstBatch.rows}});
assert.equal(flow.snapshot().outputs.plan.protocol.batchId,'新采集的第三批');
const config={...experiment,type:'lab-pair',batches:[experiment.batches[0]]};
const adapters={'lab-pair':input=>{
 const paired=pairedValues(input);
 return {...paired,config:input,requirements:[...paired.requirements,{key:'lab',question:'首个零件的差量'}],
  measure(req,obs,resource){
   if(req.key==='lab')return {status:'measured',finding:String(obs.rows[0].delta),evidenceRefs:[resource+'/observation/rows/'+obs.rows[0].id]};
   return paired.measure(req,obs,resource);
  }};
}};
flow=createWorkflow({experiment:config,adapters,invoke});
await flow.step({papers,goal});await move('awaiting_approval');
flow=createWorkflow({checkpoint:flow.snapshot(),adapters,invoke});
await flow.step({approve:true});await move('next_proposal');
assert.equal(flow.snapshot().database.experiments[0].items.find(x=>x.key==='lab').finding,'-3');
// A host extension reports its own readiness; its runner may use different hardware.
let ready=false, runs=0, preflightInput;
const labAdapters={'lab-pair':input=>{
 const paired=pairedValues(input);
 return {...paired,config:input,inspect:async protocol=>({...await paired.inspect(protocol),ready,
  ...(ready?{backend:'合成外部设备回执',networkOrGpuNeeded:true}:{}),
  errors:ready?[]:['测试台未交回设备回执']}),
  run(protocol){runs++;return paired.run(protocol);}};
}};
const resourceInvoke=async args=>{
 if(args.input.localFacts)preflightInput=args.input;
 return invoke(args);
};
flow=createWorkflow({experiment:config,adapters:labAdapters,invoke:resourceInvoke});
await flow.step({papers,goal});await move('awaiting_approval');
await flow.step({approve:true,expectedRevision:1});await move('preflight');
assert.equal(await flow.step(),'resource_hold');
assert.equal(runs,0);
assert.equal(preflightInput.localFacts.networkOrGpuNeeded,null);
assert.match(preflightInput.localFacts.backend,/未提供/);
assert.match(flow.snapshot().handoff.reason,/测试台未交回设备回执/);
assert.equal(flow.snapshot().database.orders.find(o=>o.id==='R1').status,'taken');
ready=true;
assert.equal(await flow.step({resolution:'测试台交回有效设备回执'}),'execute');
assert.equal(preflightInput.localFacts.networkOrGpuNeeded,true);
assert.equal(preflightInput.localFacts.backend,'合成外部设备回执');
assert.equal(runs,0);
ready=false;
assert.equal(await flow.step(),'resource_hold');assert.equal(runs,0);
ready=true;
assert.equal(await flow.step({resolution:'复核当前设备已恢复'}),'execute');
assert.equal(await flow.step(),'report');assert.equal(runs,1);

// A wrong headcount, a missing suborder item, and an unsupported registration cannot pass silently.
const guardExperiment={...experiment,metric:'时延',unit:'ms',batches:[{id:'验收批',rows:[
 {id:'alpha',baseline:10,candidate:7},{id:'beta',baseline:10,candidate:11},{id:'gamma',baseline:10,candidate:12}
]}]};
let experimentMode='omit', directorMode='count', knowledgeMode='count';
const guardInvoke=async args=>{
 const {input,role,task}=args;
 if(input.objective)return {data:{executionRequest:'原行复算',checks:['同一对象'],returnNeeds:['按成员逐行列出退步者 ID 和差值','剔除最大改善项，重算其余行平均差量并报告分母','核对未采集的负载温度'],
  returnMeasures:[{op:'rows',outcome:'worsened'},{op:'mean',field:'delta',excludeOne:{field:'delta',outcome:'improved',extreme:'maxAbs'}},null]}};
 if(input.localFacts){
  assert(!Object.hasOwn(input.order,'returnMeasures'));
  assert.deepEqual(input.order.returnQuestions.map(entry=>entry.question),input.order.returnNeeds);
  return {data:{ready:true,reason:'冻结输入一致',retain:['原表'],returnCriteria:[
   {key:'R1-D2',expected:{excludeOne:{extreme:'maxAbs',outcome:'improved',field:'delta'},field:'delta',op:'mean'}},
   {key:'R1-D1',expected:{outcome:'worsened',op:'rows'}},{key:'R1-D3',expected:null}]}};
 }
 if(input.measurement){
  assert.deepEqual(input.resourceOrder.deliverables.map(i=>[i.key,i.status]),[['R1-D1','measured'],['R1-D2','measured'],['R1-D3','unmeasured']]);
  assert.match(input.resourceOrder.deliverables[0].finding,/beta 1 ms、gamma 2 ms/);
  assert.match(input.resourceOrder.deliverables[1].finding,/alpha.*分母 2.*平均差量 1.5 ms/);
  return {data:{items:input.requirements.map(r=>({key:r.key,finding:'999 对全部改善',interpretation:experimentMode==='count'?'999 对全部改善':'本批仍有退步'})),
   ...(experimentMode==='omit'?{}:{unmeasuredReturns:['R1-D3']}),limit:'没有温度数据。'}};
 }
 if(role==='director'&&task===roles.director.review)return {data:{accept:true,
  conclusion:directorMode==='count'?'999 对全部改善':'该方案对本批的作用有限。',
  limit:'仅本批',reason:'按原行审阅。',nextQuestion:'是否需要增测温度？',
  ...(directorMode==='omit'?{}:{unmeasuredReturns:['R1-D3']})}};
 if(input.experimentId)return {data:{claim:knowledgeMode==='count'?'999 对全部改善':'后续复用时核对单位。',limit:'仅本批',tags:['配对']}};
 return invoke(args);
};
flow=createWorkflow({experiment:guardExperiment,invoke:guardInvoke});
await flow.step({papers,goal});await move('awaiting_approval');
await flow.step({approve:true,expectedRevision:1});await move('report');
assert.equal(await flow.step(),'role_hold');
assert.match(flow.snapshot().handoff.reason,/R1-D3/);
assert.equal(flow.snapshot().database.orders.find(order=>order.id==='R1').status,'delivered');
experimentMode='count';
assert.equal(await flow.step({resolution:'核对本批报告'}),'role_hold');
assert.match(flow.snapshot().handoff.reason,/配对计数冲突/);
experimentMode='good';
assert.equal(await flow.step({resolution:'按封存原表修订'}),'review');
assert.equal(await flow.step(),'science_hold');
assert.match(flow.snapshot().handoff.reason,/配对计数冲突/);
assert.equal(flow.snapshot().database.experiments.length,0);
directorMode='omit';
assert.equal(await flow.step({resolution:'明确本批交付范围'}),'science_hold');
assert.match(flow.snapshot().handoff.reason,/R1-D3/);
directorMode='good';
assert.equal(await flow.step({resolution:'仅验收已测要求，温度留缺'}),'maintain');
const authoritative=flow.snapshot().database.experiments[0];
assert.match(authoritative.summary,/改善 1 对，持平 0 对，退步 2 对/);
assert.equal(authoritative.interpretation,'该方案对本批的作用有限。');
assert.match(authoritative.limit,/未采集的负载温度/);
assert(!JSON.stringify(authoritative).includes('999'));
assert.equal(await flow.step(),'role_hold');
assert.equal(flow.snapshot().database.knowledge.some(node=>node.id==='OBS-E1'),false);
knowledgeMode='good';
assert.equal(await flow.step({resolution:'按 E1 原数重交笔记'}),'continue');
const registered=flow.snapshot().database.knowledge.find(node=>node.id==='OBS-E1');
assert.equal(registered.claim,authoritative.summary);
assert.deepEqual(registered.deliverables,authoritative.deliverables);
assert.match(registered.limit,/未采集的负载温度/);

const rawReturn=flow.snapshot().database.orders.find(order=>order.id==='R1');
const recompute=(questions,returnMeasures=rawReturn.returnMeasures,criteria=rawReturn.report.returnCriteria)=>{
 const order={...rawReturn,requirements:questions,returnMeasures};
 return resourceReturns(order,rawReturn.report.observation,pairedValues(guardExperiment),{
  executionReceipt:rawReturn.report.executionReceipt,returnCriteria:freezeReturnCriteria(order,criteria)});
};
for(const questions of [
 ['Which cases worsened and by how much?','What remains after dropping one top improvement?','Missing temperature'],
 ['耗时变长的是谁？','略去提速最多的一个之后呢？','现场温度'],
]){
 const values=recompute(questions);
 assert.deepEqual(values.map(item=>item.finding),rawReturn.report.deliverables.map(item=>item.finding));
 assert.deepEqual(values.map(item=>item.evidenceRefs),rawReturn.report.deliverables.map(item=>item.evidenceRefs));
}
const swapped=recompute(rawReturn.requirements,[rawReturn.returnMeasures[1],rawReturn.returnMeasures[0],null]);
assert.deepEqual(swapped.map(row=>row.status),['unmeasured','unmeasured','unmeasured']);
assert.match(swapped[0].attempted.finding,/分母 2.*平均差量 1.5 ms/);
assert.match(swapped[1].attempted.finding,/beta 1 ms、gamma 2 ms/);
assert.deepEqual(swapped[0].evidenceRefs,[]);
const rowFile={op:'artifacts',paths:['observation/rows']};
const fakeLog=recompute(['Supply the signed calibration log from the reference instrument.'],[rowFile],[{key:'R1-D1',expected:null}])[0];
assert.equal(fakeLog.status,'unmeasured');assert.deepEqual(fakeLog.attempted.evidenceRefs,['R1/observation/rows']);
const asRows=question=>recompute([question],[rowFile],[{key:'R1-D1',expected:rowFile}])[0];
for(const [question,name] of [
 ['必须归还校准工装编号 CAL-X 的日志文件作为本单验收项','CAL-X'],
 ['归还夹具 QV-89 的校准记录和本批观测原行','QV-89'],
 ['Please return exact file beam-calibration-37.ndjson with the observation rows.','beam-calibration-37.ndjson']
]){
 const missing=asRows(question);
 assert.equal(missing.status,'unmeasured');assert.deepEqual(missing.evidenceRefs,[]);
 assert.equal(missing.artifactRequest.description,question);
 assert(missing.artifactRequest.names.includes(name));
 assert.equal(missing.attempted.artifacts[0].kind,'observations');
 assert.equal(missing.attempted.artifacts[0].ref,'R1/observation/rows');
}
assert.equal(asRows('必须归还校准工装编号 CAL-X 的日志文件作为本单验收项').artifactRequest.requestedKind,'日志文件');
for(const question of ['Return the original observations','本批观测原行','observation/rows']){
 const matched=asRows(question);
 assert.equal(matched.status,'measured');assert.equal(matched.artifacts[0].ref,'R1/observation/rows');
 assert.equal(matched.artifacts[0].inputSha256,rawReturn.protocol.dataSha256);
 assert.equal(matched.artifacts[0].batch,'验收批');assert.equal(matched.artifacts[0].executor,rawReturn.protocol.executor);
}
const wrongReceipt={...rawReturn,requirements:['本批观测原行'],returnMeasures:[rowFile]};
assert.equal(resourceReturns(wrongReceipt,rawReturn.report.observation,pairedValues(guardExperiment),{
 returnCriteria:freezeReturnCriteria(wrongReceipt,[{key:'R1-D1',expected:rowFile}]),executionReceipt:{executor:'another',batch:'验收批'}})[0].status,'unmeasured');
assert.equal(recompute(['Independently named attachment'],[rowFile],[])[0].status,'unmeasured');
assert.equal(recompute(['Unresolved multi-part request'],[rowFile],[{key:'R1-D1',expected:rowFile},{key:'R1-D1',expected:rowFile}])[0].status,'unmeasured');
assert.equal(recompute(rawReturn.requirements,[null,null,null])[0].status,'unmeasured');
assert.equal(recompute(rawReturn.requirements,[{op:'rows',outcome:'worsened',temperature:'hot'},null,null])[0].status,'unmeasured');
assert.equal(pairedCountConflict('平均改善幅度不足。',rawReturn.report.observation),false);
console.log('通过 · 自有读本、缺数暂定提案、补交后重审、三批数值实测、单行回查、冻结校验、指标方向及未测回报。');
console.log('通过 · 两条资源子单从原行复算、缺项双岗确认、配对计数冲突退回，已核结果与岗位解读分栏保存。');

const twoFaster={type:'paired-values',metrics:{n:2,improved:2,unchanged:0,worsened:0}};
assert(pairedCountConflict('本批两件用时均从8秒升至12秒，全部变差。',twoFaster));
assert(!pairedCountConflict('本批全都变好。',twoFaster));
assert(!pairedCountConflict('若下一批全部变差，应重新检查。',twoFaster));

// Only the frozen comparison and verified observations define the scope sent to a new round.
const wrongBoundary='本批两件的用时各增加了4秒，均由8秒升到12秒。';
const bothFaster={...experiment,metric:'用时',unit:'秒',batches:[{id:'two',rows:[
 {id:'A',baseline:12,candidate:8},{id:'B',baseline:12,candidate:8}
]}]};
const localCount='较基线增加时间的是 beta 和 gamma。beta 单个样本退步 1 对。';
assert(!pairedCountConflict(localCount,rawReturn.report.observation));
assert(!pairedCountConflict('本批中第一次试验的子组退步 1 对。',rawReturn.report.observation));
assert(pairedCountConflict('本批退步 1 对。',rawReturn.report.observation));
assert(pairedCountConflict('3 对全部改善。',rawReturn.report.observation));
let readNext=0;
const scopeInvoke=async args=>{
 const {input,task}=args;
 if(task===roles.director.review)return {data:{accept:true,conclusion:'可继续观察。',reason:'按原行核查',nextQuestion:'换批能否复现？',limit:wrongBoundary}};
 if(task===roles.knowledge.maintain)return {data:{claim:'配对耗时值得复查。',limit:wrongBoundary,tags:['耗时']}};
 if(task===roles.director.continue){
  readNext++;
  assert.match(input.prior.summary,/基线均值 12，候选均值 8，平均差量 -4 秒/);
  assert.equal(input.evidence[0].claim,input.prior.summary);
  assert.equal(input.evidence[0].limit,input.prior.limit);
  if(readNext===2)assert.match(input.prior.limit,/未测 R1-D1/);
  assert(!JSON.stringify(input).includes(wrongBoundary),'未核岗位原话不得进入下一轮的证据包');
 }
 return invoke(args);
};
flow=createWorkflow({experiment:bothFaster,invoke:scopeInvoke});
await flow.step({papers,goal});await move('awaiting_approval');
await flow.step({approve:true,expectedRevision:1});await move('next_proposal');
const checkedScope=flow.snapshot();
for(const ref of ['E1','OBS-E1@1']){
 const data=readBoardDetail(checkedScope,ref).data;
 assert.equal(data.assessmentLimit,wrongBoundary);
 assert.equal(data.assessmentSource.label,'岗位解读 · 未核实');
 assert(data.assessmentSource.fields.includes('interpretation')&&data.assessmentSource.fields.includes('assessmentLimit'));
 assert(!data.assessmentSource.fields.includes('limit'));assert(data.measurementRef);
 assert.equal(data.items[0].assessmentSource.role,'实验主管');
 assert(!data.limit.includes(wrongBoundary));assert.match(data.limit,/2 行/);
}
const legacyCheckpoint=structuredClone(checkedScope);
legacyCheckpoint.phase='continue';
delete legacyCheckpoint.database.orders.find(o=>o.id==='R1').report.returnCriteria;
legacyCheckpoint.database.experiments[0].summary=wrongBoundary;
legacyCheckpoint.database.experiments[0].limit=wrongBoundary;
legacyCheckpoint.database.knowledge.find(n=>n.id==='OBS-E1').limit=wrongBoundary;
const resumedScope=createWorkflow({checkpoint:legacyCheckpoint,invoke:scopeInvoke});
assert.equal(await resumedScope.step(),'next_proposal');assert.equal(readNext,2);
