// Exercise two unrelated capabilities through one durable scheduler, including a hard host exit.
import assert from 'node:assert/strict';
import {z} from 'zod';
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {openHostJobs} from '../app/opencode/host-jobs.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {createEnvironmentJobAdapter,registerJobTools,registerPythonSubmission} from '../app/opencode/workbench-jobs.mjs';
import {createScientificPythonJob} from '../app/opencode/scientific-python-job.mjs';

const fixture={id:'fixture',title:'校准',owner:'resources',requesters:['director','experiment'],
 normalize:manifest=>manifest};

let corruptDownload=false;
const script={...fixture,id:'measurement',owner:'experiment',requesters:['experiment'],
 execute:async({manifest,signal})=>{
  if(manifest.pause)await delay(20_000,null,{signal});
  const value=manifest.input*2,bytes=Buffer.from(String(value));
  return {status:'completed',value,artifacts:[{name:'output.csv',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}]};
 },readArtifact:async({receipt})=>Buffer.from(corruptDownload?'00':String(receipt.value))};
const submit=(jobs,capability,manifest,projectId='study')=>jobs.request({projectId,role:'experiment',capability,manifest});
const ticket=job=>({projectId:job.projectId,id:job.id,fingerprint:job.fingerprint,expectedAttempt:job.attempt});
async function state(jobs,job,status){
 for(let n=0;n<400;n++){
  const result=jobs.get(job.projectId,job.id);
  if(result.status===status)return result;
  await delay(10);
 }
 throw Error('等待 '+status+' 超时，实际为 '+jobs.get(job.projectId,job.id).status);
}

// Only the execution callbacks are held by fixtures. Admission and resource claims are the production ones.
async function checkAcceleratorScheduling(parent){
 const home=await mkdtemp(join(parent,'accelerator-')),gate=Promise.withResolvers(),secondGate=Promise.withResolvers();
 const installation=createEnvironmentJobAdapter(),science=createScientificPythonJob({getProject:()=>null});
 const claimsFor=spec=>installation.resourceClaims({projectId:'env-test',manifest:installation.normalize({environmentRef:'ENV1',spec})});
 const reserved=spec=>claimsFor(spec).some(c=>c.key==='host/accelerator'&&c.mode==='exclusive');
 for(const spec of [{packages:['torch'],torchChannel:'cu124'},{packages:['torch'],targetDevice:'mps'},
  {packages:['torchvision==1.2']},{packages:['ultralytics']}])assert.equal(reserved(spec),true);
 for(const spec of [{packages:['pip']},{packages:['torch'],torchChannel:'cpu'},
  {packages:['torch'],targetDevice:'cpu'}])assert.equal(reserved(spec),false);
 const jobs=openHostJobs({home,adapters:[{...installation,execute:async()=>({status:'ready'})},
  {...science,execute:async({manifest})=>{
   if(manifest.title==='first')await gate.promise;
   if(manifest.title==='second')await secondGate.promise;
   return {status:'completed'};
  }}],concurrency:2});
 function runScience(projectId,title,accelerator){
  const job=jobs.request({projectId,role:'experiment',capability:'python.experiment',manifest:{title,code:'pass',input:{},
   environmentRef:'ENV1',environmentId:'PY-'+'4'.repeat(32),environmentReceiptRef:'fixture-receipt',accelerator}});
  return jobs.approve(ticket(job));
 }
 try{
  const first=runScience('project-a','first','cuda');await state(jobs,first,'running');
  const second=runScience('project-b','second','mps');
  const third=jobs.request({projectId:'project-c',role:'resources',capability:'python.environment',manifest:{environmentRef:'ENV1',spec:{packages:['ultralytics']}}});
  jobs.approve(ticket(third));
  const cpu=runScience('project-d','cpu','cpu');await state(jobs,cpu,'succeeded');
  assert.equal(jobs.get('project-b',second.id).status,'queued');assert.equal(jobs.get('project-c',third.id).status,'queued');
  gate.resolve();await state(jobs,second,'running');
  assert.equal(jobs.get('project-c',third.id).status,'queued');
  secondGate.resolve();await state(jobs,third,'succeeded');
 }finally{gate.resolve();secondGate.resolve();await jobs.close();}
}

async function checkDraftOwnership(parent){
 const home=await mkdtemp(join(parent,'scientific-draft-'));
 const adapters=[{...script,id:'python.experiment'}],origin={operation:'science-turn',turn:'Q1'};
 const ref=n=>'X:delegation/'+String(n).repeat(64);
 let jobs=openHostJobs({home,adapters});
 const draft=(id,title)=>jobs.request({projectId:'study',role:'experiment',capability:'python.experiment',
  draftRef:ref(id),origin,manifest:{title}});
 try{
  const first=draft(1,'首份已冻结清单');
  assert.equal(draft(1,'岗位误发第二份代码').id,first.id);
  assert.equal(jobs.list('study').length,1);
  assert.equal(draft(2,'首份已冻结清单').id,first.id);
  const independent=draft(3,'仅属于第三份委托');
  const laterClaim=draft(4,'普通会话也认领的规格');
  assert.equal(submit(jobs,'python.experiment',{title:laterClaim.title}).id,laterClaim.id);
  await jobs.close();
  jobs=openHostJobs({home,adapters});
  assert.equal(jobs.jobForDraft('study',ref(1)).fingerprint,first.fingerprint);
  assert.equal(jobs.jobForDraft('other',ref(1)),null);
  const decision={actor:'director',reason:'冻结清单未通过科研审阅'};
  assert.equal(jobs.withdrawScientificDraft('study',ref(1),decision).status,'awaiting_approval');
  assert.equal(jobs.withdrawScientificDraft('study',ref(4),decision).status,'awaiting_approval');
  assert.equal(jobs.withdrawScientificDraft('study',ref(3),decision).status,'stopped');
  assert.equal(jobs.jobForDraft('study',ref(3)).id,independent.id);
  assert(jobs.list('study').every(row=>row.attempt===0));
 }finally{await jobs.close();}
}

