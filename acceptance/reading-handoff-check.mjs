// Go through the same project tools as the director with a throwaway shared library.
import {describeDiagnostic} from '../app/workflow/tool-diagnostics.mjs';
import {createRunActivity} from '../app/opencode/run-activity.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {projectTools} from '../app/opencode/research.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {experimentAdapter} from '../app/workflow/adapters/index.mjs';
import {roles} from '../app/workflow/roles.mjs';
import {browserVault,forkResearch} from '../app/workflow/vault.mjs';
import {collectLibrary,readWithLibrary} from '../app/workflow/library-intake.mjs';
import {authorKnowledge} from '../app/workflow/reader-article.mjs';
import {loadRolePolicy} from '../app/workflow/role-policy.mjs';
import {publishKnowledge,searchLibrary,missingUnits,matchingEditions,searchQuestions,reviseReading,readEdition as inspectEdition,includeReaderArticles} from '../bin/shared-knowledge.mjs';
import {readBoardDetail} from '../app/workflow/board.mjs';
import {readResearchDetail} from '../app/workflow/discuss.mjs';
import {backup,storeOriginal,unpack} from '../app/opencode/backup.mjs';
import {createWorkbenchHttp} from '../app/opencode/workbench-http.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {workbenchLibrary} from '../app/opencode/workbench-library.mjs';
import {applyPaperChanges,paperState} from '../app/opencode/batch-updates.mjs';
import {verifiedPaperProgress} from '../app/opencode/verified-progress.mjs';
import {calibrationPdf,sampleKnowledge} from './reader-fixture.mjs';
import {extractPdf} from '../app/research/literature.mjs';
import {pdfPageCache} from '../app/opencode/pdf-page-cache.mjs';

const home=await mkdtemp(join(tmpdir(),'yanxu-single-reading-'));
process.env.YANXU_LIBRARY_DIR=join(home,'library');
const paper={id:'paper-one',title:'测试论文',url:'project/sample',sourceKind:'PDF 原文文本',original:'a'.repeat(64),
 coverage:'两页 PDF 转录',abstract:'# PDF 第 1 页\n方法和作者主张\n# PDF 第 2 页\n验证条件与适用范围'};
const empty=()=>createWorkflow({experiment:null}).snapshot();
let project={id:'test-project',goal:'方法在什么条件下成立',papers:[paper],cp:empty()};
const calls=[];
async function invoke({role,task,input}){
 calls.push({role,task});
 if(task===roles.director.closeRead){
  assert.equal(role,'director');
  const result={...sampleKnowledge({...input,claim:'材料报告的结果',limit:'限定于所述设置'}),claim:'材料报告的结果',limit:'限定于所述设置',id:paper.id};
  result.units[0].refs=[input.evidence[1].key];
  return {data:result,model:'test',usage:{}};
 }
 if(task===roles.director.read){
  assert(input.materials[0].registeredNote);
  return {data:{notes:[],select:[paper.id],synthesis:input.materials[0].registeredNote.claim},model:'test',usage:{}};
 }
 if(task===roles.knowledge.fillUnits)return {data:sampleKnowledge(input),model:'test',usage:{}};
 assert.equal(task,roles.knowledge.catalogHandoff);
 assert.equal(role,'knowledge');
 assert.deepEqual(Object.keys(input.notes[0]).sort(),['id','title','claim','limit','coverage','questions'].sort());
 if(calls.length===2)throw Error('模拟分类服务中断');
 return {data:{entries:[{id:paper.id,kind:'方法',tags:['测试']}]},model:'test',usage:{}};
}
const connect=(save=()=>{},reportOnly=false,reader=invoke,toolHome=home)=>projectTools({project,home:toolHome,invoke:reader,save,reportOnly,note(){},findReading:()=>null,signal:new AbortController().signal,question:project.goal});
let tools=connect();
const server=createServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(c);
 await tools.serve(req,res,JSON.parse(Buffer.concat(chunks)));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