async function checkScientificDraftValidation(parent){
 const home=await mkdtemp(join(parent,'scientific-validation-'));
 const source='print("draft")',project={id:'study',cp:{database:{orders:[{id:'E1',to:'experiment',report:{codeLanguage:'python',code:source}}]}},
  lastRun:{action:'talk',state:'running',op:'science',pendingTurn:{id:'Q1'}}};
 const jobs=openHostJobs({home,adapters:[createEnvironmentJobAdapter(),createScientificPythonJob({getProject:()=>project})]});
 const ref='X:delegation/'+'c'.repeat(64),submitted=[];
 let submitPaper;
 registerPythonSubmission({sharedTool:(name,help,schema,run)=>{submitPaper=args=>run(z.strictObject(schema).parse(args));}},
  {project,hostJobs:jobs,draftRef:ref,onSubmitted:job=>submitted.push(job.id)});
 try{
  const spec={packages:[]},env=jobs.request({projectId:project.id,role:'resources',capability:'python.environment',manifest:{environmentRef:'ENV1',spec}});
  project.environmentOrders=[{id:'ENV1',spec:env.manifest.spec,hostJobId:env.id}];
  const preview={title:'草稿确认',codeOrder:'E1',environmentRef:'ENV1',timeoutSeconds:2,validateOnly:true};
  assert.deepEqual(await submitPaper(preview),{status:'validated',frozen:false,executed:false});
  await assert.rejects(submitPaper({...preview,codeOrder:'E2'}),/源码/);
  await assert.rejects(submitPaper({...preview,environmentRef:'ENV2'}),/环境/);
  assert.equal(jobs.jobForDraft(project.id,ref),null);
  assert.deepEqual(jobs.list(project.id).map(job=>job.id),[env.id]);
  assert.deepEqual(submitted,[]);
  const job=await submitPaper({...preview,validateOnly:false});
  assert.deepEqual(submitted,[job.id]);
  assert.equal(jobs.jobForDraft(project.id,ref).manifest.code,source);
  assert.equal(job.dependencies[0].id,env.id);
  const repeated=await submitPaper(preview);
  assert(!Object.hasOwn(repeated,'id'));
  await assert.rejects(submitPaper({...preview,codeOrder:undefined,code:'bad'+String.fromCharCode(0)}),/Python/);
  assert.equal(jobs.list(project.id).length,2);
  assert.deepEqual(submitted,[job.id]);
  assert.equal(jobs.get(project.id,job.id).attempt,0);
 }finally{await jobs.close();}
}

async function checkDurableDependencies(parent){
 const home=await mkdtemp(join(parent,'job-dependencies-'));
 const runs=[];
 const prepare={...fixture,id:'calibrate',resourceClaims:()=>[{key:'instrument',mode:'exclusive'}],
  async execute({attempt}){return attempt===1?{status:'blocked',reason:'首次校准失败'}:{status:'ready',scale:1.65};}};
 const science={...script,dependencies:({manifest})=>manifest.requires,
  resourceClaims:()=>[{key:'instrument',mode:'shared'}],
  async execute({jobId,dependencies}){
   const [source]=dependencies;
   assert.equal(source.capability,'calibrate');
   assert.equal(source.status,'succeeded');
   runs.push(jobId);
   return {status:'completed',measured:2*source.receipt.scale};
  }};
 const installation={...prepare,id:'python.environment',directionScope:'prepare'};
 const adapters=[prepare,science,installation];
 let jobs=openHostJobs({home,adapters,concurrency:1});
 try{
  const legacy=submit(jobs,installation.id,{title:'既有校准工单'});
  const oldPlugin=submit(jobs,'calibrate',{title:'旧插件校准'});
  for(const job of [legacy,oldPlugin]){jobs.approve(ticket(job));await state(jobs,job,'failed');}
  await jobs.close();
  const legacyFingerprint=job=>createHash('sha256').update(JSON.stringify([
   job.projectId,job.capability,job.version,job.owner,job.manifest,job.resourceClaims
  ])).digest('hex');
  const db=new DatabaseSync(join(home,'host-jobs.sqlite'));
  try{
   for(const job of [legacy,oldPlugin])db.prepare('UPDATE jobs SET fingerprint=? WHERE id=?').run(legacyFingerprint(job),job.id);
   db.exec(`ALTER TABLE jobs DROP COLUMN direction_scope;
    DROP TABLE scientific_draft_jobs;
    DROP TABLE job_attempt_timing;
    DROP TABLE job_requests;
    DROP TABLE job_receipt_reviews;
    DROP TABLE job_decisions;
    ALTER TABLE jobs DROP COLUMN dependencies;
    ALTER TABLE jobs DROP COLUMN dependency_receipts;
    ALTER TABLE attempts DROP COLUMN dependency_receipts;
    ALTER TABLE attempts DROP COLUMN result_overview;
    PRAGMA user_version=2;`);
   assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(r=>r.name),['attempts','jobs']);
  }finally{db.close();}
  jobs=openHostJobs({home,adapters,concurrency:1});
  assert.equal(submit(jobs,installation.id,legacy.manifest).id,legacy.id);
  assert.equal(jobs.get('study',legacy.id).fingerprint,legacyFingerprint(legacy));
  assert.equal(jobs.readReceipt('study',legacy.id,1).directionScope,'prepare');
  const unknown=jobs.get('study',oldPlugin.id);
  assert.equal(unknown.directionScope,null);assert.equal(unknown.receipt.status,'blocked');
  assert.throws(()=>jobs.retry(ticket(unknown)),{code:'stale_project'});
  assert.notEqual(submit(jobs,oldPlugin.capability,oldPlugin.manifest).id,oldPlugin.id);
  assert.deepEqual(jobs.get('study',legacy.id).dependencies,[]);
  assert.deepEqual(jobs.readReceipt('study',legacy.id,1).dependencyReceiptRefs,[]);
  const previous=jobs.conversationReceipts('study',legacy.id,1)[0].timing;
  assert.equal(previous.queuedAt,null);assert.equal(previous.queueMs,null);assert.equal(previous.firstVisibleAt,null);
  assert.equal(jobs.retry(ticket(jobs.get('study',legacy.id))).attempt,2);
  await state(jobs,legacy,'succeeded');
  const env=submit(jobs,'calibrate',{title:'设备预校准'});
  const requires=[{id:env.id,capability:env.capability,fingerprint:env.fingerprint}];
  const spec={projectId:'study',role:'experiment',capability:'measurement',manifest:{title:'开始采样',requires}};
  assert.equal(jobs.findRequest(spec),null);
  const run=jobs.request(spec);
  assert.equal(jobs.findRequest(spec).id,run.id);
  const unapproved=submit(jobs,'measurement',{title:'尚未授权',requires});
  const abandoned=submit(jobs,'measurement',{title:'用户取消',requires});
  assert.throws(()=>submit(jobs,'measurement',{requires},'other'),{code:'stale_project'});
  assert.throws(()=>submit(jobs,'measurement',{requires:[{...requires[0],fingerprint:'f'.repeat(64)}]}),{code:'stale_project'});
  const pending=jobs.approve(ticket(run));
  assert.equal(pending.status,'waiting_dependency');
  assert.equal(pending.dependencies[0].status,'awaiting_approval');
  jobs.stop(ticket(jobs.approve(ticket(abandoned))));
  assert.equal(jobs.readReceipt('study',abandoned.id,1).startedAt,null);
  // Downstream was approved first; it must not reserve the slot or block its own calibration.
  jobs.approve(ticket(env));
  const failed=await state(jobs,env,'failed');
  assert.equal(jobs.get('study',run.id).status,'waiting_dependency');
  assert.equal(jobs.get('study',run.id).dependencies[0].receiptRef,failed.receiptRef);
  const failure=jobs.list('study').find(item=>item.id===env.id);
  assert(failed.receipt.reason);assert.equal(failure.failureReason,failed.receipt.reason);
  assert(!Object.hasOwn(failure,'receipt'));
  await jobs.close();jobs=openHostJobs({home,adapters,concurrency:1});
  assert.equal(jobs.get('study',run.id).authorization.at,pending.authorization.at);
  assert.equal(jobs.list('study').find(job=>job.id===run.id).status,'waiting_dependency');
  assert.deepEqual(runs,[]);
  jobs.retry(ticket(failed));
  const observed=await state(jobs,run,'succeeded');
  assert.equal(observed.receipt.measured,3.3);
  const scheduled=jobs.conversationReceipts('study',run.id,1)[0].timing;
  const ready=jobs.readReceipt('study',env.id,2).finishedAt;
  assert.equal(scheduled.dependencyWaitMs,Date.parse(ready)-Date.parse(scheduled.queuedAt));
  assert(scheduled.queueMs>=scheduled.dependencyWaitMs&&scheduled.dependencyWaitMs>0);
  assert.equal(observed.attempt,1);
  assert.equal(jobs.get('study',abandoned.id).status,'stopped');
  assert.equal(jobs.get('study',unapproved.id).status,'awaiting_approval');
  // Evidence of rendering survives restart. Missing legacy delivery timing can never be backfilled as a first view.
  const origin={actor:'director',operation:'show-receipt',sourceTurn:'Q1',decidedInTurn:'Q1',at:new Date().toISOString()};
  const seenJob=submit(jobs,'calibrate',{title:'回执可见边界'});
  jobs.approveWithDependencies({...ticket(seenJob),dependencies:[]},origin);
  await state(jobs,seenJob,'failed');
  const seenInput={projectId:'study',id:seenJob.id,attempt:1,operation:origin.operation};
  const visible=jobs.confirmReceiptVisible(seenInput);
  await jobs.close(); jobs=openHostJobs({home,adapters,concurrency:1});
  assert.deepEqual(jobs.confirmReceiptVisible(seenInput),visible);
  await jobs.close();
  const previousHost=new DatabaseSync(join(home,'host-jobs.sqlite'));
  try{previousHost.prepare('DELETE FROM job_attempt_timing WHERE job=?').run(seenJob.id);}finally{previousHost.close();}
  jobs=openHostJobs({home,adapters,concurrency:1});
  assert.throws(()=>jobs.confirmReceiptVisible(seenInput),{code:'invalid_request'});
  assert.equal(jobs.conversationReceipts('study',seenJob.id,1)[0].timing.firstVisibleAt,null);
  assert.deepEqual(runs,[run.id]);
  assert.deepEqual(jobs.readReceipt('study',run.id,1).dependencyReceiptRefs,[jobs.readReceipt('study',env.id,2).receiptRef]);
  const envA=submit(jobs,'calibrate',{title:'联合授权甲'}),envB=submit(jobs,'calibrate',{title:'联合授权乙'});
  const parents=[envA,envB];
  const combinedJob=submit(jobs,'measurement',{title:'授权两台设备',requires:parents.map(({id,fingerprint,capability})=>({id,fingerprint,capability}))});
  const choices=parents.map(({id,fingerprint,attempt})=>({id,fingerprint,expectedAttempt:attempt}));
  const bundle={...ticket(combinedJob),dependencies:choices};
  for(const invalid of [
   {...bundle,fingerprint:envA.fingerprint},
   {...bundle,expectedAttempt:5},
   {...bundle,dependencies:[choices[0]]},
   {...bundle,dependencies:[...choices,{id:env.id,fingerprint:env.fingerprint,expectedAttempt:2}]},
   {...bundle,dependencies:[choices[0],{...choices[1],fingerprint:envA.fingerprint}]},
   {...bundle,dependencies:[choices[0],{...choices[1],expectedAttempt:1}]},
   {...bundle,dependencies:[choices[0],choices[0]]}
  ]){
   assert.throws(()=>jobs.approveWithDependencies(invalid));
   for(const job of [...parents,combinedJob])assert.equal(jobs.get('study',job.id).authorization,null);
  }
  const separateEnv=submit(jobs,'calibrate',{title:'已单独批准主作业'});
  const separateMain=submit(jobs,'measurement',{title:'等待第二次授权',requires:[{
   id:separateEnv.id,fingerprint:separateEnv.fingerprint,capability:separateEnv.capability
  }]});
  const stale={...ticket(separateMain),dependencies:[{id:separateEnv.id,fingerprint:separateEnv.fingerprint,expectedAttempt:0}]};
  jobs.approve(ticket(separateMain));
  assert.throws(()=>jobs.approveWithDependencies(stale),{code:'stale_project'});
  assert.equal(jobs.get('study',separateEnv.id).authorization,null);
  const pendingMain=jobs.get('study',separateMain.id);
  jobs.stop(ticket(pendingMain));
  assert.throws(()=>jobs.approveWithDependencies({...stale,expectedAttempt:pendingMain.attempt}),{code:'stale_project'});
  assert.equal(jobs.get('study',separateEnv.id).authorization,null);
  assert.equal(jobs.approveWithDependencies(bundle).status,'waiting_dependency');
  assert.equal(jobs.approveWithDependencies(bundle).attempt,1);
  for(const upstream of parents){
   const failure=await state(jobs,upstream,'failed');
   jobs.retry(ticket(failure));
  }
  const combinedResult=await state(jobs,combinedJob,'succeeded');
  assert.equal(combinedResult.dependencyReceiptRefs.length,2);
  assert.equal(jobs.approveWithDependencies(bundle).status,'succeeded');
  assert.equal(runs.filter(id=>id===combinedJob.id).length,1);

 }finally{await jobs.close();}
}