async function rpc(method,params,signal){
 const response=await fetch('http://127.0.0.1:'+server.address().port,{method:'POST',signal,headers:{Accept:'application/json, text/event-stream','Content-Type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 const {result,error}=await response.json();
 if(error)throw Error(error.message);
 return result;
}
async function call(name,args){
 const result=await rpc('tools/call',{name,arguments:args});
 if(result.isError)throw Error(result.content[0].text);
 return JSON.parse(result.content[0].text);
}
async function checkToolContract(){
 const full=(await rpc('tools/list',{})).tools;
 const shared=['lookup','project_state','read_evidence'];
 const interactive=['record_research_note','resolve_handoff','record_direction','review_direction_requirement','consult_handoff','delegate_research','design_experiment','dispatch_plan','import_paper','inspect_project_records','inspect_local_hardware','list_saved_evidence',
  'inspect_experiment_attempt','list_widgets','put_widget','queue_papers','read_archived_experiment','read_environment','read_paper','remove_widget','request_environment','revise_metric_direction','search_discussion','search_papers'];
 assert.deepEqual(full.map(tool=>tool.name).sort(),[...shared,...interactive].sort());
 const dispatch=full.find(tool=>tool.name==='dispatch_plan').inputSchema;
 assert(dispatch.required.includes('planRef'));
 assert(!dispatch.required.includes('approvalTurn'));
 assert.deepEqual(dispatch.properties.scope.enum,['prepare','execute']);

 tools=connect(undefined,true);
 const report=(await rpc('tools/list',{})).tools;
 assert.deepEqual(report.map(tool=>tool.name).sort(),[...shared].sort());
 for(const tool of report.filter(t=>t.name!=='project_state'))assert.deepEqual(tool,full.find(candidate=>candidate.name===tool.name));
 const reportState=report.find(t=>t.name==='project_state').inputSchema;
 assert.deepEqual(reportState.properties,{});
 assert(full.find(t=>t.name==='project_state').inputSchema.properties.turn);
 assert((await rpc('tools/call',{name:'project_state',arguments:{turn:'Q1'}})).isError);
 // Calling an absent tool by name must not reach its handler or mutate the worker.
 const before=structuredClone(project.cp);
 await assert.rejects(call('queue_papers',{titles:['不应登记的题名']}),/not found/i);
 await assert.rejects(call('read_paper',{key:paper.id,view:'receipt'}),/not found/i);
 await assert.rejects(call('request_environment',{purpose:'配置后台论文登记环境'}),/not found/i);
 assert.deepEqual(project.cp,before);
 await assert.rejects(call('read_evidence',{refs:['X:read/unregistered/paper/reading_note']}),/固定版次/);
 assert.equal(tools.supplied.size,0);
 assert.deepEqual((await call('project_state',{})).paperQueue,[]);
 tools=connect();
 await assert.rejects(call('queue_papers',{titles:['Valid paper'],keys:['absent-paper']}),/已有的论文编号/);
 assert.deepEqual(project.cp,before);
 const selected=await call('queue_papers',{keys:[paper.id,paper.id]});
 assert.equal(selected.length,1);assert.equal(selected[0].key,paper.id);
 assert.equal((await call('queue_papers',{}))[0].key,paper.id);
 project.cp=structuredClone(before);tools=connect();
 await assert.rejects(call('queue_papers',{titles:['Valid paper','!!!']}),/完整题名/);
 assert.deepEqual(project.cp,before);
 assert.equal(tools.batchRequested,false);
 tools=connect(()=>{throw Error('模拟批次写入失败');});
 await assert.rejects(call('queue_papers',{titles:['Valid paper']}),/批次写入失败/);
 assert.deepEqual(project.cp,before);
 assert.equal(tools.batchRequested,false);
 tools=connect();
}
async function checkLiteratureDirection(source,oldEdition,newEdition,projectPassage){
 const second={...paper,id:'paper-two',original:'b'.repeat(64),url:'project/second',abstract:'# PDF 第 1 页\n第二篇的观测设置和对照'};
 const copy={...paper,id:'duplicate-upload',title:'同份 PDF 的本地文件名',url:'project/copy'};
 const additional=Array.from({length:6},(_,i)=>({...paper,id:'study-'+i,url:'project/study-'+i,original:String(i+2).repeat(64),
  abstract:'# PDF 第 1 页\n实验条件 '+i}));
 const question='比较两篇同名论文的观测设置，同时核对八篇论文的方法依据';
 project={...source,id:'literature-review',goal:question,papers:[...source.papers,second,copy,...additional],cp:structuredClone(source.cp),
  lastRun:{action:'talk',state:'running',op:'review-literature',pendingTurn:{id:'Q1',question}}};
 tools=connect();
 try{
  async function rejectedReview(args,code){
   const result=await rpc('tools/call',{name:'review_direction_requirement',arguments:args});
   assert.equal(result.isError,true);
   const error=JSON.parse(result.content[0].text);
   assert.equal(error.code,code);
   assert.equal(error.execution,'not_recorded');
   return error;
  }
  const finding={revision:1,item:1,status:'supported',finding:'已核对所引范围中的观测设置'};
  const empty=await rejectedReview(finding,'review_target_missing');
  assert.equal(empty.current,null);
  assert.equal(empty.retry,'after_state_change');
  await call('record_direction',{direction:'比较两篇论文报告的观测设置',mode:'discuss',
   requirements:[{kind:'literature',text:'核对两篇来源中的设置',minimumPapers:2},
    {kind:'literature',text:'核对八篇来源中的方法',minimumPapers:8}]});
  assert.equal((await call('project_state',{turn:'current'})).directions[0].requirements[0].minimumPapers,2);
  const samePaper=[projectPassage,'X:library/'+oldEdition+'/passage_001','X:library/'+newEdition+'/reading_note'];
  const review={...finding,refs:samePaper};
  const wrongTarget=await rejectedReview({...review,item:3},'review_target_missing');
  assert.deepEqual(wrongTarget.current,{revision:1,items:[{item:1,kind:'literature'},{item:2,kind:'literature'}]});
  assert.deepEqual(wrongTarget.nextCall,{tool:'project_state',arguments:{}});
  const current=(await call(wrongTarget.nextCall.tool,wrongTarget.nextCall.arguments)).researchDirection;
  assert.equal(current.requirements[0].item,review.item);
  await rejectedReview({...review,revision:2},'review_target_missing');
  await rejectedReview({...review,status:'partial'},'review_status_invalid');
  await call('lookup',{query:paper.title});
  const unknown=await rejectedReview({...review,refs:['wrong-paper-id']},'review_evidence_unread');
  assert.equal(unknown.nextCall.tool,'list_saved_evidence');
  const unread=await rejectedReview(review,'review_evidence_unread');
  assert.equal(unread.retry,'after_evidence');
  assert.equal(unread.unreadCount,3);
  assert.equal(unread.nextCall.tool,'read_evidence');
  await call(unread.nextCall.tool,unread.nextCall.arguments);
  const incomplete=await rejectedReview(review,'review_evidence_insufficient');
  assert.equal(incomplete.distinctPapers,1);
  assert.equal(incomplete.minimumPapers,2);
  assert.equal(project.cp.requirementReviews?.length||0,0);
  const duplicate=await call('read_paper',{key:copy.id,pages:[1]});
  await assert.rejects(call('review_direction_requirement',{...review,refs:[...samePaper,duplicate.evidence[0].ref]}),/已回读 1 篇/);
  const partial=await call('review_direction_requirement',{...review,status:'partial',gap:'只核对了一个来源'});
  assert.equal(partial.status,'partial');
  const other=await call('read_paper',{key:second.id,pages:[1]});
  const supported={...review,refs:[...samePaper,other.evidence[0].ref]};
  const accepted=await call('review_direction_requirement',supported);
  assert.equal(accepted.status,'supported');
  assert.deepEqual(await call('review_direction_requirement',supported),accepted);
  assert.equal(project.cp.requirementReviews.length,2);
  assert.equal((await call('project_state',{turn:'current'})).directions[0].requirements[0].review.status,'supported');
  const previous={...review,status:'partial',gap:partial.gap};
  const conflict=await rejectedReview(previous,'review_turn_conflict');
  assert.equal(conflict.conflict,'superseded');
  assert.deepEqual(conflict.current,accepted);
  assert.equal(project.cp.requirementReviews.length,2);
  const correction={...previous,requestId:'revisit-scope',expectedReviewVersion:conflict.current.reviewVersion};
  const corrected=await call('review_direction_requirement',correction);
  assert.equal(corrected.reviewVersion,3);
  assert.deepEqual(await call('review_direction_requirement',correction),corrected);
  assert.equal(project.cp.requirementReviews.length,3);
  assert.deepEqual((await call(conflict.nextCall.tool,conflict.nextCall.arguments)).directions[0].requirements[0].review,corrected);
  assert.equal((await call('project_state',{})).requirementProgress[0].status,'partial');
  const refs=[samePaper[1],other.evidence[0].ref];
  for(const sample of additional)refs.push((await call('read_paper',{key:sample.id,pages:[1]})).evidence[0].ref);
  tools=connect();
  const eight={revision:1,item:2,status:'supported',finding:'逐项读到八份方法材料',refs};
  // A repeated request may become valid without any argument changing, even within the same turn.
  for(const [remaining,batch] of [[8,6],[2,2]]){
   const next=await rejectedReview(eight,'review_evidence_unread');
   assert.equal(next.unreadCount,remaining);
   assert.equal(next.nextCall.tool,'read_evidence');
   assert.equal(next.nextCall.arguments.refs.length,batch);
   await call(next.nextCall.tool,next.nextCall.arguments);
  }
  assert.equal((await call('review_direction_requirement',eight)).refs.length,8);
  const discussion='X:discussion/Q1';
  project.cp.discussionLog=[{id:'Q1',question:'论文看了吗？',answer:'已经看过'}];
  await call('read_evidence',{refs:[discussion]});
  await assert.rejects(call('review_direction_requirement',{...review,refs:[discussion]}),/需要回读过的论文/);
 }finally{project=source;tools=connect();}
}
async function checkArchivedRows(){
 const archive=empty();
 const rows=Array.from({length:70},(_,i)=>({id:'s'+(i+1),baseline:10,candidate:i===69?99:10,delta:i===69?89:0,outcome:i===69?'worsened':'unchanged'}));
 const meanRef='R1/observation/metrics/meanDelta', rowsRef='R1/observation/rows';
 archive.database.experiments.push({id:'E1',orderId:'W1',items:[{evidenceRefs:[meanRef,rowsRef]}]});
 archive.database.knowledge.push(...[1,2].map(revision=>({id:'OBS-E1',revision,kind:'项目观测',claim:'仅限该批',
  ...(revision===2?{correction:{previousRevision:1,text:'原行单位为秒',evidenceRefs:[meanRef]}}:{})})));
 archive.database.knowledge.push({id:'OBS-E2',revision:1,kind:'项目观测',claim:'另一轮观测'});
 archive.database.orders.push({id:'R1',parentId:'W1',to:'resources',status:'accepted',report:{observation:{type:'paired-values',rows,metrics:{better:'lower',baselineMean:10,meanDelta:89/70}}}});
 const original=structuredClone(project.cp);
 tools=projectTools({project,home,invoke,save(){},note(){},findArchive:()=>archive,signal:new AbortController().signal});
 const args={run:'archived',experiment:'E1'};
 const first=await call('read_archived_experiment',args);
 assert.equal(first.nextOffset,40);
 assert.equal(first.observationRef,'OBS-E1@2');
 const corrected=await call('read_archived_experiment',{...args,ref:first.observationRef});
 assert.equal(corrected.evidence.data.correction.text,'原行单位为秒');
 assert.equal((await call('read_archived_experiment',{...args,ref:'OBS-E1@1'})).evidence.data.correction,null);
 await assert.rejects(call('read_archived_experiment',{...args,ref:'OBS-E2@1'}),/不属于/);
 const mean=await call('read_archived_experiment',{...args,ref:meanRef});
 assert.equal(mean.evidence.data,89/70);
 assert.equal((await call('read_evidence',{refs:[mean.evidence.ref]}))[0].data,89/70);
 const page=await call('read_archived_experiment',{...args,ref:rowsRef,offset:40});
 assert.equal(page.evidence.data.length,30);
 assert.equal(page.evidence.data[29].candidate,99);
 assert.deepEqual((await call('read_evidence',{refs:[page.evidence.ref]}))[0].data,page.evidence.data);
 const second=await call('read_archived_experiment',{...args,offset:first.nextOffset});
 assert.equal(second.nextOffset,null);assert.equal(second.rowIndex.length,30);
 assert.equal(second.better,'lower');
 const index=second.rowIndex.findIndex(r=>r.outcome==='worsened' && r.delta===89);
 const detail=await call('read_archived_experiment',{...args,ref:second.rowRefs[index]});
 assert.equal(detail.evidence.data.candidate,99);assert.equal(detail.evidence.data.baseline,10);
 // Two restored copies may have worked on unrelated rounds since the correction.
 const link={id:'sample-paper',revision:1};
 archive.database.orders.push({id:'K1',status:'accepted',report:{materials:[link]}});
 archive.database.knowledge.push({...link,title:'配对协议',claim:'配对耗时',scopes:{}});
 archive.database.experiments[0].evidence=[link];
 const storage=await mkdtemp(join(home,'experiment-origin-'));
 const store=openProjectStore(storage);
 try{
  const prior=structuredClone(archive);
  prior.database.knowledge=prior.database.knowledge.filter(node=>node.revision===1);
  for(const [id,cp,count] of [['original',archive,2],['older-fork',prior,4]]){
   cp.runId='archived';
   cp.commits=Array.from({length:count},(_,i)=>({id:'C'+(i+1)}));
   store.save({id,goal:'本轮实验',cp,papers:[]});
  }
  assert.equal(store.archivedProject('archived','E1').id,'original');
  const browser=browserVault([store.get('older-fork'),store.get('original')]);
  const linked=browser.note(browser.catalog()[0].ref).experiments;
  assert.equal(linked.length,1);
  assert.equal(linked[0].projectId,'original');
  assert.equal(linked[0].correction.text,'原行单位为秒');
 }finally{store.close();}
 project.cp=original;tools=connect();
}
async function checkPendingAttempts(){
 const path=await mkdtemp(join(home,'pending-experiments-')),store=openProjectStore(path),before=structuredClone(project.cp);
 const goal='分别核验七张资源回执';
 try{
  for(let i=1;i<=7;i++){
   const seed=empty(),id='run-pending-'+i;
   const material={id:'attempt-method',title:goal,url:'project/paired',coverage:'摘要',abstract:'配对测量。'};
   const entry={id:material.id,revision:1};
   seed.goal=goal;seed.runId=id;seed.phase=i===7?'science_hold':'next_proposal';
   seed.database.knowledge.push({...entry,title:goal,source:material.url,tags:[],scopes:{}});
   seed.database.orders.push({id:'K1',status:'accepted',sourceRefs:[material],report:{materials:[entry]}},
    {id:'W1',to:'experiment',status:i===7?'delivered':'accepted',goal,planRef:'P1@1',protocol:{executor:'paired-values-v1'},requirements:[]},
    {id:'R1',to:'resources',status:'accepted',parentId:'W1',report:{executionReceipt:{executor:'paired-values-v1',device:{}},
     observation:{type:'paired-values',batch:'首批',metrics:{baselineMean:50,better:'lower'},
      rows:Array.from({length:83},(_,k)=>({id:'样本'+(k+1),baseline:50,candidate:k===82?50+i:50,delta:k===82?i:0,outcome:k===82?'worsened':'unchanged'}))}}});
   if(i!==7)seed.database.experiments.push({id:'E1',orderId:'W1',rawRef:'R1',summary:'已验收',evidence:[entry]});
   store.persistProject({id,goal,papers:[material],cp:seed});
  }
  tools=projectTools({project,home,invoke,save(){},note(){},signal:new AbortController().signal,
   searchPendingAttempts:store.searchPendingAttempts,getAttemptProject:store.get});
  const formal=await call('lookup',{query:goal});
  const rest=await call('lookup',{query:goal,experimentOffset:formal.nextExperimentOffset});
  assert.equal(formal.experiments.length,5);assert.equal(rest.experiments.length,1);
  assert(![...formal.experiments,...rest.experiments].some(record=>record.run==='run-pending-7'));
  const {items}=await call('inspect_experiment_attempt',{query:goal});
  assert.deepEqual(items.map(i=>[i.projectId,i.work,i.resource,i.rowCount,i.phase]),[['run-pending-7','W1','R1',83,'science_hold']]);
  const args={projectId:items[0].projectId,resource:items[0].resource};
  const last=await call('inspect_experiment_attempt',{...args,offset:80});
  assert.equal(last.archive,null);assert.equal(last.nextOffset,null);assert.equal(last.rowRefs.length,3);
  const row=await call('inspect_experiment_attempt',{...args,ref:last.rowRefs.at(-1)});
  assert.equal(row.evidence.data.delta,7);assert.equal(row.evidence.origin.status,'待科学验收');
  assert.equal((await call('read_evidence',{refs:[row.evidence.ref]}))[0].data.candidate,57);
  await assert.rejects(call('inspect_experiment_attempt',{...args,ref:'R9/observation/rows/样本83'}),/不属于/);
  const accepted=store.get(args.projectId);
  accepted.cp.database.experiments.push({id:'E1',orderId:'W1',rawRef:'R1'});store.save(accepted);
  assert.deepEqual((await call('inspect_experiment_attempt',{query:goal})).items,[]);
  assert.equal((await call('inspect_experiment_attempt',{...args,ref:last.rowRefs.at(-1)})).archive,'E1');
  assert.equal((await call('read_evidence',{refs:[row.evidence.ref]}))[0].origin.status,'待科学验收');
  const sample=experimentAdapter(),seed=createWorkflow({}).snapshot(),calibration='必须归还校准工装编号 CAL-X 的日志文件';
  seed.phase='awaiting_approval';
  seed.outputs={paperRefs:[],plan:{round:1,revision:1,question:'核对现场工装',requirements:sample.requirements,
   protocol:await sample.protocol(1),expectations:sample.requirements.map(({key})=>({key,expect:'保存全部行'}))}};
  const run=createWorkflow({checkpoint:seed,invoke:async({input})=>{
   const data=input.objective?{executionRequest:'按冻结协议复算',checks:['固定预算'],returnNeeds:[calibration],returnMeasures:[{op:'artifacts',paths:['observation/rows']}]}:
    input.localFacts?{ready:true,reason:'合成批次已核',retain:['原表'],returnCriteria:[{key:'R1-D1',expected:{op:'artifacts',paths:['observation/rows']}}]}:
    {items:input.requirements.map(({key})=>({key,finding:'已计算',interpretation:'仅限本批'})),limit:'仍缺工装日志'};
   return {data,model:'test',usage:{}};
  }});
  await run.step({approve:true,expectedRevision:1});
  while(run.phase!=='role_hold')await run.step();
  store.save({id:'calibration',goal:'现场工装验收',cp:run.snapshot(),papers:[]});
  const pendingCalibration=await call('inspect_experiment_attempt',{query:'CAL-X'});
  assert.deepEqual(pendingCalibration.items.map(item=>[item.resource,item.phase,item.rowCount]),[['R1','role_hold',6]]);
  const cal={projectId:'calibration',resource:'R1'};
  const receipt=await call('inspect_experiment_attempt',{...cal,ref:'R1/report'});
  assert.equal(receipt.archive,null);assert.equal(receipt.rowRefs.length,6);
  assert.deepEqual(receipt.evidence.data.deliverables.map(item=>[item.question,item.status]),[[calibration,'unmeasured']]);
  const missingLog=receipt.evidence.data.deliverables[0];
  assert.deepEqual(missingLog.attempted.evidenceRefs,['R1/observation/rows']);
  assert.deepEqual(missingLog.artifactRequest.names,['CAL-X']);
  assert.equal(missingLog.artifactRequest.requestedKind,'日志文件');
  assert.equal(missingLog.attempted.artifacts[0].kind,'observations');
  for(const ref of receipt.rowRefs)assert.equal((await call('inspect_experiment_attempt',{...cal,ref})).evidence.data.id,ref.split('/').at(-1));
 }finally{store.close();project.cp=before;tools=connect();}
}
async function checkLookupPages(){
 const papers=Array.from({length:25},(_,index)=>{
  const number=String(index+1).padStart(2,'0');
  return {id:'study-'+number,title:'Diffusion study '+number,url:'project/study-'+number,coverage:'摘要',abstract:'合成的分页测试材料。'};
 });
 papers.at(-1).title='Sampler comparison';
 const materials=papers.map(({id})=>({id,revision:1}));
 const knowledge=papers.map(p=>({id:p.id,title:p.title,source:p.url,revision:1,tags:['sampling'],
  scopes:{abstract_paraphrase:{body:p.abstract,coverage:p.coverage}}}));
 // The last paper matches the topic only through the question unit.
 knowledge.at(-1).questionUnits=sampleKnowledge({...papers.at(-1),claim:'样例结论',limit:'仅限本次测试',
  evidence:[{key:'abstract_paraphrase'}]}).units;
 knowledge.at(-1).questionUnits[0].question='Diffusion 的比较条件是什么？';
 for(const [index,node] of knowledge.slice(0,5).entries()){
  node.questionUnits=structuredClone(knowledge.at(-1).questionUnits);
  Object.assign(node.questionUnits[0],{question:'色偏',interpretation:index===4?'反例':'支持'});
 }
 for(const node of knowledge)node.tags.push('跨页主题');
 const orders=[{id:'K1',status:'accepted',sourceRefs:papers,report:{materials}},{id:'W1',goal:'Diffusion 配对比较'}];
 const experiments=[{id:'E1',orderId:'W1',evidence:[materials[0]],summary:'分页测试结果'}];
 publishKnowledge({runId:'catalog-run',goal:'Diffusion 文献',database:{knowledge,orders,experiments}},'catalog-run');
 for(let i=1;i<=5;i++)publishKnowledge({runId:'replica-'+i,goal:'Diffusion 文献',database:{
  knowledge,orders:[{...orders[0],report:{materials:materials.map(entry=>({...entry,reusedFrom:{...entry,run:'catalog-run'}}))}},orders[1]],experiments}},'replica-'+i);
 const firstArchivePage=await call('lookup',{query:'Diffusion'});
 assert.equal(firstArchivePage.experiments.length,5);
 assert.equal(firstArchivePage.nextExperimentOffset,5);
 const lastArchivePage=await call('lookup',{query:'Diffusion',experimentOffset:firstArchivePage.nextExperimentOffset});
 assert.equal(lastArchivePage.experiments.length,1);
 assert.equal(lastArchivePage.nextExperimentOffset,null);
 assert.deepEqual(lastArchivePage.papers,[]);
 assert.equal(new Set([...firstArchivePage.experiments,...lastArchivePage.experiments].map(e=>e.run)).size,6);
 assert.deepEqual((await call('lookup',{query:'replica-5'})).experiments.map(e=>e.run),['replica-5']);
 const top=await call('lookup',{query:'色偏'});
 assert.equal(top.papers.length,5);
 assert.equal(top.units.length,3);
 assert.equal(top.unitCount,5);
 assert.equal(top.nextUnitOffset,3);
 const tail=await call('lookup',{query:'色偏',unitOffset:top.nextUnitOffset});
 assert.equal(tail.nextUnitOffset,null);
 assert.deepEqual(tail.papers,[]);
 assert.deepEqual(tail.experiments,[]);
 const units=[...top.units,...tail.units];
 assert.equal(new Set(units.map(u=>u.edition)).size,5);
 assert.equal(units.filter(u=>u.interpretation==='反例').length,1);
 assert(tail.units.some(u=>u.interpretation==='反例'));
 const expected=new Set(papers.map(p=>p.id));
 for(const query of ['Diffusion','']){
  const first=await call('lookup',{query});
  assert.equal(first.papers.length,20);
  assert.equal(first.nextOffset,20);
  if(query)assert(first.units.some(u=>u.title===papers.at(-1).title));
  assert(first.experiments.some(e=>e.experiment==='E1'));
  const second=await call('lookup',{query,offset:first.nextOffset});
  assert.equal(second.papers.length,5);
  assert.equal(second.nextOffset,null);
  assert.deepEqual(second.units,[]);
  assert.deepEqual(second.experiments,[]);
  const seen=[...first.papers,...second.papers];
  assert.deepEqual(new Set(seen.map(p=>p.id)),expected);
  assert.equal(new Set(seen.map(p=>p.ref)).size,25);
 }
 publishKnowledge({runId:'late-match',goal:'另一个问题',database:{
  knowledge,orders:[{...orders[0],report:{materials:materials.map(entry=>({...entry,reusedFrom:{...entry,run:'catalog-run'}}))}},{...orders[1],goal:'比较基线'}],
  experiments:[{...experiments[0],evidence:[materials[20]]}]}},'late-match');
 const topic=await call('lookup',{query:'跨页主题'});
 const remaining=await call('lookup',{query:'跨页主题',experimentOffset:topic.nextExperimentOffset});
 assert.equal(remaining.nextExperimentOffset,null);
 const linked=[...topic.experiments,...remaining.experiments];
 assert.equal(linked.length,7);
 assert(linked.some(e=>e.run==='late-match'&&e.match==='linked-paper'));
 const mixed=await call('lookup',{query:'Diffusion',experimentOffset:5});
 assert(mixed.experiments.some(e=>e.run==='late-match'&&e.match==='linked-paper'),'直接命中的实验不能挤掉论文关联实验');
}
async function checkCrossProjectRegistration(edition, sourceProject) {
 const store=openProjectStore(home);
 const run=structuredClone(sourceProject.cp.readingRuns[0]);
 run.goal='只属于来源项目的目标';
 run.database.knowledge[0].humanAnnotations.push({kind:'researcher',body:'只属于来源项目的附注'});
 try {
  store.save({...sourceProject,id:'origin-project',cp:{...sourceProject.cp,readingRuns:[run]}});
  project={id:'recipient',goal:'复用论文核实接收方的问题',papers:[],cp:empty()};
  const requests=[];
  tools=projectTools({project,home,signal:new AbortController().signal,save(){},note(){},question:project.goal,
   findReading:store.findReading,invoke:async ({task,input})=>{
    requests.push(task);
    assert.equal(task,roles.director.read);
    assert(input.materials[0].registeredNote);
    return {model:'test',usage:{},data:{notes:[],select:[paper.id],synthesis:input.materials[0].registeredNote.claim}};
   }});
  await call('import_paper',{key:edition.ref});
  const [registered]=project.cp.readingRuns;
  assert(!JSON.stringify(registered).includes('只属于来源项目'), '跨项目登记夹带来源项目的目标或附注');
  assert.equal(registered.goal,project.goal);
  assert.deepEqual(registered.database.knowledge[0].reusedFrom,inspectEdition(edition.ref).origin);
  assert.equal(registered.database.knowledge[0].humanAnnotations[0].body,run.database.knowledge[0].humanAnnotations[0].body);
  assert.deepEqual(requests,[roles.director.read]);
  await call('import_paper',{key:edition.ref});
  assert.equal(project.cp.readingRuns.length,1);
  assert.equal(requests.length,1);
  for(const original of [paper.original,'b'.repeat(64)]){
   const material={...paper,original};
   const reading=await readWithLibrary([material],collectLibrary([run]),async({materials})=>{
    assert.equal(!!materials[0].registeredNote,original===paper.original);
    return {notes:[],select:[paper.id],synthesis:'核对显式复用的 PDF 身份'};
   });
   assert.equal(reading.reused.length,Number(original===paper.original));
  }
  const library=process.env.YANXU_LIBRARY_DIR;
  try{
   process.env.YANXU_LIBRARY_DIR=join(home,'old-installation');
   project={id:'legacy-recipient',goal:'从未同步的老项目沿用论文',papers:[paper],cp:empty()};
   tools=projectTools({project,home,signal:new AbortController().signal,save(){},note(){},question:project.goal,
    findReading:store.findReading,invoke:async({task,input})=>{
     assert.equal(task,roles.director.read);
     assert(input.materials[0].registeredNote);
     return {model:'test',usage:{},data:{notes:[],select:[paper.id],synthesis:'复用原件'}};
    }});
   await call('import_paper',{key:paper.id});
   const [old]=project.cp.readingRuns;
   assert(!JSON.stringify(old).includes('只属于来源项目'));
   assert.equal(old.database.knowledge[0].reusedFrom.run,run.runId);
   assert.equal(old.database.orders[0].sourceRefs[0].original,paper.original);
   const unknown=structuredClone(run);
   unknown.runId='registered-without-fingerprint';
   const source=unknown.database.orders.find(o=>o.id==='K1').sourceRefs[0];
   delete source.original;
   const changed={...paper,original:'b'.repeat(64)};
   store.save({id:'old-and-current',goal:unknown.goal,papers:[changed],cp:{...empty(),readingRuns:[unknown]}});
   publishKnowledge(unknown,'old-and-current');
   const restored=searchLibrary(paper.title).find(e=>inspectEdition(e.ref).origin.run===unknown.runId);
   const note=workbenchLibrary({ref:restored.ref,store,home});
   assert.equal(note.original,null);
   assert.match(note.originalNotice,/原件指纹/);
   assert.equal(store.findReading(source).original,undefined);
   assert.equal(store.findReading(changed),undefined);
   assert.equal(store.findReading(source,registered.database.knowledge[0].reusedFrom)?.original,paper.original);
   assert.deepEqual(matchingEditions([changed]),[]);
   assert.throws(()=>matchingEditions([changed],{[paper.id]:restored.ref}),/锁定版本不符/);
  }finally{process.env.YANXU_LIBRARY_DIR=library;}
 } finally {store.close(); project=sourceProject;tools=connect();}
}
async function checkPortableCorrections(source,recipient,refs,expected){
 const originLibrary=process.env.YANXU_LIBRARY_DIR;
 const previousProject=project,previousTools=tools;
 const isolated=await mkdtemp(join(home,'correction-restore-'));
 const store=openProjectStore(isolated);
 const origin=()=>'http://127.0.0.1:'+host.address().port;
 const host=createWorkbenchHttp({home:isolated,web:isolated,store,runs:{},getOrigin:origin});
 const restore=body=>fetch(origin()+'/api/restore',{method:'POST',headers:{'Content-Type':'application/zip'},body});
 try{
  await new Promise(resolve=>host.listen(0,'127.0.0.1',resolve));
  for(const input of [source,recipient]){
   process.env.YANXU_LIBRARY_DIR=originLibrary;
   store.persistProject(structuredClone(input));
   const exported=await fetch(origin()+'/api/export?id='+input.id);
   assert.equal(exported.status,200);
   const zip=new Uint8Array(await exported.arrayBuffer());
   assert.equal((await restore(zip)).status,200,'原库应能幂等恢复');
   const portable=await unpack(isolated,zip,()=>{});
   assert.equal(portable.readingHistory.length,1);
   assert.equal(portable.readingHistory[0].steps.length,3);
   process.env.YANXU_LIBRARY_DIR=join(isolated,'empty-'+input.id);
   const before=store.list(true).length;
   portable.readingHistory[0].steps.at(-1).ref='f'.repeat(64);
   const bad=await restore(await backup(isolated,portable));
   assert(!bad.ok);
   assert.equal(store.list(true).length,before);
   assert.deepEqual(searchLibrary(''),[],'拒绝损坏的尾版本时不能留下半条勘误链');
   const restored=await restore(zip);
   assert.equal(restored.status,200);
   project=store.get((await restored.json()).id);
   tools=connect(undefined,false,invoke,isolated);
   const latest=refs.at(-1);
   assert.deepEqual((await call('lookup',{query:''})).papers.map(p=>p.ref),[latest]);
   assert.equal((await call('read_paper',{key:expected.id})).edition,latest);
   assert.equal((await call('read_paper',{key:refs[0]})).supersededBy,refs[1]);
   const page=await (await fetch(origin()+'/api/library?ref='+latest)).json();
   for(const field of ['article','questionUnits','correction','claim','limit'])assert.deepEqual(page[field],structuredClone(expected[field]));
   for(let i=0;i<refs.length-1;i++)assert.equal(inspectEdition(refs[i]).supersededBy,refs[i+1]);
   assert.equal(inspectEdition(refs[1],null,{directory:true}).correction.pendingQuestions.length,1);
  }
 }finally{
  process.env.YANXU_LIBRARY_DIR=originLibrary;
  tools=previousTools;project=previousProject;
  await new Promise(resolve=>host.close(resolve));store.close();
 }
}
async function checkPartialCorrection(sourceProject) {
 const id='partial-paper';
 const source={...paper,id,title:'多项对照的合成读本',original:undefined,coverage:'三页合成转录',
  abstract:paper.abstract+'\n# PDF 第 3 页\n未涉及的问题与参考资料'};
 const common={authorClaim:'作者提供了对照',conditions:'本次转录',interpretation:'初始解释',limit:'限于该条件'};
 const carried={...common,question:'方法是什么？',refs:['passage_001']};
 const affected={...common,question:'哪些条件支持结果？',refs:['passage_002']};
 const flow=createWorkflow({experiment:null,invoke:async({task})=>{
  if(task===roles.director.closeRead)return {model:'test',usage:{},data:{id,claim:'作者提供了对照',limit:'三页转录',
   article:{title:'原稿',body:'两段依据 [[passage_001]] [[passage_002]]'},units:[carried,affected]}};
  assert.equal(task,roles.knowledge.catalogHandoff);
  return {model:'test',usage:{},data:{entries:[{id,kind:'方法',tags:['测试']}]}};
 }});
 await flow.step({papers:[source],goal:'逐项确认'});await flow.step();
 publishKnowledge(flow.snapshot(),'source');
 const [{ref}]=searchLibrary(source.title);
 const amend=reason=>({claim:'更新核对结果',limit:'限于本次两页转录',reason,scopes:['passage_002']});
 const interim=reviseReading(ref,amend('重新核对条件'));
 assert(missingUnits().includes(interim),'只剩一条问题时必须还能找到其余待补项');
 const latest=reviseReading(interim,amend('补充后再次核对'));
 assert.deepEqual(inspectEdition(latest,null,{directory:true}).correction.pendingQuestions,[affected.question]);
 const tasks=[];
 try{
  project={id:'correction-recipient',goal:'回读最新核对条件',papers:[],cp:empty()};
  tools=connect(undefined,false,async({task,input})=>{
   tasks.push(task);
   if(task===roles.director.read)return {data:{notes:[],select:[id],synthesis:'沿用已登记判断'},model:'test',usage:{}};
   if(task===roles.knowledge.fillUnits){
    assert.deepEqual(input.evidence.map(e=>e.key),['passage_002']);
    assert.deepEqual(input.reviewQuestions.map(q=>q.question),[affected.question]);
    return {data:{units:[{...affected,interpretation:'根据第二段核准的新条件'}]},model:'test',usage:{}};
   }
   assert.equal(task,roles.knowledge.fillArticle);
   assert.deepEqual(input.evidence.map(e=>e.key),['passage_001','passage_002']);
   return {data:{article:{title:'重新核对',body:'方法 [[passage_001]]，更新后的条件 [[passage_002]]。'}},model:'test',usage:{}};
  });
  await call('import_paper',{key:latest});
  assert.deepEqual(tasks,[roles.director.read,roles.knowledge.fillUnits,roles.knowledge.fillArticle]);
  const repaired=inspectEdition(latest,null,{directory:true});
  assert.deepEqual(repaired.correction.pendingQuestions,[]);
  assert(!missingUnits().includes(latest));
  assert.deepEqual(repaired.questionUnits.map(u=>u.question),[carried.question,affected.question]);
  assert.equal(repaired.questionUnits[1].interpretation,'根据第二段核准的新条件');
  assert(searchQuestions(affected.question).some(hit=>hit.edition===latest&&hit.interpretation==='根据第二段核准的新条件'));
  assert.equal(inspectEdition(ref,null,{directory:true}).questionUnits[1].interpretation,affected.interpretation);
  assert.deepEqual(repaired.article.refs,['passage_001','passage_002']);
  assert.match(repaired.article.coverage,/2\/3/);
  // Repeat through the standalone CLI on a new edition, using a loopback model.
  const again=reviseReading(latest,amend('独立知识主管复核'));
  const received=[];
  const mock=createServer(async(req,res)=>{
   let json='';for await(const chunk of req)json+=chunk;
   const {input}=JSON.parse(JSON.parse(json).messages.at(-1).content);
   received.push(input.evidence.map(e=>e.key));
   const reply=input.reviewQuestions?{units:[{...affected,interpretation:'独立主管核准'}]}:
    {article:{title:'复核稿',body:'重新核对条件 [[passage_002]]。'}};
   res.setHeader('Content-Type','application/json');
   res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}],usage:{}}));
  });
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
  try{
   const command=fileURLToPath(new URL('../bin/knowledge.mjs',import.meta.url));
   const env={YANXU_LIBRARY_DIR:process.env.YANXU_LIBRARY_DIR,RESEARCH_CONFIG_DIR:home,
    RESEARCH_PROVIDER:'custom',RESEARCH_MODEL:'test',RESEARCH_API_KEY:'fixture-no-value',
    RESEARCH_BASE_URL:'http://127.0.0.1:'+mock.address().port+'/v1'};
   for(let i=0;i<2;i++){
    const {stdout}=await promisify(execFile)(process.execPath,[command,'write-notes'],{env});
    assert.equal(JSON.parse(stdout).remaining,0);
   }
   assert.deepEqual(received,[['passage_002'],['passage_001','passage_002']]);
   const cliEdition=inspectEdition(again,null,{directory:true});
   assert.equal(cliEdition.questionUnits[1].interpretation,'独立主管核准');
   assert.match(cliEdition.article.coverage,/2\/3/);
   await checkPortableCorrections({id:'original-source',goal:'逐项确认',papers:[source],cp:flow.snapshot()},project,[ref,interim,latest,again],cliEdition);
   // The summary may agree while two independent registrations disagree on conditions.
   const rival=flow.snapshot(),rivalNode=rival.database.knowledge[0];
   rival.runId='independent-conditions';
   rivalNode.claim=rivalNode.scopes.reading_note.body.claim=cliEdition.claim;
   rivalNode.limit=rivalNode.scopes.reading_note.body.limit=cliEdition.limit;
   rivalNode.questionUnits=structuredClone(cliEdition.questionUnits);
   rivalNode.questionUnits[1].conditions='另一组受试对象';
   rivalNode.humanAnnotations=[cliEdition.article];
   publishKnowledge(rival,'rival');
   assert.throws(()=>matchingEditions([source],{},{requireChoice:true}),/独立登记/);
   assert.deepEqual(matchingEditions([source]),[]);
   assert.equal(matchingEditions([source],{[id]:again})[0].node.questionUnits[1].conditions,affected.conditions);
  }finally{await new Promise(resolve=>mock.close(resolve));}
 }finally{project=sourceProject;tools=connect();}
}
async function checkReadingCitations(){
 const {requestReceipt,readingContract}=await import('../app/opencode/reading-receipt.mjs');
 const passages=Array.from({length:50},(_,i)=>'passage_'+String(i+1).padStart(3,'0'));
 for(const keys of [passages,['abstract_paraphrase']]){
  const input={id:'paper-sample',title:'合成读本',claim:'材料报告的结果',limit:'限本次覆盖',coverage:'合成供读范围',
   evidence:keys.map(key=>({key,text:'仅限首次供读的内容'})),sourceComparisons:[{key:'passage_999'}]};
  const contract=readingContract(roles.director.closeRead,input);
  assert.deepEqual(contract.expect.evidenceKeys,keys);
  assert.equal(contract.expect.bodyExample,keys.slice(0,2).map(key=>'[['+key+']]').join(''));
  const reply={...sampleKnowledge(input),id:input.id,claim:input.claim,limit:input.limit};
  const valid=keys.map(key=>'[['+key+']]').join('');
  const markers=['[[paper-sample]]','[[...]]'];
  const invalid=keys.length===1?markers[0]:valid+markers.join('');
  const withBody=body=>({...reply,article:{...reply.article,body}});
  const send=body=>({answer:JSON.stringify(withBody(body)),tokens:{}});
  let attempts=0;
  const result=await requestReceipt(async instruction=>{
   if(++attempts===1)return send(invalid);
   const repair=JSON.parse(instruction);
   assert.deepEqual(repair.invalidMarkers,keys.length===1?[markers[0]]:markers);
   assert.deepEqual(repair.expected,contract.expect);
   assert(!instruction.includes('仅限首次供读的内容')&&!instruction.includes('passage_999'));
   return send(valid);
  },'首轮',contract);
  assert.equal(attempts,2);
  assert.equal(result.data.article.body,valid);
  assert.throws(()=>contract.check(withBody('无引用')),/正文缺少双括号引用/);
  for(const extra of ['[[passage_999]]','[[]]','[[passage_001,passage_002]]'])
   assert.throws(()=>contract.check(withBody(valid+extra)),/无效引用标记/);
  assert.throws(()=>contract.check({...withBody(valid),units:[{...reply.units[0],refs:[input.id]}]}),/有效原文引用/);
  attempts=0;
  await assert.rejects(requestReceipt(async()=>send(++attempts===1?markers[0]:valid+markers.join('')),'首轮',contract),
   error=>/论文精读回单未通过.*2 个无效引用标记/.test(error.message)&&!error.message.includes('[['));
  assert.equal(attempts,2);
 }
}
async function checkNumericReading(){
 const source='基线 100 ms、候选 150 ms、越低越好';
 const manuscript={...paper,id:'numeric-paper',title:'配对计时对照',abstract:'# PDF 第 1 页\n'+source,original:undefined};
 project={id:'numeric-review',goal:'核对配对计时的数值解读',papers:[manuscript],cp:empty()};
 let wrong=true;
 const local=async ({task,input})=>{
  if(task===roles.knowledge.catalogHandoff)return {data:{entries:[{id:manuscript.id,kind:'测试',tags:['计时']}]},model:'test',usage:{}};
  assert.equal(task,roles.director.closeRead);
  const claim=wrong?'候选延迟下降 50%':'候选延迟上升 50%';
  const note=sampleKnowledge({...input,claim,limit:'本组'});
  return {data:{...note,id:input.id,claim,limit:'本组'},model:'test',usage:{}};
 };
 tools=connect(undefined,false,local);
 await assert.rejects(call('read_paper',{key:manuscript.id}),/原段冲突.*变化为 50%/);
 assert.equal(project.cp.pendingReadings?.length||0,0);
 assert.equal((await call('lookup',{query:manuscript.title})).papers.length,0);
 wrong=false;
 const fresh=await call('read_paper',{key:manuscript.id});
 const expected={key:'passage_001',quote:source,baseline:100,candidate:150,unit:'ms',delta:50,relativeChangePercent:50};
 assert.deepEqual(fresh.note.numericReview,{interpretation:'unverified',comparisons:[expected]});
 await call('import_paper',{key:manuscript.id});
 const stored=project.cp.readingRuns[0].database.knowledge[0];
 assert.deepEqual(stored.humanAnnotations[0].numericReview.comparisons,[expected]);
 // Use the director's registered tool on the same accepted paper and a versioned proposal.
 const propose=async ({task,input})=>{
  assert.equal(task,roles.director.propose);
  return {data:{question:'候选的配对变化',rationale:'按本版协议核对',expectations:input.requirements.map(r=>({key:r.key,expect:'按 '+input.protocol.better+' 核对'})),support:'同向',oppose:'反向',uncertain:'持平'},model:'test',usage:{}};
 };
 const planning=createWorkflow({checkpoint:project.cp.readingRuns[0],invoke:propose});
 await planning.step();
 await planning.step({experiment:{type:'paired-values',metric:'测试指标',unit:'分',better:'lower',batches:[{id:'一批',rows:[{id:'A',baseline:1,candidate:2}]}]}});
 project.cp=planning.snapshot();tools=connect(undefined,false,propose);
 const revised=await call('revise_metric_direction',{planRef:'P1@2',better:'higher'});
 assert.equal(revised.phase,'awaiting_approval');assert.equal(revised.plan.ref,'P1@3');assert.equal(revised.plan.protocol.better,'higher');
 assert.equal(revised.experiments.length,0);
 await assert.rejects(call('revise_metric_direction',{planRef:'P1@2',better:'lower'}),/版本/);
 project={id:'another-numeric-project',goal:'跨项目核对计时',papers:[],cp:empty()};tools=connect();
 const hit=await call('lookup',{query:manuscript.title});
 assert.deepEqual(hit.units[0].numericReview.comparisons,[expected]);
 const edition=await call('read_paper',{key:hit.papers[0].ref});
 assert.deepEqual(edition.note.numericReview.comparisons,[expected]);
 const [sourceRow]=await call('read_evidence',{refs:edition.units[0].refs});
 assert(sourceRow.data.body.includes(source));
 await checkRestoredNumericEvidence(hit.papers[0].readRef,sourceRow);
 const {sourceComparisons,checkNumericClaims}=await import('../app/workflow/numeric-evidence.mjs');
 const scan=text=>sourceComparisons([{key:'passage_001',text}]);
 assert.equal(scan('Baseline 100 ms, candidate 150 ms.')[0].relativeChangePercent,50);
 assert.equal(scan('Baseline 0 ms, candidate 50 ms.')[0].relativeChangePercent,null);
 assert.equal(scan('Baseline 100 ms, candidate 150 s.').length,0);
 assert.equal(scan('Baseline 100 ms, candidate 150.').length,0);
 assert.equal(scan('Original 100 ms, nuevo 150 ms.').length,0);
 assert.equal(scan('baseline latency 100 ms, candidate score 150 ms').length,0);
 assert.throws(()=>checkNumericClaims(['Candidate latency decreased by 50%.'],[expected]),/原段冲突/);
 assert.throws(()=>checkNumericClaims(['候选延迟增加 500%'],[expected]),/原段冲突/);
 assert.doesNotThrow(()=>checkNumericClaims(['候选得分下降 50%'],[expected]));
 const {requestReceipt,readingContract}=await import('../app/opencode/reading-receipt.mjs');
 const input={id:manuscript.id,title:manuscript.title,coverage:'所供原段',evidence:[{key:expected.key,text:source}],sourceComparisons:[expected]};
 let attempts=0;
 const reply=await requestReceipt(async instruction=>{
  const claim=attempts++?'候选延迟上升 50%':'候选延迟下降 50%';
  if(attempts===2){assert.match(instruction,/定点修正/);assert(!instruction.includes('sourceComparisons'));}
  return {answer:JSON.stringify({...sampleKnowledge({...input,claim,limit:'本组'}),id:input.id,claim,limit:'本组'}),tokens:{}};
 },'第一次精读',readingContract(roles.director.closeRead,input));
 assert.equal(reply.data.claim,'候选延迟上升 50%');assert.equal(attempts,2);
}
async function checkRestoredNumericEvidence(noteRef,sourceRow){
 const [note]=await call('read_evidence',{refs:[noteRef]});
 const wrong='候选延迟下降50%';
 note.data.body.claim=wrong;
 delete note.data.body.numericReview;
 const {run,id,revision}=note.origin;
 const opposite='基线 100 ms、候选 50 ms、越低越好';
 const otherRow=async (otherRun,otherRevision)=>{
  const manuscript={id,title:note.data.title,url:'project/legacy-paired-timing',abstract:opposite,coverage:'历史数值测试'};
  const node={id,title:manuscript.title,source:manuscript.url,revision:otherRevision,scopes:{passage_001:{body:opposite,sourceKind:'PDF 原文文本'}}};
  publishKnowledge({runId:otherRun,database:{experiments:[],knowledge:[node],orders:[{id:'K1',status:'accepted',
   sourceRefs:[manuscript],report:{materials:[{id,revision:otherRevision}]}}]}},'legacy-numeric-test');
  const row=searchLibrary(manuscript.title).find(({ref})=>{
   const origin=inspectEdition(ref).origin;
   return origin.run===otherRun&&origin.revision===otherRevision;
  });
  const [value]=await call('read_evidence',{refs:['X:library/'+row.ref+'/passage_001']});
  return value;
 };
 const otherVersion=await otherRow(run,revision+1),otherRun=await otherRow(run+'-independent',revision);
 const library=process.env.YANXU_LIBRARY_DIR;
 try{
  for(const withSource of [true,false]){
   const records=[note,otherVersion,otherRun,...(withSource?[sourceRow]:[])];
   const cp={...empty(),archivedEvidence:Object.fromEntries(records.map(v=>[v.ref,v]))};
   const zip=join(home,'legacy-evidence-'+withSource+'.zip');
   await writeFile(zip,await backup(home,{goal:'历史数值回查',papers:[],cp}));
   const isolated=await mkdtemp(join(home,'restored-numeric-'));
   process.env.YANXU_LIBRARY_DIR=join(isolated,'library');
   const store=openProjectStore(isolated);
   const origin=()=>'http://127.0.0.1:'+host.address().port;
   const host=createWorkbenchHttp({home:isolated,web:isolated,store,runs:{},getOrigin:origin});
   try{
    await new Promise(resolve=>host.listen(0,'127.0.0.1',resolve));
    const restored=await fetch(origin()+'/api/restore',{method:'POST',headers:{'Content-Type':'application/zip'},body:await readFile(zip)});
    assert.equal(restored.status,200);
    project=store.get((await restored.json()).id);
   }finally{await new Promise(resolve=>host.close(resolve));store.close();}
   tools=connect(undefined,false,invoke,isolated);
   assert.equal((await call('lookup',{query:note.data.title})).papers.length,0);
   const saved=structuredClone(project.cp);
   assert.deepEqual(saved.archivedEvidence,cp.archivedEvidence);
   const [view]=await call('read_evidence',{refs:[note.ref]});
   assert.deepEqual(view,readResearchDetail(project.cp,note.ref));
   const body=view.data.body;
   assert.equal(body.numericReview.interpretation,'unverified');
   if(withSource){
    assert(!body.claim.includes(wrong));
    assert.deepEqual(body.numericReview.comparisons.map(c=>[c.baseline,c.candidate,c.relativeChangePercent]),[[100,150,50]]);
   }else{
    assert.deepEqual(body.numericReview.comparisons,[]);
    assert.match(body.claim,/待核|待复核|未核/);
   }
   assert.deepEqual(project.cp,saved);
   if(!withSource){
    // A host with the precise edition available can still check this cached note.
    process.env.YANXU_LIBRARY_DIR=library;
    const [matched]=await call('read_evidence',{refs:[note.ref]});
    assert(!matched.data.body.claim.includes(wrong));
    assert.deepEqual(matched.data.body.numericReview.comparisons.map(c=>c.relativeChangePercent),[50]);
    assert.deepEqual(project.cp,saved);
   }
  }
 }finally{process.env.YANXU_LIBRARY_DIR=library;}
}
async function checkScanHandoff(){
 const bytes=Buffer.from(calibrationPdf(['','']));
 await assert.rejects(extractPdf(new Uint8Array(bytes)),error=>
  error.code==='pdf_no_text'&&error.pageCount===2&&error.checkedPages===2);
 const original=await storeOriginal(home,bytes);
 project={id:'scan-reading',goal:'观察第一页',papers:[{...paper,abstract:'',original,sourceKind:'PDF 原页',pageCount:2}],cp:empty()};
 tools=projectTools({project,home,signal:new AbortController().signal,save(){},note(){},question:project.goal,
  imageInput:true,readImage:async()=>({model:'fixture',observation:'本次只核对了第一页。'}),
  invoke:async({input})=>{
   if(input.materials)return {data:{notes:[{id:paper.id,claim:'已核对第一页',limit:'仅第一页'}],select:[paper.id],synthesis:'保留页级观察'}};
   return {data:{entries:input.notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'页级观察',tags:['测试']}))}};
  }});
 await assert.rejects(call('import_paper',{key:paper.id}),/read_paper_figure/);
 const figure=await call('read_paper_figure',{key:paper.id,page:1,question:'第一页可见什么？'});
 await call('import_paper',{key:paper.id});
 const [run]=project.cp.readingRuns;
 assert.equal(run.database.orders.find(order=>order.id==='K1').status,'accepted');
 assert(JSON.stringify(run).includes(figure.evidence.ref),'知识登记应保留原页视觉证据引用');
 assert(JSON.stringify(run).includes('局部视觉观察'),'单页观察应保留阅读边界');
}