// Exercise the director's actual registered actions across distinct researcher turns.
async function checkDirectorControl(parent){
 const home=await mkdtemp(join(parent,'director-'));
 const probeGate=Promise.withResolvers();
 const jobs=openHostJobs({home,adapters:[{...fixture,execute:async({attempt})=>({status:attempt===1?'blocked':'ready'})},
  {...fixture,id:'resource-probe',directionScope:'prepare',execute:async()=>{await probeGate.promise;return {status:'ready'};}},
  {...createEnvironmentJobAdapter(),execute:async()=>({status:'ready'})}]});
 const project={id:'study',cp:{discussionLog:[]}};
 function chat(question,op){
  project.lastRun={startedAt:new Date().toISOString(),op,pendingTurn:{id:'Q'+(project.cp.discussionLog.length+1),question}};
  const actions=new Map(),workerNames=new Set(),schemas=new Map();
  const worker={sharedTool:name=>workerNames.add(name)};
  registerJobTools({directorTool:(name,_help,schema,handler)=>{schemas.set(name,z.object(schema));actions.set(name,handler);}},
   {experimentServer:worker,resourceServer:worker},{project,hostJobs:jobs,question,save(){},continueAfterPreparation(objective,job){return {state:'active',objective,job};}},new Set());
  for(const name of ['run_host_job','stop_host_job'])assert(!workerNames.has(name));
  return {read:args=>actions.get('read_host_job')(args),purpose:schemas.get('request_scientific_job'),
   run:args=>actions.get('run_host_job')(schemas.get('run_host_job').parse({reason:'沿用已讨论的设备校准范围。',...args})),
   stop:id=>actions.get('stop_host_job')({id,reason:'按本轮研究者要求暂停。'})};
 }
 try{
  const measurement=submit(jobs,'fixture',{title:'独立审定仪器校准'});
  const start=chat('执行这轮仪器校准。','first'),began=project.lastRun.startedAt;
  await assert.rejects(start.run({id:measurement.id,directionTurn:'Q100'}),/真实研究者/);
  const task='区分两个方案的测量误差，保留基线、输入和原始观测。'.repeat(32);
  assert.equal(start.purpose.parse({followUp:'return_result',purpose:task,initialAnswer:"先看配对条件下的观测差异，尚待实测。"}).purpose,task);
  assert(!start.purpose.safeParse({followUp:'return_result',purpose:'a'.repeat(4001),initialAnswer:'先给出当前判断。'}).success);
  const spec={packages:['pip'],torchChannel:'pypi'},manifest={environmentRef:'ENV1',spec};
  const env=jobs.request({projectId:'study',role:'resources',capability:'python.environment',manifest});
  const foreign=jobs.request({projectId:'other',role:'resources',capability:'python.environment',manifest});
  project.environmentOrders=[{id:'ENV1',spec,hostJobId:foreign.id}];
  await assert.rejects(start.read({id:'ENV1'}),{code:'not_found'});
  project.environmentOrders[0].hostJobId=env.id;
  assert.equal((await start.read({id:'ENV1',includeManifest:true})).id,env.id);
  await assert.rejects(start.read({id:'ENV2'}),/尚未/);
  project.cp.researchDirection={mode:'discuss'};
  await assert.rejects(start.run({id:measurement.id}),/讨论/);
  assert.equal(jobs.get('study',measurement.id).attempt,0);
  project.cp.researchDirection={mode:'prepare'};
  await assert.rejects(start.run({id:measurement.id}),/仅做准备/);
  const diagnostic=submit(jobs,'resource-probe',{title:'环境探测'});
  const diagnosticRun=await start.run({id:diagnostic.id,directionTurn:'Q1',nextObjective:'运行校准并交回原始表'});
  assert.equal(diagnosticRun.attempt,1);assert.equal(diagnosticRun.followUp.objective,'运行校准并交回原始表');
  try{
   assert.deepEqual(diagnosticRun.followUp.job,{id:diagnostic.id,attempt:1});
   const latest=await start.read({id:diagnostic.id,includeManifest:true});
   const exact=await start.read({id:diagnostic.id,attempt:1,includeManifest:true});
   assert.equal(exact.pending,true);assert.equal(exact.manifest.title,'环境探测');
   assert.deepEqual(exact.manifest,latest.manifest);assert.equal(exact.fingerprint,diagnostic.fingerprint);
   assert.deepEqual(exact.authorization,latest.authorization);
  }finally{probeGate.resolve();}
  await state(jobs,diagnostic,'succeeded');
  assert.equal((await start.run({id:'ENV1'})).authorization.decision.sourceTurn,'Q1');
  await state(jobs,env,'succeeded');
  assert.equal((await start.read({id:'ENV1',attempt:1})).receiptRef,jobs.get('study',env.id).receiptRef);
  project.cp.researchDirection={mode:'proceed'};
  project.cp.archivedEvidence={mandate:{ref:'mandate',origin:{workType:'scientific_draft'},data:{jobId:measurement.id,stage:'reviewing',status:'running'}}};
  assert.equal((await start.run({id:measurement.id})).reviewOwner,'director');
  assert.equal(jobs.get('study',measurement.id).attempt,0);
  project.cp.archivedEvidence={};
  const [first,again]=await Promise.all([start.run({id:measurement.id}),start.run({id:measurement.id})]);
  assert.equal(first.attempt,1);assert.equal(again.attempt,1);
  assert.equal(first.authorization.source,'director');assert.equal(first.authorization.decision.sourceTurn,'Q1');
  await state(jobs,measurement,'failed');
  project.cp.discussionLog.push({id:'Q1',question:'执行这轮仪器校准。',startedAt:began});
  const repair=chat('查看刚才的校准回执。','second');
  assert.equal((await repair.run({id:measurement.id,retry:true,expectedAttempt:1,directionTurn:'Q1'})).attempt,2);
  assert.equal((await repair.run({id:measurement.id,retry:true,expectedAttempt:1})).attempt,2);
  await state(jobs,measurement,'succeeded');
  assert.equal(jobs.readReceipt('study',measurement.id,2).decisions[0].action,'retry');

  const stopped=submit(jobs,'fixture',{title:'撤回待办校准'});
  const pause=chat('先停第二次校准。','pause');
  await pause.stop(stopped.id);
  assert.equal(jobs.approve(ticket(stopped)).status,'stopped');
  await assert.rejects(pause.run({id:stopped.id}),/叫停/);
  await assert.rejects(pause.run({id:stopped.id,retry:true,expectedAttempt:0}),/失败或中断/);
  await assert.rejects(pause.run({id:stopped.id,resume:true,expectedAttempt:0}),/新研究者发言/);
  await delay(5);
  const resume=chat('恢复之前叫停的第二次校准。','resume');
  await assert.rejects(resume.run({id:stopped.id,resume:true,expectedAttempt:0,directionTurn:'Q1'}),/新研究者发言/);
  assert.equal((await resume.run({id:stopped.id,resume:true,expectedAttempt:0})).authorization.source,'director');
  const failure=await state(jobs,stopped,'failed');
  assert.deepEqual(failure.decisions.map(d=>d.action),['stop','resume']);
  const paused=await resume.stop(stopped.id);
  assert.equal(paused.status,'stopped');assert.equal(jobs.readReceipt('study',stopped.id,1).status,'failed');
  await assert.rejects(resume.run({id:stopped.id,retry:true,expectedAttempt:1}),/失败或中断/);
 }finally{await jobs.close();}
}