async function checkFixedPdfReferences(){
 const manuscript={...paper,id:'opposite-figures',abstract:'# PDF 第 1 页\n图一。\n# PDF 第 2 页\n图二。'};
 const goal='打开第一幅图的来源。';
 let store=openProjectStore(home);
 try{
  project={id:'opposite-figures',goal,papers:[manuscript],cp:empty()};
  const open=()=>connect(()=>store.save(project),false,async()=>{throw Error('定向读页不应发起模型请求');});
  tools=open();
  const read=async()=> (await call('read_paper',{key:manuscript.id,pages:[1]})).evidence[0].ref;
  const first=await read();
  project.papers=[{...manuscript,original:'b'.repeat(64)}];
  const second=await read();
  assert.notEqual(first,second);
  assert.equal(await read(),second);
  store.close();store=openProjectStore(home);project=store.get('opposite-figures');tools=open();
  const [a,b]=await call('read_evidence',{refs:[first,second]});
  assert.deepEqual([a.data.original,b.data.original],[manuscript.original,project.papers[0].original]);
  assert.equal(a.origin.sha256,b.origin.sha256);
  const base='X:read/'+a.origin.sha256+'/'+manuscript.id+'/';
  const legacy=base+'passage_001';
  project.cp.archivedEvidence[legacy]={...a,ref:legacy};
  assert.equal((await call('read_evidence',{refs:[legacy]}))[0].data.original,manuscript.original);
  project.cp.archivedEvidence[base+'passage_002']={...b,ref:base+'passage_002',origin:{...b.origin,scope:'passage_002'}};
  const [conflict]=await call('read_evidence',{refs:[legacy]});
  assert.equal(conflict.data.original,undefined);assert.match(conflict.data.originalNotice,/多个 PDF/);
  assert.equal(conflict.data.body,a.data.body);
 }finally{store.close();}
}
async function checkTargetedReading(){
 const eight={id:'eight',title:'计时记录',url:'project/eight.md',coverage:'八节现场记录',sourceKind:'使用者提供的阅读文本',
  abstract:Array.from({length:8},(_,i)=>'# 记录 '+(i+1)+'\n'+'记录说明。'.repeat(130)+(i===7?'最终计时 173 ms':'')).join('\n')};
 project={id:'timing',goal:'计时采用哪项记录？',papers:[eight],cp:empty()};
 const reader=async({task,input})=>{
  assert.equal(task,roles.director.read);
  assert(!input.materials[0].preview.includes('173 ms'));
  return {data:{notes:[{id:eight.id,claim:'需核对最后一项',limit:'初读开头'}],select:[eight.id],
   scopeRequests:[{id:eight.id,scopes:['passage_008']}],synthesis:'回查计时原行。'},model:'test',usage:{}};
 };
 tools=connect(undefined,false,reader);
 const draft=await call('read_paper',{key:eight.id});
 const last=draft.evidence.find(e=>e.ref.endsWith('/passage_008'));
 assert(last);
 assert.match((await call('read_evidence',{refs:[last.ref]}))[0].data.body,/最终计时 173 ms/);
 assert.equal(project.cp.readingRuns?.length||0,0);
 const pdf={...paper,id:'long',title:'80 页测试 PDF',original:undefined,
  abstract:Array.from({length:80},(_,index)=>'# PDF 第 '+(index+1)+' 页\n'+(index===6?
   '方法 | 基线(ms) | 实验(ms)\n固定条件 | 208 | 173\n'+'第七页正文 '.repeat(1600):'无关材料 '.repeat(index>=3&&index<6?600:300))).join('\n')};
 project={id:'table',goal:'请核实第七页表中的计时',papers:[pdf],cp:empty()};
 const signal=new AbortController().signal;
 const activity=createRunActivity({signal,question:project.goal});
 tools=projectTools({project,home,signal,save(){},note:activity.record,question:project.goal,
  invoke:async()=>{throw Error('定向核对无需全文摘记');}});
 const page=await call('read_paper',{key:pdf.id});
 assert.equal(page.question,project.goal);assert.deepEqual(page.pages,[7]);
 assert(activity.events.some(e=>e.stage==='read_paper'&&e.text.includes(pdf.title)&&e.text.includes('第 7 页')));
 assert.equal(activity.events.at(-1).stage,'synthesize');
 assert(!JSON.stringify(activity.events).includes('固定条件 | 208 | 173'));
 assert(page.evidence.every(e=>e.heading==='PDF 第 7 页'));
 assert(page.total>6);assert.equal(page.nextOffset,6);
 const tail=await call('read_paper',{key:pdf.id,pages:[7],offset:page.nextOffset});
 assert.equal(page.evidence.length+tail.evidence.length,page.total);assert.equal(tail.nextOffset,null);
 assert(page.evidence.some(e=>e.body.includes('固定条件 | 208 | 173')));
 assert(!JSON.stringify(page).includes('无关材料'));
 assert(!project.cp.pendingReadings?.length);
 const ref=page.evidence[0].ref;
 assert(tools.supplied.has(ref));
 assert.equal((await call('read_evidence',{refs:[ref]}))[0].data.body,page.evidence[0].body);
 const named=await call('read_paper',{key:pdf.id,scopes:[ref.split('/').at(-1)]});
 assert.deepEqual(named.evidence,[page.evidence[0]]);
 const range=await call('read_paper',{key:pdf.id,pages:[4,5,6]});
 assert.equal(range.nextOffset,6);
 assert.deepEqual(range.nextArguments,{key:pdf.id,pages:[4,5,6],offset:6});
 await assert.rejects(call('read_paper',{key:pdf.id,offset:6}),/pages.*scopes.*nextArguments/);
 const next=await call('read_paper',range.nextArguments);
 assert(next.evidence.every(e=>/^PDF 第 [456] 页$/.test(e.heading)));
 assert(!next.evidence.some(e=>range.evidence.some(old=>old.ref===e.ref)));
 assert.equal(tools.batchRequested,false);
 const cursor=activity.events.at(-1).id;
 await assert.rejects(call('read_paper',{key:pdf.id,pages:[81]}),/找不到 PDF 第 81 页/);
 assert.equal(activity.events.at(-1).stage,'tool_failed');
 assert(!activity.events.some(e=>e.id>cursor&&e.stage==='paper_result'));
 await assert.rejects(call('read_paper',{key:pdf.id,scopes:['passage_999']}),/没有这个原文分段/);
}
async function checkAutomaticRegistration(){
 const previous=project,previousFetch=globalThis.fetch,previousLibrary=process.env.YANXU_LIBRARY_DIR;
 process.env.YANXU_LIBRARY_DIR=join(home,'auto-library');
 const candidate=id=>({id,title:'Public study '+id,url:'https://openreview.net/forum?id='+id,
  source:'OpenAlex',pdf:'https://openreview.net/pdf?id='+id,abstract:'Index.'});
 const old={key:paper.id,title:paper.title,status:'pending',error:'既有项目材料暂缓登记'};
 const samples=['auto-public','auto-project','auto-paused','auto-mixed','auto-abstract'];
 let downloads=0,readings=0,registrations=0;
 globalThis.fetch=async (url,...rest)=>{
  if(String(url).startsWith('http://127.0.0.1:'))return previousFetch(url,...rest);
  downloads++;
  const id=new URL(url).searchParams.get('id');
  if(id==='auto-abstract')return new Response(null,{status:404});
  return new Response(calibrationPdf(['First datum',id==='auto-mixed'?'':'Second datum']));
 };
 async function reviewer({task,input}){
  if(task===roles.director.closeRead){
   readings++;
   const row={...input,claim:'合成论文中的观测',limit:'只限文中记录'};
   return {data:{id:row.id,claim:row.claim,limit:row.limit,...sampleKnowledge(row)},model:'test',usage:{}};
  }
  assert.equal(task,roles.knowledge.catalogHandoff);
  assert.equal(input.notes[0].id,'auto-public');
  assert.equal(input.notes[0].evidence,undefined);
  if(++registrations===1)throw Error('模拟知识主管暂不可用');
  return {data:{entries:[{id:'auto-public',kind:'实验',tags:['合成观测']}]},model:'test',usage:{}};
 }
 try{
  project={id:'auto-project',goal:'解释记录',papers:[paper],
   cp:{...empty(),paperCandidates:samples.map(candidate),paperQueue:[structuredClone(old)]}};
  const key=samples[0];
  let active=true;
  const foreground=()=>projectTools({project,home,invoke:reviewer,save(){},note(){},question:project.goal,
   activePaperRequest:id=>active&&(id===key||id===paper.id),signal:new AbortController().signal});
  tools=foreground();
  await assert.rejects(call('read_paper',{key,offset:6}),/pages.*scopes/);
  await assert.rejects(call('read_paper',{key,offset:0}),/pages.*scopes/);
  // Repeated foreground requests must not download, invoke a model or issue a citation.
  const before=structuredClone(project.cp);
  for(const id of [key,paper.id])for(const name of ['read_paper','import_paper']){
   const status=await call(name,{key:id});
   assert.equal(status.status,'in_progress');assert.equal(status.id,id);
   assert.match(status.next,/overview.*pages.*scopes.*read_evidence/);
   assert(!status.evidence&&!status.evidenceRef&&!status.registration);
  }
  assert.deepEqual(project.cp,before);assert.equal(tools.supplied.size,0);
  assert.deepEqual([downloads,readings,registrations],[0,0,0]);
  const overview=await call('read_paper',{key,view:'overview'});
  assert(tools.supplied.has(overview.evidenceRef));
  assert.equal((await call('read_evidence',{refs:[overview.evidenceRef]}))[0].data.body,overview.abstract);
  const passage=await call('read_paper',{key:paper.id,scopes:['passage_001']});
  assert.match(passage.evidence[0].body,/方法和作者主张/);
  const page=await call('read_paper',{key,pages:[1]});
  assert.match(page.evidence[0].body,/First datum/);
  assert.equal(tools.batchRequested,false);
  active=false;
  const read=await call('read_paper',{key});
  assert.equal(read.registration.status,'queued');
  active=true;
  assert.deepEqual(await call('read_paper',{key}),read);
  assert.equal((await call('import_paper',{key})).status,'in_progress');
  assert.deepEqual([downloads,readings,registrations],[1,1,0]);
  assert.equal(tools.batchRequested,true);
  assert.equal(project.cp.paperQueue.length,2);
  const request=tools.batchRequest;
  assert.deepEqual(request.draftRuns,[project.cp.pendingReadings[0].cp.runId]);
  const [failed]=await tools.runBatch();
  assert.equal(failed.status,'pending');assert.match(failed.error,/模拟知识主管/);
  assert.equal(project.cp.pendingReadings.length,1);assert.deepEqual(project.cp.paperQueue[0],old);
  project=structuredClone(project);tools=connect(undefined,false,reviewer);
  const retry=await call('read_paper',{key});
  assert.equal(retry.registration.status,'pending');assert.match(retry.registration.error,/模拟知识主管/);
  assert.equal(tools.batchRequested,false);
  project.papers.push({...paper,id:key});
  const [changed]=await tools.runBatch(request);
  assert.match(changed.error,/公开读本已变更/);assert.equal(registrations,1);
  project.papers.pop();
  const [done]=await tools.runBatch(request);
  assert.equal(done.status,'full');
  assert.equal(project.cp.pendingReadings.length,0);
  assert.equal(project.cp.readingRuns.length,1);
  assert.equal(project.cp.readingRuns[0].runId,read.registration.runId);
  assert.deepEqual(project.cp.paperQueue[0],old);
  tools=foreground();
  const accepted=await call('import_paper',{key});
  assert.equal(accepted[0].id,key);assert(accepted[0].scopes.length);
  assert.equal((await call('lookup',{query:candidate(key).title})).papers.length,1);
  assert((await call('read_paper',{key})).edition);
  assert.match((await call('read_evidence',{refs:[read.evidence[0].ref]}))[0].data.body,/First datum/);
  assert.deepEqual([downloads,readings,registrations],[1,1,2]);
  await call('read_paper',{key:'auto-project',archive:'project'});
  await call('read_paper',{key:'auto-project'});
  project.cp.researchDirection={mode:'paused'};
  await call('read_paper',{key:'auto-paused'});
  delete project.cp.researchDirection;
  await call('read_paper',{key:'auto-mixed'});
  await call('read_paper',{key:'auto-abstract'});
  assert.equal(project.cp.pendingReadings.length,4);
  assert.equal(tools.batchRequested,false);
  assert.equal(project.cp.paperQueue.length,2);
  assert.equal(registrations,2);
  await checkDraftIdentity(candidate);
 }finally{process.env.YANXU_LIBRARY_DIR=previousLibrary;globalThis.fetch=previousFetch;project=previous;tools=connect();}
}
async function checkDraftIdentity(candidate){
 const library=process.env.YANXU_LIBRARY_DIR,dir=await mkdtemp(join(home,'draft-store-'));
 let store=openProjectStore(dir),moved;
 const key='independent-paper';
 const create=id=>({id,goal:'核对论文原文',papers:[],cp:{...empty(),paperCandidates:[candidate(key)]}});
 const events=[];
 function open(p,save=()=>store.save(p)){
  project=p;
  tools=connect(save,false,async({task,input})=>{
   events.push([p.id,task]);
   if(task===roles.director.closeRead){
    const row={...input,claim:p.id+' 的判断',limit:'只限文中记录'};
    return {data:{id:row.id,claim:row.claim,limit:row.limit,...sampleKnowledge(row)},model:'test',usage:{}};
   }
   if(task===roles.director.read){
    const source=input.materials[0];
    return {model:'test',usage:{},data:{notes:[],select:[source.id],synthesis:source.registeredNote.claim}};
   }
   assert.equal(task,roles.knowledge.catalogHandoff);
   return {data:{entries:[{id:input.notes[0].id,kind:'实验',tags:['合成观测']}]},model:'test',usage:{}};
  },dir);
  return tools;
 }
 async function verifyRef(p,ref){
  open(p,()=>{});
  const [range]=await call('read_evidence',{refs:[ref]});
  assert.match(range.data.body,/First datum/);
  await call('record_direction',{direction:'核对论文原文',mode:'discuss',
    requirements:[{kind:'literature',text:'核对论文原文',minimumPapers:1}]});
  const review=await call('review_direction_requirement',{revision:1,item:1,refs:[ref],status:'supported',finding:'核对论文原文'});
  assert.equal(review.status,'supported');
 }
 try{
  const a=create('reading-a'),b=create('reading-b'),first=open(a);
  const original=await call('read_paper',{key});
  open(b);
  const second=await call('read_paper',{key}),ref=second.evidence[0].ref,request=tools.batchRequest;
  b.cp.discussionLog=[{id:'Q1',question:'核对原文',cited:[ref]}];store.save(b);
  await verifyRef(store.get(b.id),ref);
  const c=create('reading-c');
  open(c);
  const third=await call('read_paper',{key}),thirdRequest=tools.batchRequest;
  await first.runBatch();
  open(store.get(b.id));
  assert.equal((await call('read_paper',{key})).note.claim,second.note.claim);
  const [done]=await tools.runBatch(request);
  const saved=store.get(b.id);
  assert.equal(done.status,'full');
  assert.equal(done.draftRunId,second.registration.runId);
  assert.deepEqual(saved.cp.readingRuns.map(r=>[r.runId,r.database.knowledge[0].claim]),[[done.draftRunId,second.note.claim]]);
  assert.deepEqual(events.filter(([id])=>id===b.id).map(([,task])=>task),[roles.director.closeRead,roles.knowledge.catalogHandoff]);
  const editions=searchLibrary(candidate(key).title).map(e=>inspectEdition(e.ref));
  assert.equal(editions.length,2);
  const firstEdition=editions.find(e=>e.origin.run===original.registration.runId);
  assert.equal(firstEdition.claim,original.note.claim);
  const edition=editions.find(e=>e.origin.run===done.draftRunId);
  assert.equal(edition.claim,second.note.claim);
  const uses=workbenchLibrary({ref:edition.ref,store,home:dir}).uses;
  assert.deepEqual(uses.map(u=>[u.id,u.turns[0].question]),[[b.id,'核对原文']]);
  await verifyRef(store.get(b.id),ref);

  // Explicitly importing A in C must preserve C's pending reading and citations.
  open(store.get(c.id));
  await call('import_paper',{key:firstEdition.ref});
  assert.equal(project.cp.paperQueue[0].status,'pending');
  assert.equal(project.cp.pendingReadings[0].cp.runId,third.registration.runId);
  assert.equal((await tools.runBatch(thirdRequest))[0].status,'full');
  assert.deepEqual(project.cp.readingRuns.map(r=>r.database.knowledge[0].claim),[original.note.claim,third.note.claim]);
  await verifyRef(store.get(c.id),third.evidence[0].ref);

  // A legacy row marked complete against a different reading must reopen as pending.
  const stale={...structuredClone(saved),id:'stale-reading',serial:0};
  stale.cp.readingRuns=a.cp.readingRuns;
  store.save(stale);store.close();store=openProjectStore(dir);
  open(store.get(stale.id));
  assert.equal(project.cp.paperQueue[0].status,'pending');
  assert.match(verifiedPaperProgress(project,project.cp.paperQueue),/尚待登记 1 篇/);
  assert.equal((await tools.runBatch(request))[0].status,'pending');

  const recovered=await mkdtemp(join(home,'restored-draft-'));
  const bytes=await backup(dir,includeReaderArticles(saved));
  process.env.YANXU_LIBRARY_DIR=join(recovered,'library');
  moved=openProjectStore(recovered);
  const id='restored',copy=await unpack(recovered,bytes,p=>moved.validate({...p,id}));
  moved.persistProject({id,goal:copy.goal,papers:copy.papers,cp:forkResearch(copy.cp,id)},undefined,undefined,copy.readingHistory);
  await verifyRef(moved.get(id),ref);
  assert.equal(inspectEdition(edition.ref).claim,second.note.claim);
  process.env.YANXU_LIBRARY_DIR=library;

  const twins=create('same-title');
  twins.cp.paperCandidates=['same-one','same-two'].map(id=>({...candidate(id),title:'Same title'}));
  const older={title:'先前尚未办理',status:'pending'};
  twins.cp.paperQueue=[older];
  open(twins);
  await call('queue_papers',{titles:['Same title']});
  assert.deepEqual(tools.batchRequest,{requestIds:['title:Same title']});
  const [ambiguous]=await tools.runBatch();
  assert.match(ambiguous.error,/同名/);
  open(twins);
  const selected=await call('read_paper',{key:'same-one'});
  await tools.runBatch();
  assert.equal(twins.cp.paperQueue.length,3);
  const before=structuredClone(paperState(twins)),late=structuredClone(before);
  late.paperQueue[1].error='旧批次稍后返回';
  for(let i=0;i<2;i++){
   const serial=twins.serial;
   open(twins);
   await call('queue_papers',{keys:['same-one']});
   assert.deepEqual(tools.batchRequest,{requestIds:['paper:same-one']});
   const [row]=await tools.runBatch();
   assert.equal(row.draftRunId,selected.registration.runId);assert.equal(row.status,'full');
   applyPaperChanges(twins,before,late);
   assert.deepEqual(twins.cp.paperQueue,[older,row]);
   assert.equal(twins.cp.readingRuns.length,1);
   if(i)assert.equal(twins.serial,serial);
  }

  const retry=create('retry-draft');
  retry.cp.paperCandidates=[candidate('recoverable')];
  open(retry,()=>{
   if(retry.cp.paperQueue?.[0]?.draftRunId)throw Error('模拟批次写入中断');
   store.save(retry);
  });
  await assert.rejects(call('read_paper',{key:'recoverable'}),/模拟批次写入中断/);
  const reloaded=store.get(retry.id),runId=reloaded.cp.pendingReadings[0].cp.runId;
  assert.equal(reloaded.cp.paperQueue,undefined);
  open(reloaded);
  const resumed=await call('read_paper',{key:'recoverable'});
  assert.deepEqual(resumed.registration,{status:'queued',runId});
  assert.deepEqual(tools.batchRequest,{draftRuns:[runId]});
  assert.equal((await tools.runBatch())[0].status,'full');
  assert.deepEqual(events.filter(([id])=>id===retry.id).map(([,task])=>task),[roles.director.closeRead,roles.knowledge.catalogHandoff]);
  const restricted=create('private-reading');
  restricted.cp.paperCandidates=[candidate('project-only')];
  open(restricted);
  await call('read_paper',{key:'project-only',archive:'project'});
  open(store.get(restricted.id));
  assert.equal((await call('read_paper',{key:'project-only'})).registration,undefined);
  assert.equal(tools.batchRequested,false);
 }finally{moved?.close();store.close();process.env.YANXU_LIBRARY_DIR=library;}
}
async function checkOverview(){
 const sourceProject=project,previousFetch=globalThis.fetch;
 const candidate={id:'overview-paper',title:'New paper',url:'https://arxiv.org/abs/1234.0001',
  source:'arXiv',year:2024,pdf:'https://arxiv.org/pdf/1234.0001',abstract:'Indexed abstract. '.repeat(210)};
 const fail=()=>assert.fail('题录概览不应发起网络请求、调用精读或办理登记');
 let remote=0,modelCalls=0;
 globalThis.fetch=(url,...rest)=>{
  if(String(url).startsWith('http://127.0.0.1:'))return previousFetch(url,...rest);
  remote++;return fail();
 };
 try{
  project={id:'overview',goal:'第 2 页有哪些依据？',papers:[paper],cp:{...empty(),paperCandidates:[candidate]}};
  tools=connect(undefined,false,()=>{modelCalls++;return fail();});
  const overview=await call('read_paper',{key:candidate.id,view:'overview'});
  assert.equal(overview.title,candidate.title);assert.equal(overview.url,candidate.url);assert.equal(overview.source,candidate.source);
  assert.equal(overview.truncated,true);assert.equal(overview.abstract,candidate.abstract.slice(0,3200));
  const [read]=await call('read_evidence',{refs:[overview.evidenceRef]});
  assert.equal(read.data.body,overview.abstract);assert.equal(read.data.sourceKind,'论文索引摘要');
  assert.equal(read.data.sourceRef,candidate.url);
  assert.equal((await call('read_paper',{key:candidate.id,view:'overview'})).evidenceRef,overview.evidenceRef);
  candidate.abstract='Revised index abstract.';
  const revised=await call('read_paper',{key:candidate.id,view:'overview'});
  assert.notEqual(revised.evidenceRef,overview.evidenceRef);assert.equal(revised.truncated,false);
  assert.deepEqual((await call('read_evidence',{refs:[overview.evidenceRef]}))[0],read);
  const local=await call('read_paper',{key:paper.id,view:'overview'});
  assert.equal(local.url,paper.url);assert.equal(local.materialCoverage,paper.coverage);assert.equal(local.abstract,undefined);
  assert.equal(local.evidenceRef,undefined);assert.match(local.coverage,/未读正文/);
  await assert.rejects(call('read_paper',{key:candidate.id,view:'overview',pages:[2]}),/按页/);
  assert.equal(remote,0);assert.equal(modelCalls,0);
  assert.equal(project.cp.pendingReadings?.length||0,0);assert.equal(project.cp.database.knowledge.length,0);
 }finally{globalThis.fetch=previousFetch;project=sourceProject;tools=connect();}
}
// The caller loses the real MCP socket while the PDF fetch is in flight. The project
// remains open; completed fragments and the model's actually delivered references diverge.
async function checkDetachedReading(){
 const priorProject=project, priorFetch=globalThis.fetch;
 const source={id:'wire-read',title:'Local wire fixture',url:'https://openreview.net/forum?id=wire',pdf:'https://openreview.net/pdf?id=wire',abstract:'Index.'};
 const bytes=Buffer.from(calibrationPdf(['First datum: 11.','Second datum: 27.']));
 for(const outcome of ['saved','incomplete','index_write_failed','draft','session']){
  const dir=await mkdtemp(join(home,'disconnected-')),store=openProjectStore(dir);
  const reader=new AbortController(),entered=Promise.withResolvers(),release=Promise.withResolvers();
  const lost=Promise.withResolvers();
  const activity=createRunActivity({question:'核对原始读数',signal:new AbortController().signal});
  let downloads=0,modelCalls=0;
  globalThis.fetch=async(input,options)=>{
   if(String(input)!==source.pdf)return priorFetch(input,options);
   downloads++;entered.resolve();await release.promise;
   return new Response(bytes,{headers:{'Content-Type':'application/pdf'}});
  };
  const storage=outcome==='session'?'session':'project';
  const open=()=>projectTools({project,readingStorage:storage,home:dir,question:project.goal,signal:new AbortController().signal,
   invoke:async({task,input})=>{
    assert.equal(outcome,'draft','定向回读不需调用模型');
    modelCalls++;assert.equal(task,roles.director.closeRead);
    const claim='两页记录两个观测',limit='仅限该测试材料';
    return {model:'test',usage:{},data:{id:source.id,claim,limit,...sampleKnowledge({...input,claim,limit})}};
   },
   note(stage,info){
    activity.record(stage,info);
    if(stage==='tool_receipt_disconnected')lost.resolve();
   },
   save(){
    if(storage==='session')return;
    if(outcome==='index_write_failed' && project.cp.detachedReadings?.length) throw Error('索引写入失败');
    store.save(project);
   }});
  try{
   project={id:'wire-read-test',goal:'核对原始读数',papers:[],cp:{...empty(),paperCandidates:[source]}};
   store.save(project);tools=open();
   const args={key:source.id,...(outcome==='draft'?{}:{pages:[outcome==='incomplete'?90:2]})};
   const request=rpc('tools/call',{name:'read_paper',arguments:args},reader.signal);
   await entered.promise;
   const failed=assert.rejects(request);
   reader.abort();await Promise.all([failed,lost.promise]);
   const firstLoss=activity.history.find(e=>e.diagnostic)?.diagnostic;
   assert.equal(firstLoss.code,'receipt_disconnected');
   assert.match(firstLoss.receiptId,/^[0-9a-f-]{36}$/);
   const exact={key:source.id,view:'receipt',receiptId:firstLoss.receiptId};
   const pending=await rpc('tools/call',{name:'read_paper',arguments:exact},AbortSignal.timeout(3000));
   const live=JSON.parse(pending.content[0].text);
   assert.equal(live.activeInThisSession,true);assert.equal(live.originalSaved,false);assert.deepEqual(live.receipts,[]);
   release.resolve();
   // A queued lookup waits behind the completed read without exercising the PDF reader again.
   await call('list_saved_evidence',{query:source.title});
   const state=await call('read_paper',{key:source.id,view:'receipt'});
   assert.equal(state.activeInThisSession,false);
   assert.equal(state.originalSaved,true);
   assert.equal(state.draftSaved,outcome==='draft');
   assert.equal(tools.supplied.size,0);
   const diagnoses=activity.history.filter(e=>e.stage==='tool_receipt_disconnected');
   assert.equal(diagnoses.length,1);
   const expected={session:'read_receipt_session',saved:'read_receipt_saved',draft:'read_receipt_saved',incomplete:'read_incomplete',index_write_failed:'read_receipt_not_indexed'};
   assert.equal(diagnoses[0].diagnostic.code,expected[outcome]);
   assert(!JSON.stringify(diagnoses).includes(source.id));
   assert.equal(diagnoses[0].diagnostic.receiptId,firstLoss.receiptId);
   assert(describeDiagnostic(diagnoses[0]).next.includes(firstLoss.receiptId));
   assert.deepEqual(await call('read_paper',exact),state);
   for(const row of state.receipts){
    assert.equal(row.receiptId,firstLoss.receiptId);assert.equal(row.role,'director');assert.equal(row.storage,storage);
   }
   project=store.get(project.id);tools=open();
   if(storage==='session'){
    assert.equal(state.storage,'session');assert.equal(state.receipts.length,1);
    assert.equal(project.cp.detachedReadings,undefined);assert.equal(project.cp.archivedEvidence?.[state.receipts[0].refs[0]],undefined);
    assert.deepEqual((await call('read_paper',exact)).receipts,[]);
    assert.equal(downloads,1);assert.equal(modelCalls,0);
    continue;
   }
   assert.deepEqual(await call('read_paper',{key:source.id,view:'receipt'}),state);
   if(outcome==='saved'){
    assert.equal(state.receipts.length,1);
    assert.equal(state.receipts[0].mode,'passages');
    assert.deepEqual(state.receipts[0].pages,[2]);
    assert.equal(state.receipts[0].refs.length,1);
    const [ref]=state.receipts[0].refs;
    assert(!JSON.stringify(state).includes('Second datum'));
    assert.equal(tools.supplied.size,0);
    const [evidence]=await call('read_evidence',{refs:[ref]});
    assert.match(evidence.data.body,/Second datum: 27/);
    assert(tools.supplied.has(ref));
   }else if(outcome==='draft'){
    assert.equal(state.receipts[0].mode,'draft');
    assert.equal(state.receipts[0].draftRunId,project.cp.paperQueue[0].draftRunId);
    assert(state.receipts[0].refs.length);
    assert.equal((await call('read_paper',{key:source.id})).note.claim,'两页记录两个观测');
   }else assert.deepEqual(state.receipts,[]);
   assert.equal(downloads,1);assert.equal(modelCalls,outcome==='draft'?1:0);
  }finally{reader.abort();release.resolve();store.close();globalThis.fetch=priorFetch;project=priorProject;tools=connect();}
 }
}
async function checkOverlappingReadReceipts(){
 const priorProject=project, priorFetch=globalThis.fetch, dir=await mkdtemp(join(home,'parallel-reads-'));
 const paper={id:'parallel-read',title:'Independent readers',url:'https://openreview.net/forum?id=parallel',pdf:'https://openreview.net/pdf?id=parallel',abstract:'Index.'};
 const gates=new Map(['experiment','resources'].map(role=>[role,Promise.withResolvers()]));
 const ids=new Map(),activity=createRunActivity({question:'两岗独立读同篇',signal:new AbortController().signal});
 const release=Promise.withResolvers(), readers=[];
 const settled=new Map([...gates.keys()].map(role=>[role,Promise.withResolvers()]));
 const losses=new Map([...gates.keys()].map(role=>[role,Promise.withResolvers()]));
 const bytes=calibrationPdf(['First datum: 11.','Second datum: 27.']);
 let downloads=0;
 globalThis.fetch=async(input,options)=>{
  if(String(input)!==paper.pdf)return priorFetch(input,options);
  downloads++;await release.promise;return new Response(bytes,{headers:{'Content-Type':'application/pdf'}});
 };
 try{
  project={id:'two-roles',goal:'回读两个页码',papers:[],cp:{...empty(),paperCandidates:[paper]}};
  const registered=projectTools({project,home:dir,signal:new AbortController().signal,save(){},
   note(stage,info){
    activity.record(stage,info);
    if(stage==='open_paper')gates.get(info.role)?.resolve();
    if(stage==='tool_receipt_disconnected'){
     ids.set(info.role,info.receiptId);
     (info.code==='read_receipt_saved'?settled:losses).get(info.role)?.resolve();
    }
   }});
  for(const [role,page] of [['experiment',1],['resources',2]]){
   tools=role==='experiment'?registered.experimentServer:registered.resourceServer;
   const controller=new AbortController(), args={key:paper.id,pages:[page]};
   const request=rpc('tools/call',{name:'read_paper',arguments:args},controller.signal);
   const rejected=assert.rejects(request);
   readers.push(controller);
   await gates.get(role).promise;
   controller.abort();await Promise.all([rejected,losses.get(role).promise]);
  }
  release.resolve();await Promise.all([...settled.values()].map(gate=>gate.promise));
  tools=registered;
  const all=await call('read_paper',{key:paper.id,view:'receipt'});
  assert.equal(all.receipts.length,2);assert.equal(new Set(ids.values()).size,2);
  for(const [role,receiptId] of ids){
   const {receipts}=await call('read_paper',{key:paper.id,view:'receipt',receiptId});
   assert.equal(receipts.length,1);assert.equal(receipts[0].role,role);
   assert.deepEqual(receipts[0].pages,role==='experiment'?[1]:[2]);
   assert.equal(receipts[0].receiptId,receiptId);
  }
  assert.equal(downloads,1);
  assert.equal(activity.history.filter(e=>e.stage==='tool_receipt_disconnected').length,2);
 }finally{for(const controller of readers)controller.abort();release.resolve();globalThis.fetch=priorFetch;project=priorProject;tools=connect();}
}
async function checkInterruptedPdf(){
 const savedProject=project, previousFetch=globalThis.fetch;
 const source={id:'retry-paper',title:'Local calibration',url:'https://openreview.net/forum?id=retry',pdf:'https://openreview.net/pdf?id=retry',abstract:'Index summary only.'};
 const bytes=Buffer.from(calibrationPdf(['First measured value: 11.','Second measured value: 27.',...Array.from({length:79},(_,i)=>'Local page '+(i+3)+'.')]));
 const interrupted=new AbortController();
 let downloads=0,snapshot;
 globalThis.fetch=async(input,options)=>{
  if(String(input)!==source.pdf)return previousFetch(input,options);
  downloads++;assert.equal(downloads,1,'后续读取应使用本地原件');
  return new Response(bytes,{headers:{'Content-Type':'application/pdf'}});
 };
 try{
  project={id:'resume',goal:'核对观测',papers:[],cp:{...empty(),paperCandidates:[source]}};
  tools=projectTools({project,home,invoke,signal:interrupted.signal,note(){},save(){
   snapshot=structuredClone(project);
   if(snapshot.cp.paperCandidates[0].openedPdf)interrupted.abort(Error('测试在取到原件后中断'));
  }});
  await assert.rejects(call('read_paper',{key:source.id,pages:[2]}),/中断/);
  const original=snapshot.cp.paperCandidates[0].openedPdf.original;
  assert.deepEqual(await readFile(join(home,'originals',original+'.pdf')),bytes);
  assert.equal(snapshot.cp.database.knowledge.length,0);
  const stopped=new AbortController();
  let version;
  await assert.rejects(extractPdf(Uint8Array.from(bytes),stopped.signal,v=>{
   version=v;
   const cache=pdfPageCache(home,original,v);
   return {...cache,async write(page,body){
    await cache.write(page,body);
    if(page===1)stopped.abort(Error('测试第一页后的中断'));
   }};
  }),/第一页后的中断/);
  const cache=pdfPageCache(home,original,version);
  assert.match(await cache.read(1),/11/);
  assert.equal(await cache.read(2),undefined);
  const firstPage=join(home,'cache','pdf-text-v1',version,original,'1.json');
  const firstWrite=await stat(firstPage,{bigint:true});
  project=snapshot;
  project.goal='核对第 2 页';
  project.cp.pendingReadings=[{key:source.id,paper:{...source,sourceKind:'论文索引摘要',coverage:'先前只取得摘要'},cp:empty()}];
  tools=connect();
  const result=await call('read_paper',{key:source.id});
  assert.match(result.evidence[0].body,/Second measured value: 27/);
  assert.match(await cache.read(2),/27/);
  assert.equal((await stat(firstPage,{bigint:true})).mtimeNs,firstWrite.mtimeNs);
  assert.equal(downloads,1);
  assert.equal(project.cp.database.knowledge.length,0);
  assert.equal(await cache.read(3),undefined);
  assert.match((await call('read_evidence',{refs:[result.evidence[0].ref]}))[0].data.sourceRef,/#page=2$/);
  const coldHome=await mkdtemp(join(home,'cold-'));
  project={id:'two-readers',goal:'核对试验材料',papers:[],cp:{...empty(),paperCandidates:[source]}};
  tools=connect(undefined,false,invoke,coldHome);
  downloads=0;
  const [first,last]=await Promise.all([1,81].map(page=>call('read_paper',{key:source.id,pages:[page]})));
  assert.match(first.evidence[0].body,/11/);assert.match(last.evidence[0].body,/Local page 81/);
  assert.equal(await pdfPageCache(coldHome,original,version).read(2),undefined);
  assert.equal(downloads,1);
 }finally{globalThis.fetch=previousFetch;project=savedProject;tools=connect();}
}
try{
 await checkOverview();await checkAutomaticRegistration();await checkDetachedReading();await checkOverlappingReadReceipts();await checkInterruptedPdf();await checkToolContract();await checkArchivedRows();await checkPendingAttempts();
 const director=await loadRolePolicy('director',true),knowledge=await loadRolePolicy('knowledge');
 assert.equal(director.receipt.readingGuideSha256,knowledge.receipt.readingGuideSha256);
 project.cp.paperQueue=[{key:paper.id,title:paper.title,status:'pending'}];
 const key=paper.id;
 const first=await call('read_paper',{key});
 const pending=structuredClone(project.cp.pendingReadings);
 assert.equal(first.evidence.length,2);
 const [range]=await call('read_evidence',{refs:first.units[0].refs});
 assert.match(range.data.body,/验证条件/);
 assert.equal(calls.length,1);
 await assert.rejects(call('import_paper',{key}),/模拟分类服务中断/);
 project=JSON.parse(JSON.stringify(project));tools=connect();
 assert.deepEqual(await call('read_paper',{key}),first);
 await call('import_paper',{key});
 assert.equal(project.cp.paperQueue[0].status,'full');
 const node=project.cp.readingRuns[0].database.knowledge[0];
 const closeRead=project.cp.readingRuns[0].audit.find(record=>record.task==='closeRead');
 assert.deepEqual(closeRead.inputRefs,['intake/'+key+'/passage_001','intake/'+key+'/passage_002']);
 assert.deepEqual(closeRead.inputRefs.map(ref=>readBoardDetail(project.cp.readingRuns[0],ref).data.body),
  [node.scopes.passage_001.body,node.scopes.passage_002.body]);
 assert.equal(node.humanAnnotations[0].author,'科研负责人');
 assert.equal(node.humanAnnotations[0].body,sampleKnowledge({title:paper.title,coverage:paper.coverage,claim:first.note.claim,evidence:[{key:'passage_001'}]}).article.body);
 assert.equal(project.cp.pendingReadings.length,0);
 assert.deepEqual((await call('read_evidence',{refs:[range.ref]}))[0],range);
 const original=(await call('lookup',{query:paper.title})).papers[0];
 const overview=await call('read_paper',{key:original.ref,view:'overview'});
 assert.equal(overview.edition,original.ref);assert.equal(overview.abstract,undefined);
 assert.equal(overview.title,paper.title);
 assert.equal((await call('read_evidence',{refs:[overview.readingRef]}))[0].data.body.claim,first.note.claim);
 await checkCrossProjectRegistration(original,project);
 const priorLibrary=process.env.YANXU_LIBRARY_DIR;
 try{process.env.YANXU_LIBRARY_DIR=join(home,'partial');await checkPartialCorrection(project);}
 finally{process.env.YANXU_LIBRARY_DIR=priorLibrary;}
 const {reviseReading,readEdition}=await import('../bin/shared-knowledge.mjs');
 const corrected=reviseReading(original.ref,{claim:'重新核对的主张',limit:'限定于这次核对',reason:'原页复核',scopes:['passage_002']});
 await checkLiteratureDirection(project,original.ref,corrected,range.ref);
 const byEdition=await call('read_paper',{key:corrected});
 assert.equal(byEdition.note.claim,'重新核对的主张');
 assert.deepEqual(await call('read_paper',{key}),byEdition);
 assert.equal(byEdition.correction.previous,original.ref);
 assert.equal((await call('read_paper',{key:original.ref})).supersededBy,corrected);
 assert.equal((await call('read_evidence',{refs:byEdition.correction.evidenceRefs}))[0].origin.edition,corrected);
 assert.equal((await call('read_paper',{key:original.ref})).note.claim,first.note.claim);
 assert.equal(readEdition(corrected,null,{directory:true}).article.body,node.humanAnnotations[0].body);
 assert.equal(readEdition(corrected).correction.previous,original.ref);
 assert.equal(project.cp.readingRuns[0].database.orders[0].sourceRefs[0].original,paper.original);
 const sourceProject=project;
 project={id:'other-project',goal:'回查',papers:[],cp:empty()};tools=connect();
 const miss=await call('lookup',{query:'qzx888unknown'});
 assert.equal(miss.papers.length,0);
 assert.deepEqual(Object.keys(miss.project).sort(),['phase','round']);
 const hit=(await call('lookup',{query:paper.title})).papers[0];
 assert.equal(hit.coverage,paper.coverage);
 await assert.rejects(call('read_evidence',{refs:[hit.readRef,'X:not-a-ref']}));
 assert.equal(tools.supplied.size,0);assert(!project.cp.archivedEvidence?.[hit.readRef]);
 tools=connect(()=>{throw Error('模拟写入失败');});
 await assert.rejects(call('read_evidence',{refs:[hit.readRef]}),/模拟写入失败/);
 assert.equal(tools.supplied.size,0);assert(!project.cp.archivedEvidence?.[hit.readRef]);
 tools=connect();
 const [fresh,legacy]=await call('read_evidence',{refs:[hit.readRef,hit.ref+'/reading_note']});
 assert.deepEqual(fresh,legacy);assert.equal(fresh.data.body.claim,'重新核对的主张');
 const exportSource=project,library=process.env.YANXU_LIBRARY_DIR;
 const recentTurns=Array.from({length:4},(_,i)=>({id:'Q'+(i+2),question:'后续讨论 '+(i+2),answer:'核对其他实验条件。',cited:[]}));
 const alternatives=[
  {term:'标注口径',answer:'因为标注口径改变而排除 A。'},
  {term:'配对缺失',answer:'因为配对缺失而排除 A。'}
 ];
 try{
  for(const [index,decision] of alternatives.entries()){
   const first={id:'Q1',question:'为什么排除 A？',answer:decision.answer,cited:[]};
   const exported={...exportSource,cp:{...exportSource.cp,discussionLog:[first,...recentTurns]}};
   const zip=join(home,'discussion-'+index+'.zip');
   await writeFile(zip,await backup(home,exported));
   const newHome=await mkdtemp(join(home,'independent-machine-'));
   process.env.YANXU_LIBRARY_DIR=join(newHome,'library');
   const restored=await unpack(newHome,await readFile(zip),()=>{});
   project={...restored,id:'restored-'+index};
   tools=connect(undefined,false,invoke,newHome);
   assert.equal((await call('lookup',{query:paper.title})).papers.length,0);
   assert.deepEqual(project.cp.discussionLog.slice(1),recentTurns);
   const byText=await call('search_discussion',{query:decision.term});
   const byId=await call('search_discussion',{query:'Q1'});
   assert.deepEqual(byText.items,byId.items);
   assert.deepEqual(byId.items.map(item=>item.ref),['X:discussion/Q1']);
   const other=alternatives[1-index];
   assert.deepEqual((await call('search_discussion',{query:other.term})).items,[]);
   const [turn]=await call('read_evidence',{refs:[byId.items[0].ref]});
   assert.equal(turn.data.question,first.question);
   assert.equal(turn.data.answer,decision.answer);
   const directory=await call('list_saved_evidence',{query:paper.title});
   assert.equal(directory.items.length,1);assert.equal(directory.items[0].ref,fresh.ref);
   assert.deepEqual((await call('read_evidence',{refs:[directory.items[0].ref]}))[0],fresh);
  }
  await checkLookupPages();
 }finally{process.env.YANXU_LIBRARY_DIR=library;}
 assert.equal(project.cp.readingRuns?.length||0,0);
 assert.deepEqual(calls.map(c=>c.role),['director','knowledge','knowledge']);
 project=sourceProject;
 project.cp.pendingReadings=pending;
 tools=connect();
 const latest=reviseReading(corrected,{claim:'第二次勘误的主张',limit:'同一篇材料',reason:'再次核对',scopes:['passage_002']});
 const current=await call('read_paper',{key});
 assert.equal(current.edition,latest);
 assert.deepEqual(current,await call('read_paper',{key:latest}));
 await call('import_paper',{key});
 const [previousRun,latestRun]=project.cp.readingRuns;
 assert.equal(previousRun.database.knowledge[0].claim,first.note.claim);
 assert.equal(latestRun.database.knowledge[0].claim,current.note.claim);
 assert.equal(project.cp.pendingReadings.length,0);
 await call('import_paper',{key});
 await call('import_paper',{key:original.ref});
 assert.equal(project.cp.readingRuns.length,2);
 const oldRef='X:library/'+original.ref+'/reading_note';
 const [old,currentNote]=await call('read_evidence',{refs:[oldRef,'X:library/'+latest+'/reading_note']});
 assert.equal(old.data.body.claim,first.note.claim);
 assert.equal(currentNote.data.body.claim,current.note.claim);
 const input={id:key,title:paper.title,coverage:paper.coverage,evidence:Object.entries(node.scopes).filter(([k])=>k.startsWith('passage')).map(([k,s])=>({key:k,text:s.body}))};
 for(const missing of ['units','article']){
  const saved=node.humanAnnotations[0], units=node.questionUnits;
  const repaired=await authorKnowledge(input,async({task,input:partial})=>{
   assert.equal(task,missing==='units'?roles.knowledge.fillUnits:roles.knowledge.fillArticle);
   const refs=missing==='units'?saved.refs:units[0].refs;
   assert.deepEqual(partial.evidence.map(r=>r.key),refs);
   return {data:sampleKnowledge({...partial,claim:'原段主张',limit:'原段覆盖'})};
  },missing==='units'?saved:null,missing==='article'?units:null);
  if(missing==='units')assert.equal(repaired.article,saved);
  else assert.equal(repaired.units,units);
 }
 const independent=structuredClone(previousRun);
 independent.runId='independent-review';
 independent.database.knowledge[0].claim='独立稿';
 independent.database.knowledge[0].scopes.reading_note.body.claim='独立稿';
 publishKnowledge(independent,'independent');
 await assert.rejects(call('read_paper',{key}),/独立登记/);
 assert.equal((await call('read_paper',{key:latest})).note.claim,current.note.claim);
 await checkTargetedReading();await checkFixedPdfReferences();
 await checkReadingCitations();
 await checkNumericReading();
 await checkScanHandoff();
 console.log('通过 · 勘误版一致、历史回查、登记前原段和长 PDF 定向取证。');
 console.log('通过 · 工具发现与岗位权限、负责人一次精读、登记前取证、保存后接续分类、跨项目检索，以及空目录恢复后回读原引用并区分第一轮讨论的不同决定依据。');
}finally{await new Promise(resolve=>server.close(resolve));await rm(home,{recursive:true,force:true});}