async function checkFrozenDirectionScope(parent){
 const home=await mkdtemp(join(parent,'job-scope-')),executions=[];
 const adapter=directionScope=>({...fixture,directionScope,async execute({jobId}){
  executions.push(jobId);return {status:'ready'};
 }});
 let direction={mode:'proceed'};
 const open=scope=>openHostJobs({home,adapters:[adapter(scope)],readDirection:()=>direction});
 let jobs=open('execute');
 try{
  const manifest={title:'测量准备与采样'},queued=submit(jobs,'fixture',manifest);
  jobs.approve(ticket(queued));await jobs.close();
  direction={mode:'prepare'};
  jobs=open('prepare');
  assert.equal(jobs.get('study',queued.id).directionScope,'execute');
  assert.equal(jobs.get('study',queued.id).status,'stopped');
  assert.deepEqual(executions,[]);
  const replacement=submit(jobs,'fixture',manifest);
  assert.notEqual(replacement.id,queued.id);assert.equal(replacement.authorization,null);
  assert.throws(()=>jobs.approve(ticket(queued)),{code:'stale_project'});
  jobs.approve(ticket(replacement));await state(jobs,replacement,'succeeded');
  const draft=submit(jobs,'fixture',{title:'另一项准备工作'});
  const pending=submit(jobs,'fixture',{title:'排队中的准备工作'});jobs.approve(ticket(pending));
  await jobs.close();direction={mode:'proceed'};jobs=open('execute');
  assert.equal(jobs.get('study',draft.id).directionScope,'prepare');
  assert.throws(()=>jobs.approve(ticket(draft)),{code:'stale_project'});
  await state(jobs,pending,'failed');
  assert.equal(jobs.readReceipt('study',pending.id,1).startedAt,null);
  assert.deepEqual(executions,[replacement.id]);
  assert.equal(jobs.readReceipt('study',replacement.id,1).status,'succeeded');
 }finally{await jobs.close();}
}

async function checkScientificReceiptExtension(parent){
 const home=await mkdtemp(join(parent,'job-science-')),bytes=Buffer.from('x,y\n1,2\n');
 const file={name:'observed.csv',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
 const adapter={...script,id:'instrument.measure',execute:async({manifest})=>{
  if(manifest.legacy)return {status:'completed',interpreter:{ref:'system',pythonVersion:'3.11.5'},artifacts:[]};
  return {status:'completed',scientific:{schema:manifest.format||'yanxu.scientific/v1',
   execution:{environmentRef:'bench-4',runtimeName:'LabReader',runtimeVersion:'2.4.1',privateLog:'omit'},
   delivery:{publishedCount:99}},result:{generatedFileCount:4,generatedFiles:manifest.invalid?['one']:['one','two','three','four']},
   artifacts:manifest.invalid?[file,{...file,name:'broken.csv',sha256:'invalid'}]:[file]};
 },readArtifact:async()=>bytes};
 let jobs=openHostJobs({home,adapters:[adapter,{...adapter,id:'python.experiment'}]});
 async function run(capability,manifest){
  const job=submit(jobs,capability,manifest);jobs.approve(ticket(job));await state(jobs,job,'succeeded');return job;
 }
 try{
  const job=await run(adapter.id,{outputs:['observed.csv','planned.csv']});
  const historical=jobs.readReceipt('study',job.id,1),posted=jobs.conversationReceipts('study',job.id,1)[0];
  assert.deepEqual(historical.delivery,{declaredCount:2,publishedCount:1,reportedGeneratedCount:4});
  assert.deepEqual(historical.execution,{environmentRef:'bench-4',runtimeName:'LabReader',runtimeVersion:'2.4.1',
   interpreterRef:null,binarySha256:null,environmentReceiptRef:null});
  assert.deepEqual(posted.delivery,historical.delivery);assert.deepEqual(posted.execution,historical.execution);
  assert.deepEqual(await jobs.readArtifact({projectId:'study',id:job.id,attempt:1,name:file.name}),bytes);
  const bad=await run(adapter.id,{invalid:true}),invalid=jobs.readReceipt('study',bad.id,1);
  assert.deepEqual(invalid.delivery,{declaredCount:null,publishedCount:null,reportedGeneratedCount:null});
  const invalidPost=jobs.conversationReceipts('study',bad.id,1)[0];
  assert.equal(invalidPost.fileCount,0);assert.deepEqual(invalidPost.values,[]);
  const newer=await run(adapter.id,{format:'unrelated/v2'});
  assert.equal(jobs.conversationReceipts('study',newer.id,1)[0].delivery,undefined);
  const legacy=await run('python.experiment',{legacy:true,outputs:[]});
  assert.equal(jobs.readReceipt('study',legacy.id,1).execution.pythonVersion,'3.11.5');
  const unrelated=await run(adapter.id,{legacy:true,outputs:[]});
  assert.equal(jobs.readReceipt('study',unrelated.id,1).execution,undefined);
  await jobs.close();jobs=openHostJobs({home,adapters:[]});
  assert.deepEqual(jobs.conversationReceipts('study',job.id,1)[0].execution,historical.execution);
  const directorTools=new Map(),worker={sharedTool(){}},project={id:'study',cp:{discussionLog:[]}};
  registerJobTools({directorTool:(name,_desc,_schema,handler)=>directorTools.set(name,handler)},
   {experimentServer:worker,resourceServer:worker},{project,hostJobs:jobs,save(){}},new Set());
  const read=await directorTools.get('read_host_job')({id:job.id,attempt:1});
  assert.deepEqual(read.execution,historical.execution);assert.deepEqual(read.delivery,historical.delivery);
 }finally{await jobs.close();}
}

async function checkProjectDirection(parent){
 const home=await mkdtemp(join(parent,'direction-'));
 const store=openProjectStore(home),invoked=[];
 const execute=async({manifest,signal})=>{
  invoked.push(manifest.title);
  if(manifest.hold)await delay(20_000,null,{signal});
  return {status:'ready'};
 };
 const prep={...fixture,id:'setup',directionScope:'prepare',execute};
 const science={...fixture,dependencies:({manifest})=>manifest.requires||[],execute};
 const jobs=openHostJobs({home,adapters:[prep,science],readDirection:store.researchDirection});
 const project={id:'study',cp:{}};
 function saveDirection(mode){
  const record={mode,at:new Date().toISOString(),sourceTurn:'Q1',operation:'direction-'+mode};
  project.cp.researchDirection=record;store.save(project);
  return record;
 }
 try{
  const env=submit(jobs,'setup',{title:'live env',hold:true});
  const other=submit(jobs,'fixture',{title:'other project',hold:true},'other');
  jobs.approve(ticket(env));jobs.approve(ticket(other));
  await state(jobs,env,'running');await state(jobs,other,'running');
  const unapproved=submit(jobs,'fixture',{title:'draft'});
  const pending=submit(jobs,'fixture',{title:'waiting for own env',requires:[{id:env.id,fingerprint:env.fingerprint,capability:env.capability}]});
  assert.equal(jobs.approve(ticket(pending)).status,'waiting_dependency');
  const prepare=saveDirection('prepare');
  assert.deepEqual(jobs.applyDirection('study',prepare).map(x=>x.id),[pending.id]);
  assert.throws(()=>jobs.approve(ticket(unapproved)),/研究方向/);
  assert.equal(jobs.get('study',unapproved.id).status,'awaiting_approval');assert.equal(jobs.get('study',env.id).status,'running');

  const queued=submit(jobs,'setup',{title:'second setup'});
  jobs.approve(ticket(queued));
  const paused=saveDirection('paused');
  const stopped=jobs.applyDirection('study',paused);
  assert.deepEqual(new Set(stopped.map(x=>x.id)),new Set([env.id,queued.id,unapproved.id]));
  assert.deepEqual(jobs.applyDirection('study',paused),[]);
  assert.equal(jobs.decisionsForOperation('study',paused.operation).length,3);
  assert.deepEqual(jobs.decisionsForOperation('other',paused.operation),[]);
  assert.equal(jobs.get('study',unapproved.id).attempt,0);assert.equal(jobs.get('study',unapproved.id).receiptRef,null);
  assert.equal(jobs.readReceipt('study',queued.id,1).startedAt,null);
  await state(jobs,env,'stopped');
  assert.equal(jobs.get('other',other.id).status,'running');
  assert.throws(()=>jobs.retry(ticket(jobs.get('study',env.id))),/研究方向/);
  assert.throws(()=>submit(jobs,'setup',{title:'late stale worker'}),/项目已暂停/);
  jobs.applyDirection('study',saveDirection('proceed'));
  for(const job of [env,queued,unapproved,pending])assert.equal(jobs.get('study',job.id).status,'stopped');
  const next=submit(jobs,'fixture',{title:'direction changed between approval and start'});
  jobs.approve(ticket(next));
  saveDirection('discuss'); // Simulate a persisted direction before its cancellation hook is delivered.
  assert.equal((await state(jobs,next,'stopped')).receiptRef,jobs.readReceipt('study',next.id,1).receiptRef);
  assert.deepEqual(invoked,['live env','other project']);
 }finally{await jobs.close();store.close();}
}

async function checkBackgroundVerification(parent){
 const home=await mkdtemp(join(parent,'background-verify-'));
 const readings=new Map(),repairs=new Map(),holds=new Map();
 const grantAt='2026-10-11T01:23:45Z';
 let legacyGranted=true;
 const adapter={...fixture,id:'instrument',resourceClaims:()=>[{key:'single-instrument',mode:'exclusive'}],
  priorGrant:({projectId,manifest})=>projectId==='study'&&manifest.title==='legacy'&&legacyGranted?{at:grantAt,receipt:{reference:73}}:null,
  execute:async({manifest,attempt,signal})=>{
   if(holds.has(manifest.title))await delay(20_000,null,{signal});
   if(attempt>1)repairs.set(manifest.title,(repairs.get(manifest.title)||0)+1);
   return attempt>1&&manifest.broken?{status:'blocked'}:{status:'ready',reference:17};
  },
  recheck:async({manifest,receipt,signal})=>{
   readings.set(manifest.title,(readings.get(manifest.title)||0)+1);
   if(manifest.title==='legacy')assert.equal(receipt.reference,73);
   if(manifest.revoke)legacyGranted=false;
   if(manifest.holdVerify)await delay(20_000,null,{signal});
   if(manifest.invalidProbe)throw Error('探针未能交付有效读数');
   return {status:'blocked',reason:'确认实际环境与规格不符'};
  }};
 let jobs=openHostJobs({home,adapters:[adapter]});
 const request=manifest=>submit(jobs,'instrument',manifest);
 async function calibrated(manifest){
  const job=request(manifest);
  jobs.approve(ticket(job));return state(jobs,job,'succeeded');
 }
 try{
  const existing=await calibrated({title:'prior'});
  holds.set('busy',true);
  const busy=request({title:'busy'});jobs.approve(ticket(busy));await state(jobs,busy,'running');
  const command={...ticket(existing),repairOnFailure:true};
  const queued=jobs.queueRecheck(command);
  assert.equal(queued.status,'queued');assert.equal(queued.kind,'verify');assert.equal(queued.repairOnFailure,true);
  assert(!readings.has('prior'));
  assert.equal(jobs.queueRecheck(command).attempt,2);
  // Closing interrupts the current holder but preserves the waiting verification and its exact repair intent.
  await jobs.close();jobs=openHostJobs({home,adapters:[adapter]});
  const repaired=await state(jobs,existing,'succeeded');
  assert.equal(repaired.attempt,3);assert.equal(repaired.fingerprint,existing.fingerprint);
  assert.equal(jobs.readReceipt('study',existing.id,2).repairAttempt,3);
  assert.equal(jobs.readReceipt('study',existing.id,2).status,'failed');
  assert.equal(jobs.queueRecheck(command).attempt,3);assert.equal(repairs.get('prior'),1);
  const historical=await jobs.recheck(command);assert.equal(historical.kind,'verify');assert.equal(historical.attempt,2);

  const broken=await calibrated({title:'broken',broken:true});
  const [a,b]=await Promise.all([jobs.recheck({...ticket(broken),repairOnFailure:true}),jobs.recheck(ticket(broken))]);
  assert.equal(a.attempt,2);assert.equal(a.status,'failed');assert.deepEqual(a,b);
  const finalFailure=await state(jobs,broken,'failed');
  assert.equal(finalFailure.attempt,3);assert.equal(jobs.queueRecheck({...ticket(broken),repairOnFailure:true}).attempt,3);
  assert.equal(readings.get('broken'),1);assert.equal(repairs.get('broken'),1);

  for(const manifest of [{title:'verify only'},{title:'broken probe',invalidProbe:true}]){
   const job=await calibrated(manifest);
   jobs.queueRecheck({...ticket(job),repairOnFailure:Boolean(manifest.invalidProbe)});
   assert.equal((await state(jobs,job,'failed')).attempt,2);
   assert.equal(jobs.readReceipt('study',job.id,2).repairAttempt,null);assert(!repairs.has(manifest.title));
  }
  const paused=await calibrated({title:'stopped probe',holdVerify:true});
  jobs.queueRecheck({...ticket(paused),repairOnFailure:true});
  const running=await state(jobs,paused,'running');
  jobs.stop(ticket(running));jobs.stop(ticket(running));
  assert.equal((await state(jobs,paused,'stopped')).attempt,2);
  assert.equal(jobs.readReceipt('study',paused.id,2).repairAttempt,null);assert(!repairs.has('stopped probe'));

  const cancellable=await calibrated({title:'cancel while queued'});
  const interrupted=await calibrated({title:'exit during verification',holdVerify:true});
  jobs.queueRecheck({...ticket(interrupted),repairOnFailure:true});await state(jobs,interrupted,'running');
  const waiting=jobs.queueRecheck({...ticket(cancellable),repairOnFailure:true});
  jobs.stop(ticket(waiting));
  assert.equal(jobs.readReceipt('study',cancellable.id,2).status,'stopped');
  await jobs.close();jobs=openHostJobs({home,adapters:[adapter]});
  assert.equal(jobs.get('study',interrupted.id).status,'interrupted');
  assert.equal(jobs.readReceipt('study',interrupted.id,2).repairAttempt,null);
  assert(!repairs.has('exit during verification'));assert(!readings.has('cancel while queued'));

  const denied=request({title:'no prior grant'}),legacy=request({title:'legacy',revoke:true});
  assert.throws(()=>jobs.queueRecheck({...ticket(denied),grant:{at:grantAt}}),{code:'forbidden'});
  const migrated=jobs.queueRecheck({...ticket(legacy),repairOnFailure:true});
  assert.equal(migrated.kind,'verify');assert.equal(migrated.attempt,1);assert.equal(migrated.authorization.at,grantAt);
  const revoked=await state(jobs,legacy,'failed');
  assert.equal(revoked.attempt,1);assert.equal(readings.get('legacy'),1);assert(!repairs.has('legacy'));
  assert.equal(jobs.readReceipt('study',legacy.id,1).repairAttempt,null);
 }finally{await jobs.close();}
}

if(process.argv[2]==='crash'){
 const store=openProjectStore(process.argv[3]);
 const jobs=openHostJobs({home:process.argv[3],adapters:[script],concurrency:2,readDirection:store.researchDirection});
 const interrupted=submit(jobs,'measurement',{input:41,pause:true});
 const pausedRunning=submit(jobs,'measurement',{input:37,pause:true},'paused-study');
 jobs.approve(ticket(interrupted));jobs.approve(ticket(pausedRunning));
 await state(jobs,interrupted,'running');await state(jobs,pausedRunning,'running');
 const queued=submit(jobs,'measurement',{input:43});
 const pausedQueued=submit(jobs,'measurement',{input:19},'paused-study');
 const pausedDraft=submit(jobs,'measurement',{input:29},'paused-study');
 jobs.approve(ticket(queued));jobs.approve(ticket(pausedQueued));
 // Real SIGKILL after project commit and before live stop propagation.
 store.save({id:'paused-study',cp:{researchDirection:{mode:'paused',operation:'crash-pause',sourceTurn:'Q1',at:new Date().toISOString()}}});
 process.send({interrupted,queued,pausedRunning,pausedQueued,pausedDraft});
}else{
 const home=await mkdtemp(join(tmpdir(),'yanxu-host-jobs-'));
 let jobs,child,restoredStore;
 try{
  await checkFrozenDirectionScope(home);
  await checkScientificReceiptExtension(home);
  await checkAcceleratorScheduling(home);
  await checkBackgroundVerification(home);
  await checkDraftOwnership(home);
  await checkScientificDraftValidation(home);
  await checkDurableDependencies(home);
  await checkDirectorControl(home);
  await checkProjectDirection(home);
  const pending=Promise.withResolvers();
  const seen=[];
  const target={projectId:'study',manifest:{environmentRef:'ENV1',spec:{packages:['pip'],torchChannel:'pypi'}}};
  const installation=createEnvironmentJobAdapter(),science=createScientificPythonJob({getProject:()=>null});
  const [exclusive]=installation.resourceClaims(target),key=exclusive.key;
  assert.match(key,/^study\/python-environment\/PY-[a-f0-9]{32}$/);assert.equal(exclusive.mode,'exclusive');
  assert.equal(installation.resourceClaims({...target,manifest:{...target.manifest,environmentRef:'ENV9'}})[0].key,key);
  assert.notEqual(installation.resourceClaims({...target,projectId:'other'})[0].key,key);
  assert.deepEqual(science.resourceClaims({...target,manifest:{environmentRef:'ENV9',environmentId:key.split('/').at(-1)}}),[{key,mode:'shared'}]);
  assert.deepEqual(science.resourceClaims({...target,manifest:{environmentRef:'system'}}),[]);
  const accessGates=new Map();
  const locked={...fixture,id:'env-lease',resourceClaims:({manifest})=>[{key:manifest.key,mode:manifest.mode}],
   execute:async({manifest})=>{
    const gate=accessGates.get(manifest.title);
    if(gate)await gate.promise;
    return {status:'ready'};
   }};
  let rechecks=0;
  const env={...fixture,execute:async({manifest,signal,onProgress,attempt})=>{
   seen.push(manifest.title);
   if(manifest.ackOnly)return {status:'running'};
   if(manifest.hold){
    onProgress({stage:'calibration',message:'校准中'});
    await new Promise((resolve,reject)=>{
     signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
     pending.promise.then(resolve,reject);
    });
   }
   if(manifest.breakOnce&&attempt===1)return {status:'blocked',reason:'该标尺尚未校正'};
   return {status:'ready',reference:17};
  },recheck:async({receipt})=>{
   assert.equal(receipt.reference,17);rechecks++;
   return {status:'blocked',reason:'实际情况已发生变化'};
  }};
  jobs=openHostJobs({home,adapters:[env,script,locked],concurrency:2});
  assert.throws(()=>openHostJobs({home,adapters:[env]}),{code:'project_busy'});
  assert.deepEqual(jobs.capabilities('director').map(v=>v.id),['fixture','env-lease']);
  assert.throws(()=>jobs.request({projectId:'study',role:'director',capability:'measurement',manifest:{input:1}}),{code:'forbidden'});
  const one=submit(jobs,'fixture',{title:'本机校准',hold:true});
  const reordered=submit(jobs,'fixture',{hold:true,title:'本机校准'});
  assert.equal(reordered.id,one.id);
  const separate=submit(jobs,'fixture',one.manifest,'another');
  assert.notEqual(separate.fingerprint,one.fingerprint);
  const two=submit(jobs,'measurement',{input:17,pause:true});
  const three=submit(jobs,'measurement',{input:23});
  assert.throws(()=>jobs.approve({...ticket(two),fingerprint:three.fingerprint}),{code:'stale_project'});
  assert.throws(()=>jobs.approve({...ticket(one),projectId:'another'}),{code:'not_found'});
  assert.deepEqual(seen,[]);
  for(const job of [one,two,three])jobs.approve(ticket(job));
  await state(jobs,one,'running');await state(jobs,two,'running');
  assert.equal(jobs.get('study',three.id).status,'queued');
  assert.equal(jobs.get('study',one.id).progress.message,'校准中');
  assert(!('manifest' in jobs.list('study')[0])&&!('receipt' in jobs.list('study')[0]));
  jobs.stop(ticket(jobs.get('study',two.id)));
  await state(jobs,two,'stopped');
  const result=await state(jobs,three,'succeeded');
  const ack=submit(jobs,'fixture',{title:'只有启动通知',ackOnly:true});
  jobs.approve(ticket(ack));
  assert.match((await state(jobs,ack,'failed')).receipt.reason,/终态回执/);
  assert.equal(result.receipt.value,46);
  assert.equal((await jobs.readArtifact({...ticket(result),attempt:1,name:'output.csv'})).toString(),'46');
  await assert.rejects(jobs.readArtifact({...ticket(result),attempt:1,name:'different.csv'}),{code:'not_found'});
  corruptDownload=true;
  await assert.rejects(jobs.readArtifact({...ticket(result),attempt:1,name:'output.csv'}),{code:'run_incomplete'});
  corruptDownload=false;
  assert.equal(jobs.approve(ticket(result)).attempt,1);
  assert.throws(()=>jobs.retry(ticket(result)),{code:'stale_project'});
  pending.resolve();await state(jobs,one,'succeeded');
  const original=jobs.readReceipt('study',one.id,1);
  assert.equal(original.receipt.reference,17);
  const [drift,sameDrift]=await Promise.all([jobs.recheck(ticket({...one,attempt:1})),jobs.recheck(ticket({...one,attempt:1}))]);
  assert.equal(rechecks,1);assert.deepEqual(sameDrift,drift);
  assert.equal(drift.kind,'verify');assert.equal(drift.attempt,2);assert.equal(drift.status,'failed');
  assert.deepEqual(jobs.readReceipt('study',one.id,1),original);
  const restored=jobs.retry(ticket(drift));assert.equal(restored.attempt,3);
  assert.equal(jobs.retry(ticket(drift)).attempt,3); // the same button POST may be delivered twice
  assert.throws(()=>jobs.stop({...ticket(restored),expectedAttempt:2}),{code:'stale_project'});
  await state(jobs,restored,'succeeded');
  // A resource repair needs exclusive use of the venv. Independent projects/objects can use the remaining slot.
  for(const title of ['reader','writer','later reader'])accessGates.set(title,Promise.withResolvers());
  function lease(title,key,mode){const job=submit(jobs,'env-lease',{title,key,mode});return jobs.approve(ticket(job));}
  const reader=lease('reader','venv/A','shared');await state(jobs,reader,'running');
  const writer=lease('writer','venv/A','exclusive'),later=lease('later reader','venv/A','shared');
  const independent=lease('other venv','venv/B','exclusive');
  await state(jobs,independent,'succeeded');
  assert.equal(jobs.get('study',writer.id).status,'queued');assert.equal(jobs.get('study',later.id).status,'queued');
  accessGates.get('reader').resolve();await state(jobs,writer,'running');
  assert.equal(jobs.get('study',later.id).status,'queued');
  accessGates.get('writer').resolve();await state(jobs,later,'running');
  const secondReader=lease('concurrent reader','venv/A','shared');
  await state(jobs,secondReader,'succeeded');
  assert.equal(jobs.get('study',later.id).status,'running');
  accessGates.get('later reader').resolve();await state(jobs,later,'succeeded');
  await jobs.close();jobs=null;
  child=fork(fileURLToPath(import.meta.url),['crash',home],{stdio:['ignore','ignore','inherit','ipc']});
  const [{interrupted,queued,pausedRunning,pausedQueued,pausedDraft}]=await once(child,'message');
  const exited=once(child,'exit');child.kill('SIGKILL');await exited;child=null;
  restoredStore=openProjectStore(home);
  jobs=openHostJobs({home,adapters:[env,script],readDirection:restoredStore.researchDirection});
  for(const job of [pausedRunning,pausedQueued,pausedDraft])assert.equal(jobs.get('paused-study',job.id).status,'stopped');
  assert.equal(jobs.readReceipt('paused-study',pausedQueued.id,1).startedAt,null);
  assert.equal(jobs.get('paused-study',pausedDraft.id).attempt,0);
  assert.equal(jobs.decisionsForOperation('paused-study','crash-pause').length,3);
  const old=jobs.get('study',interrupted.id);
  assert.equal(old.status,'interrupted');assert.equal(old.attempt,1);assert(old.receipt.reason);
  assert(jobs.readReceipt('study',old.id,1).startedAt);
  assert.equal(jobs.approve(ticket(old)).status,'interrupted');
  assert.equal((await state(jobs,queued,'succeeded')).receipt.value,86);
  assert.equal(jobs.get('study',three.id).receiptRef,result.receiptRef);
  console.log('通过 · 公共队列、环境与加速器占用、独立并发、冻结依赖、联合授权、队列迁移、非阻塞复核、旧授权、按有效授权修复一次、终止与重启接续、历史回执。');
 }finally{
  if(child)child.kill('SIGKILL');
  await jobs?.close();restoredStore?.close();await rm(home,{recursive:true,force:true});
 }
}
