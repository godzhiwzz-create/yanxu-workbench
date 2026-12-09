import {paperState} from '../app/opencode/batch-updates.mjs';
import {needsResultReading,allowsResultDelivery} from '../app/workflow/plan-dispatch.mjs';
import {createMaterialFormats,materialFormats} from '../app/workflow/material-formats.mjs';
import {gridFormat as grid,gridText} from './material-fixture.mjs';
import {jobMaterials} from '../app/workflow/job-materials.mjs';
import {backupPapers} from '../app/workflow/vault.mjs';
import {rename} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import contract from '../docs/openapi.json' with {type:'json'};
import {openHostJobs} from '../app/opencode/host-jobs.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {createWorkbenchRuns} from '../app/opencode/workbench-runs.mjs';
import {createWorkbenchHttp} from '../app/opencode/workbench-http.mjs';
import {publishKnowledge} from '../app/storage/shared-knowledge.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {createStore} from '../app/workflow/store.mjs';

// Exercise the network boundary with a real store. A saved operation checks replay without asking a model.
const home=await mkdtemp(join(tmpdir(),'yanxu-http-contract-'));
process.env.YANXU_LIBRARY_DIR=join(home,'library');
const store=openProjectStore(home);
let origin;
const getOrigin=()=>origin;
let unblock;
const gate=new Promise(resolve=>{unblock=resolve;});
// The workbench transports opaque bytes. Format hints are not a decoder or model capability test.
const files=new Map([
 ['n.txt',Buffer.from('7')],['观测 & 对照.PNG',Buffer.from([137,80,78,71])],
 ['record.mp4',Buffer.from('ftyp')],['paper.pdf',Buffer.from('%PDF-')],
 ['notes.md',Buffer.from('# Summary')],['data.csv',Buffer.from('id,value\n1,7')],
 ['new-format.dat',Buffer.from([0,1])],['矩阵.LAB.GRID',Buffer.from(gridText)]
]);
const hostJobs=openHostJobs({home,adapters:[{id:'test.measure',title:'实验输出',requesters:['experiment'],owner:'experiment',normalize:manifest=>manifest,
 async execute({attempt,signal,manifest}){
  if(attempt===1)await Promise.race([gate,delay(2000,null,{signal})]);
  if(attempt===1&&manifest.title==='手动重试')throw Error('fixture failure');
  const result=manifest.title==='测量目标'?{password:'PRIVATE_TEST_ONLY',nested:{accessToken:'NESTED_TEST_ONLY',secrets:{value:9012}},
   commentary:'DO_NOT_FORWARD',n:7}: {n:7};
  return {result,artifacts:[...files].map(([name,data])=>({name,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')}))};
 },
 readArtifact:async({name})=>files.get(name)
}]});
const formats=createMaterialFormats([grid,{id:'simple-grid',extensions:['grid'],kind:'file',mediaType:'application/octet-stream'}]);
assert.equal(formats.resolve('矩阵.LAB.GRID').id,'trial-grid');
assert.equal(formats.resolve('other.grid').id,'simple-grid');
assert.equal(materialFormats.resolve('矩阵.LAB.GRID').id,'file');
assert.equal(formats.resolve('matrices.lab.grid.old').id,'file');
assert.throws(()=>createMaterialFormats([grid,{...grid,id:'conflicting-grid'}]),/扩展名重复/);
assert.throws(()=>createMaterialFormats([grid,{...grid,extensions:['second']}]),/标识重复/);
const runs=createWorkbenchRuns({store,home,getOrigin,hostJobs,formats});
const server=createWorkbenchHttp({store,runs,home,web:home,getOrigin,hostJobs,formats});
const validator=new AjvJsonSchemaValidator();
const touched=new Set();
const pdf=Buffer.from('%PDF-1.4\n%%EOF');
const mime='application/json';

function check(schema,value){
 const validate=validator.getValidator({components:contract.components,...schema});
 const report=validate(value);
 assert(report.valid,report.errorMessage);
}
async function call(route,{path=route,query='',body,expected=200,method=Object.keys(contract.paths[route])[0]}={}){
 const op=contract.paths[route][method];
 const headers={};
 if(op.requestBody){
  const [[media,description]]=Object.entries(op.requestBody.content);
  headers['Content-Type']=media;
  if(media===mime){
   check(description.schema,body);
   body=JSON.stringify(body);
  }
 }
 const res=await fetch(origin+path+query,{method:method.toUpperCase(),headers,body});
 assert.equal(res.status,expected,method+' '+path);
 const media=res.headers.get('Content-Type').split(';')[0];
 const response=op.responses[res.status];
 const definition=response.$ref?contract.components.responses[response.$ref.split('/').at(-1)]:response;
 assert(Object.hasOwn(definition.content,media),path+' '+media);
 touched.add(op.operationId);
 if(media!==mime)return Buffer.from(await res.arrayBuffer());
 const value=await res.json();
 check(definition.content[media].schema,value);
 return value;
}
try{
 server.listen(0,'127.0.0.1');await once(server,'listening');
 origin='http://127.0.0.1:'+server.address().port;
 assert.deepEqual(await call('/api/openapi.json'),contract);
 const original=await call('/api/pdf',{body:pdf});
 const originalPath='/originals/'+original.hash+'.pdf';
 assert.deepEqual(await call('/originals/{hash}.pdf',{path:originalPath}),pdf);
 const paper={id:'paper',title:'示例论文',abstract:'可回读的论述',coverage:'测试输入',url:'project/paper',original:original.hash};
 const probe=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);
  const content=body.messages.at(-1).content;
  if(Array.isArray(content))assert.match(JSON.stringify(content[1]),/iVBORw0KGgo/);
  else assert.deepEqual(JSON.parse(content).input,{});
  const reply=Array.isArray(content)?JSON.stringify({observation:body.model==='wrong'?'red':'blue'}):'{"ok":true}';
  const messages=req.url.endsWith('/messages');
  const ok=messages?req.headers['x-api-key']==='fixture-key':req.headers.authorization==='Bearer fixture-key';
  res.writeHead(ok?200:401,{'Content-Type':'application/json'});
  res.end(JSON.stringify(messages?{stop_reason:'end_turn',content:[{type:'text',text:reply}]}:
   {choices:[{message:{content:reply},finish_reason:'stop'}]}));
 });
 await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
 try{
  const body={base:'http://127.0.0.1:'+probe.address().port,model:'fixture',token:'fixture-key',protocol:'chat-completions'};
  assert.deepEqual(await call('/api/model/test',{body}),{ok:true});
  assert.deepEqual(await call('/api/model/test',{body:{...body,protocol:'anthropic-messages'}}),{ok:true});
  for(const protocol of ['anthropic-messages','chat-completions'])
   assert.deepEqual(await call('/api/model/test',{body:{...body,protocol,purpose:'vision'}}),{ok:true});
  const wrong=await call('/api/model/test',{body:{...body,model:'wrong',purpose:'vision'},expected:400});
  assert.match(wrong.error,/颜色/);
  const failure=await call('/api/model/test',{body:{...body,token:'bad-key'},expected:400});
  assert.match(failure.error,/401/);
 }finally{await new Promise(resolve=>probe.close(resolve));}
 const project={id:'contract-project',goal:'对比研究设想',papers:[paper],cp:createWorkflow({experiment:null}).snapshot()};
 project.cp.discussionLog=[{question:'测试问题',answer:'历史回答'},{id:'Q2',question:'测试下一问',answer:'第二条回答'}];
 const external='X:library/'+'b'.repeat(64);
 project.cp.archivedEvidence=Object.fromEntries(['reading_note','passage_001'].map(key=>[external+'/'+key,
  {kind:'scope',ref:external+'/'+key,origin:{edition:'b'.repeat(64)},data:{title:'只读过的第二篇论文',body:'已保存的引用'}}]));
 const organize=(change,expected=200)=>call('/api/sidebar',{method:'post',body:change,expected});
 assert.deepEqual(await call('/api/sidebar'),{groups:[],sessions:{}});
 await organize({op:'createGroup',id:'group-a',name:'研究方向'});
 await organize({op:'updateGroup',id:'group-a',pinned:true});
 assert.equal((await call('/api/save',{body:{...project,sidebarGroupId:'group-missing'},expected:404})).code,'not_found');
 assert.equal((await call('/api/project',{query:'?id='+project.id,expected:404})).code,'not_found');
 const saved=await call('/api/save',{body:{...project,sidebarGroupId:'group-a'}});
 assert.equal(Object.hasOwn(saved,'sidebarGroupId'),false);
 assert.deepEqual((await call('/api/sidebar')).sessions[saved.id],{groupId:'group-a',pinned:false});
 await organize({op:'updateSession',id:saved.id,pinned:true});
 await organize({op:'createGroup',id:'group-b',name:'新专题'});
 await organize({op:'updateSession',id:saved.id,groupId:'group-b'});
 await organize({op:'deleteGroup',id:'group-b'});
 await organize({op:'updateSession',id:saved.id,name:'配对指标',archived:true});
 await organize({op:'updateGroup',id:'group-a',archived:true});
 const staleDraft={...project,id:'draft-after-archive',sidebarGroupId:'group-a'};
 assert.equal((await call('/api/save',{body:staleDraft,expected:404})).code,'not_found');
 await call('/api/project',{query:'?id='+staleDraft.id,expected:404});
 assert.equal((await organize({op:'updateSession',id:saved.id,groupId:'group-a'},404)).code,'not_found');
 const archived=await call('/api/sidebar');
 assert.equal(archived.sessions[saved.id].archived,true);assert.equal(archived.groups[0].archived,true);
 await organize({op:'updateSession',id:saved.id,archived:false});
 await organize({op:'updateGroup',id:'group-a',archived:false});
 const sidebar=await call('/api/sidebar');
 assert.deepEqual(sidebar,{groups:[{id:'group-a',name:'研究方向',pinned:true}],sessions:{[saved.id]:{groupId:null,pinned:true,name:'配对指标'}}});
 assert.equal((await organize({op:'updateSession',id:'missing',groupId:'group-a'},404)).code,'not_found');
 assert.deepEqual((await organize({op:'updateSession',id:saved.id,pinned:false})).sessions,{[saved.id]:{groupId:null,pinned:false,name:'配对指标'}});
 assert.equal(saved.serial,1);
 const goalOff=await call('/api/goal',{query:'?id='+saved.id});
 assert.equal(goalOff.state,'off');
 assert.deepEqual(await call('/api/goal',{method:'post',body:{id:saved.id,action:'pause'}}),goalOff);
 assert.equal((await call('/api/goal',{query:'?id=missing',expected:404})).code,'not_found');
 assert.deepEqual(await call('/api/project',{query:'?id='+project.id}),saved);
 const readBoard=id=>call('/api/experiment-board',{query:'?id='+id});
 const emptyBoard=await readBoard(project.id);
 assert.deepEqual(emptyBoard.environmentOrders,[]);
 assert.equal(emptyBoard.plan,null);assert.equal(emptyBoard.decision,null);
 assert.deepEqual(emptyBoard.lanes.map(lane=>[lane.role,lane.active,lane.orders.length]),[['experiment',false,0],['resources',false,0]]);
 assert.equal((await call('/api/experiment-board',{query:'?id=missing',expected:404})).code,'not_found');
 assert.deepEqual((await call('/api/projects',{query:'?view=list'}))[0],{id:saved.id,goal:saved.goal,serial:saved.serial});
 assert.deepEqual((await call('/api/projects'))[0],saved);
 assert.equal((await call('/api/save',{body:project,expected:409})).code,'stale_project');
 assert.equal((await call('/api/project',{query:'?id=missing',expected:404})).code,'not_found');
 const readRatings=id=>call('/api/feedback',{query:'?id='+id});
 const rate=(turnId,rating,expected=200)=>call('/api/feedback',{method:'post',body:{id:saved.id,turnId,rating},expected});
 assert.deepEqual(await readRatings(saved.id),{ratings:{}});
 assert.deepEqual(await rate('Q1','up'),{turnId:'Q1',rating:'up'});
 await rate('Q1','up');await rate('Q2','up');await rate('Q1','down');
 assert.deepEqual(await readRatings(saved.id),{ratings:{Q1:'down',Q2:'up'}});
 assert.deepEqual(await rate('Q2',null),{turnId:'Q2',rating:null});
 assert.equal((await rate('Q9','up',404)).code,'not_found');
 const badRating=await fetch(origin+'/api/feedback',{method:'POST',headers:{'Content-Type':mime},body:JSON.stringify({id:saved.id,turnId:'Q1',rating:'invalid'})});
 assert.equal(badRating.status,400);
 assert.deepEqual(await call('/api/project',{query:'?id='+saved.id}),saved);
 const overview=await call('/api/backup-scope',{query:'?id='+saved.id});
 assert.deepEqual(overview.files,[{hash:original.hash,title:paper.title,problem:null}]);
 assert.deepEqual(overview.snippets,[{ref:external,title:'只读过的第二篇论文'}]);
 const jsonScope=backupPapers(saved,{includePdf:false});
 assert.deepEqual(jsonScope.files,[]);assert.deepEqual(jsonScope.texts,[paper.title]);assert.equal(jsonScope.format,'JSON');
 const local=join(home,'originals',original.hash+'.pdf');
 await rename(local,local+'.pending');
 try{
  assert.match((await call('/api/backup-scope',{query:'?id='+saved.id})).files[0].problem,/缺失/);
 }finally{await rename(local+'.pending',local);}
 const zip=await call('/api/export',{query:'?id='+saved.id});
 const copy=await call('/api/restore',{body:zip});
 assert.notEqual(copy.id,saved.id);
 assert.deepEqual(await readRatings(copy.id),{ratings:{}});
 assert.equal(copy.goal,saved.goal);
 assert.deepEqual(copy.papers,saved.papers);
 assert.deepEqual(await call('/api/status',{query:'?id='+saved.id}),{serial:1,op:null,stage:null,dispatch:null});
 assert.deepEqual(await call('/api/stop',{body:{id:saved.id,op:'done'}}),{});
 assert.deepEqual(await call('/api/stop-papers',{body:{id:saved.id}}),{});
 const auditId='contract-delegation-owner', receiptRef='X:delegation/'+'a'.repeat(64);
 const auditCp=createWorkflow({experiment:null}).snapshot();
 auditCp.discussionLog=[{id:'Q1',operation:'audit',question:'核对材料。',answer:'已交给实验主管。'}];
 store.save({id:auditId,goal:'核对委托接口',papers:[],cp:auditCp});
 store.delegations.issue(auditId,[{ref:receiptRef,kind:'delegation',origin:{projectId:auditId,from:'director',role:'experiment',task:{turn:'Q1',operation:'audit'},execution:'background',directionRevision:2,attempt:1},
  data:{title:'已完成的调查',status:'returned',summary:'已交付的结果。',evidenceRefs:[]}}]);
 const stopDelegation=(id,expected=200)=>call('/api/delegations/stop',{body:{id,ref:receiptRef},expected});
 assert.deepEqual(await stopDelegation(auditId),{ref:receiptRef,role:'experiment',status:'returned',summary:'已交付的结果。',evidenceRefs:[],directionRevision:2,attempt:1});
 const audit=await call('/api/execution-task',{query:'?id='+auditId+'&turn=Q1'});
 assert.deepEqual(audit.delegations,[{ref:receiptRef,from:'director',to:'experiment',parent:null,goal:'已完成的调查',status:'returned',execution:'background',
  directionRevision:2,attempt:1,summary:'已交付的结果。',evidenceRefs:[]}]);
 assert.equal((await stopDelegation(saved.id,404)).code,'not_found');
 assert.equal((await stopDelegation('no-project',404)).code,'not_found');
 const invalidDelegation=await fetch(origin+'/api/delegations/stop',{method:'POST',headers:{'Content-Type':mime},body:JSON.stringify({id:auditId,ref:'invalid'})});
 assert.equal(invalidDelegation.status,400);
 const done='saved-turn';
 store.save({...saved,lastOperation:done,lastRun:{action:'talk',op:done,state:'completed'}});
 assert.deepEqual(await readRatings(saved.id),{ratings:{Q1:'down'}});
 const replay={id:saved.id,op:done,action:'talk',question:'回读上一轮',model:{model:'fixture',base:origin,token:'fixture'}};
 assert.equal((await call('/api/run',{body:replay})).lastOperation,done);
 assert.deepEqual(await call('/api/run',{query:'?background=1',body:replay,expected:202}),{op:done});
 publishKnowledge({runId:'knowledge',database:{orders:[{id:'K1',status:'accepted',sourceRefs:[paper],report:{materials:[{id:paper.id,revision:1}]}}],
   knowledge:[{id:paper.id,title:paper.title,source:paper.url,tags:[],revision:1,coverage:paper.coverage,scopes:{abstract:{body:paper.abstract}}}],experiments:[]}},'knowledge');
 const [hit]=await call('/api/library');
 const edition=await call('/api/library',{query:'?ref='+hit.ref});
 assert.equal(edition.title,paper.title);
 assert.equal((await call('/api/library',{query:'?ref='+hit.ref+'&scope=abstract'})).body,paper.abstract);
 // One board includes the original preparations, the capability for this revision, and the execution's actual return.
 const db=createStore(),ref='P1@1',grant={planRef:ref,scope:'prepare',source:'plan_control'};
 db.issue({id:'RP1-1',to:'resources',from:'director',goal:'实查设备',planRef:ref,authorization:grant});
 db.take('RP1-1','resources');
 db.deliver('RP1-1','resources',{device:{graphics:{devices:[{model:'测试图形设备',totalMiB:4096}]},implementation:{excerpt:'不要列在看板的源码'}}});
 db.issue({id:'W1',from:'director',to:'experiment',planRef:ref,goal:'实现配对测量'});db.take('W1','experiment');
 db.issue({id:'R1',from:'experiment',to:'resources',parentId:'W1',goal:'按冻结口径运行'});db.take('R1','resources');
 const protocol={executor:'paired-values-v1',batchId:'验收批',batch:1,rowCount:2,better:'lower',metric:'延迟',unit:'ms'};
 const scenario={id:'board-scenario',goal:'工单状态',papers:[],cp:{...saved.cp,phase:'preflight',round:1,outputs:{plan:{round:1,revision:1,question:'复算延迟',protocol}},
  database:db.snapshot(),planAuthorization:{...grant,scope:'execute'}}};
 store.save(scenario);
 const board=await readBoard(scenario.id);
 assert.equal(board.plan.protocol.batchId,'验收批');assert.equal(board.plan.protocol.rowCount,2);
 assert.equal(board.authorization.scope,'execute');assert.equal(board.decision,null);
 assert.equal(board.lanes[0].label,'等待资源主管交回 R1');
 assert.equal(board.active,false);assert(board.lanes.every(l=>!l.active&&!l.sessionId));
 assert.deepEqual(board.lanes[1].orders.map(o=>[o.id,o.planRef]),[['RP1-1',ref],['R1',ref]]);
 assert(board.lanes[1].orders[0].summary.includes('测试图形设备'));assert(!JSON.stringify(board).includes('不要列在看板的源码'));
 assert.deepEqual(board.lanes[1].orders[0].refs,['RP1-1/device']);
 assert(board.handoffs.some(e=>e.type==='order.issued'&&e.from==='experiment'&&e.to==='resources'&&e.orderId==='R1'));
 db.deliver('R1','resources',{executionReceipt:{executor:'paired-values-v1',device:{backend:'Node.js'}},observation:{rows:[{},{}]}});
 db.accept('R1','experiment');db.deliver('W1','experiment',{rawRef:'R1',limit:'只覆盖本批'});db.accept('W1','director');
 db.archive({id:'E1',orderId:'W1',summary:'本批已复算'});scenario.cp.database=db.snapshot();
 scenario.cp.outputs.plan.revision++;scenario.cp.phase='awaiting_approval';store.save(scenario);
 const next=await readBoard(scenario.id);
 assert.equal(next.plan.ref,'P1@2');assert.equal(next.authorization,null);assert.equal(next.decision.kind,'authorize');
 assert.deepEqual(next.archives,[{id:'E1',orderId:'W1',planRef:ref,summary:'本批已复算'}]);
 assert.deepEqual(next.lanes[1].orders[1].refs,['R1/observation','R1/executionReceipt']);
 assert.equal((await readBoard(saved.id)).plan,null);
 const directionProject={id:'direction-contract',goal:'研究误差',papers:[],cp:createWorkflow({experiment:null}).snapshot()};
 directionProject.cp.researchDirection={direction:'研究误差',mode:'paused',limits:'',sourceTurn:'Q1',operation:'pause-direction'};
 store.save(directionProject);
 const legacySave={...directionProject,cp:{...directionProject.cp}};delete legacySave.cp.researchDirection;
 const resaved=await call('/api/save',{body:legacySave});
 assert.deepEqual(resaved.cp.researchDirection,directionProject.cp.researchDirection);
 assert.equal((await readBoard(directionProject.id)).direction.mode,'paused');
 // Installation controls refer only to server-issued orders. Older clients and restored projects cannot mint grants.
 const envProject={id:'environment-contract',goal:'配置本机环境',papers:[],cp:createWorkflow({experiment:null}).snapshot()};
 const stamp=new Date().toISOString(),fingerprint='d'.repeat(64);
 const envOrder={id:'ENV1',status:'awaiting_approval',fingerprint,purpose:'检查图像训练依赖',spec:{packages:['torch','torchvision','ultralytics'],torchChannel:'cu124'},createdAt:stamp,updatedAt:stamp};
 store.save({...envProject,environmentOrders:[envOrder]});
 const environment=await readBoard(envProject.id);
 assert.deepEqual(environment.environmentOrders,[envOrder]);assert.match(environment.lanes[1].label,/待科研负责人安排环境/);
 const rejected=await call('/api/run',{query:'?background=1',body:{...replay,id:envProject.id,serial:1,action:'provision_environment',op:'stale-env',first:{ref:'ENV1',fingerprint:'e'.repeat(64)}},expected:409});
 assert.equal(rejected.code,'stale_project');assert.equal(store.get(envProject.id).lastRun,undefined);
 const fake={...envOrder,status:'ready',authorization:{source:'resource_control',at:stamp,fingerprint}};
 const ignored=await call('/api/save',{body:{...envProject,serial:1,environmentOrders:[fake]}});
 assert.deepEqual(ignored.environmentOrders,[envOrder]);
 store.setGoal(envProject.id,{id:'synthetic-test-goal',state:'waiting',generation:1,objective:'整理样本核对清单',criterion:'交付逐项核对结果',completionMode:'text',note:'待岗回报',updatedAt:new Date().toISOString()});
 const restored=await call('/api/restore',{body:await call('/api/export',{query:'?id='+envProject.id})});
 assert.deepEqual((await readBoard(restored.id)).environmentOrders,[]);
 const importedGoal=await call('/api/goal',{query:'?id='+restored.id});
 assert.equal(importedGoal.state,'paused');assert.equal(importedGoal.criterion,'交付逐项核对结果');
 assert.notEqual(store.getGoal(restored.id).id,store.getGoal(envProject.id).id);
 assert.equal(store.getGoal(restored.id).completionMode,'text');
 const pending={...envOrder,id:'ENV2',spec:{packages:['torch'],torchChannel:'pypi',targetDevice:'cuda'}};
 const incomplete={...envOrder,id:'ENV3',spec:null,fingerprint:null,status:'blocked',receipt:{status:'blocked',stage:'planning',reason:'需要确定目标显卡'}};
 const planning={...incomplete,id:'ENV4',status:'planning',requested:{targetDevice:'cuda'},receipt:undefined};
 const stopped={...planning,id:'ENV5',status:'interrupted',receipt:{status:'interrupted',stage:'planning',reason:'拟案中断'}};
 store.save({...ignored,environmentOrders:[envOrder,pending,incomplete,stopped,planning]});
 const projected=await readBoard(envProject.id);
 const staged=projected.environmentOrders;
 assert.deepEqual(staged.at(-1).requested,{targetDevice:'cuda'});assert.equal(staged.at(-1).status,'planning');
 assert.match(projected.lanes[1].label,/拟定环境配置/);
 assert.equal(staged[3].receipt.status,'interrupted');assert.equal(staged[3].spec,null);
 const savedPlanning=await call('/api/project',{query:'?id='+envProject.id});
 assert.equal(savedPlanning.environmentOrders.at(-1).id,'ENV4');assert.equal(savedPlanning.environmentOrders.at(-1).fingerprint,null);
 assert.equal(staged[1].spec.targetDevice,'cuda');assert.equal(staged[1].spec.torchChannel,'pypi');
 assert.equal(staged[2].spec,null);assert.equal(staged[2].fingerprint,null);

 // If the workbench exited during installation, it keeps the authorized scope and requires an explicit same-order retry.
 const otherHome=await mkdtemp(join(tmpdir(),'yanxu-environment-recovery-'));
 let restart;
 try{
  restart=openProjectStore(otherHome);
  const running={...fake,status:'running'};
  const issued={kind:'delegation',ref:'X:delegation/old',origin:{from:'director',role:'resources',orderId:'old'},data:{title:'核对温控条件',status:'issued',evidenceRefs:[]}};
  const cp={...envProject.cp,archivedEvidence:{[issued.ref]:issued}};
  restart.save({...envProject,cp,environmentOrders:[running,{id:'ENV4',status:'planning',spec:null,requested:{targetDevice:'cuda'}}],lastRun:{op:'install',action:'provision_environment',state:'running'}});
  // A dead process may have committed its host job before it could write the answer.
  const interrupted={id:'job-conversation-recovery',goal:'测量算力预算',papers:[],
   cp:{...createWorkflow({experiment:null}).snapshot(),discussionLog:[{id:'Q1',question:'原方向推进',answer:'已记录'}]},
   lastRun:{op:'current-job-operation',action:'talk',state:'running',startedAt:stamp,pendingTurn:{id:'Q2',question:'仍按原方向，把这次实验接起来'}}};
  restart.save(interrupted);
  const before=paperState(interrupted);
  restart.queuePaperUpdate(interrupted.id,{before,after:before,status:{state:'finished'},
   report:{actor:'system',question:'后台论文回执',answer:'原始材料已保存',cited:[]}});
  restart.close();restart=null;restart=openProjectStore(otherHome);
  const afterCrash=restart.get(interrupted.id);
  assert.deepEqual(afterCrash.cp.discussionLog.map(t=>[t.id,t.question]),[
   ['Q1','原方向推进'],['Q2','仍按原方向，把这次实验接起来'],['Q3','后台论文回执']]);
  assert.equal(afterCrash.cp.discussionLog[1].operation,interrupted.lastRun.op);
  assert.equal(afterCrash.cp.discussionLog[1].outcome,'interrupted');
  assert.equal(afterCrash.lastRun.pendingTurn,undefined);
  restart.close();restart=null;restart=openProjectStore(otherHome);
  assert.equal(restart.get(interrupted.id).cp.discussionLog.length,3);
  const recovered=restart.get(envProject.id);
  assert.equal(recovered.environmentOrders[1].status,'interrupted');assert.equal(recovered.environmentOrders[1].requested.targetDevice,'cuda');assert(!recovered.environmentOrders[1].authorization);
  assert.equal(recovered.environmentOrders[0].status,'interrupted');assert.deepEqual(recovered.environmentOrders[0].authorization,fake.authorization);
  assert.equal(recovered.lastRun.state,'interrupted');
  assert.equal(recovered.cp.archivedEvidence[issued.ref].data.status,'interrupted');
  assert.equal(recovered.cp.archivedEvidence[issued.ref].data.title,issued.data.title);
 }finally{restart?.close();await rm(otherHome,{recursive:true,force:true});}
 const job=hostJobs.request({projectId:saved.id,role:'experiment',capability:'test.measure',manifest:{title:'本机检验'}});
 const query='?id='+saved.id+'&job='+job.id;
 assert.equal((await call('/api/jobs',{query:'?id='+saved.id}))[0].id,job.id);
 assert.deepEqual((await call('/api/jobs/detail',{query})).manifest,{title:'本机检验'});
 const ticket={projectId:saved.id,id:job.id,fingerprint:job.fingerprint};
 await call('/api/jobs/approve',{body:{...ticket,fingerprint:'f'.repeat(64)},expected:409});
 await call('/api/jobs/approve',{body:ticket});
 await call('/api/jobs/stop',{body:{id:job.id,projectId:saved.id,expectedAttempt:1}});
 async function untilJob(status){for(let i=0;i<200;i++){if(hostJobs.get(saved.id,job.id).status===status)return;await delay(15);}assert.fail(status);}
 await untilJob('stopped');unblock();
 await call('/api/jobs/retry',{body:{...ticket,expectedAttempt:1}});await untilJob('succeeded');
 const delivery=await call('/api/jobs/receipt',{query:query+'&attempt=2'});
 assert.deepEqual(delivery.receipt.result,{n:7});
 assert.deepEqual(delivery.materials.map(m=>m.kind),['text','image','video','pdf','markdown','table','file','grid']);
 const custom=delivery.materials.at(-1);
 assert.equal(custom.formatId,grid.id);assert.equal(custom.mediaType,grid.mediaType);
 // Uninstalling an adapter still leaves an identical, verified original and stable citations.
 const fallback=jobMaterials(delivery).at(-1);
 assert.equal(fallback.formatId,'file');assert.equal(fallback.id,custom.id);assert.equal(fallback.downloadUrl,custom.downloadUrl);
 assert.deepEqual((await call('/api/jobs/detail',{query})).materials,delivery.materials);
 assert.deepEqual((await call('/api/jobs/receipt',{query:query+'&attempt=1'})).materials,[]);
 for(const material of delivery.materials){
  assert.equal(material.projectId,saved.id);
  assert.equal(material.sourceRef,delivery.receiptRef);
  const url=new URL(material.downloadUrl,origin);
  assert.deepEqual(await call(url.pathname,{query:url.search}),files.get(material.name));
  url.searchParams.set('id',restored.id);
  assert.equal((await call(url.pathname,{query:url.search,expected:404})).code,'not_found');
 }
 const notices=await call('/api/jobs/updates',{query:'?id='+saved.id});
 assert.deepEqual(notices.map(n=>[n.id,n.attempt,n.status]),[[job.id,1,'stopped'],[job.id,2,'succeeded']]);
 assert.deepEqual(notices[1].values,[{name:'n',value:7}]);
 assert.equal(notices[1].receiptRef,delivery.receiptRef);assert.equal(notices[1].fileCount,files.size);
 assert.deepEqual(await call('/api/jobs/updates',{query:'?id='+saved.id}),notices);
 assert.deepEqual(await call('/api/jobs/updates',{query:'?id='+restored.id}),[]);
 // Follow a director's existing decision through to a delayed result. Two clients share one read of one attempt.
 const reviewProject={id:'return-to-conversation',goal:'原任务',papers:[],cp:createWorkflow({experiment:null}).snapshot()};
 const operation='review-operation';
 reviewProject.cp.discussionLog=[{id:'Q1',operation,question:'这轮测量的计数是多少？',answer:'实验主管已开始运行。'}];
 store.save(reviewProject);
 const directedRequest={projectId:reviewProject.id,origin:{turn:'Q1',operation},role:'experiment',capability:'test.measure',manifest:{title:'测量目标'}};
 const directed=hostJobs.request(directedRequest);
 const taskView=(id,turn,expected=200)=>call('/api/execution-task',{query:'?id='+id+'&turn='+turn,expected});
 assert.equal((await taskView(reviewProject.id,'Q1')).jobs[0].current.status,'awaiting_approval');
 assert.equal((await taskView(reviewProject.id,'Q1')).jobs[0].requestedHere,true);
 assert.deepEqual((await taskView(saved.id,'Q1')).jobs,[]);
 await taskView(reviewProject.id,'Q99',404);await taskView(reviewProject.id,'bad',400);
 hostJobs.approveWithDependencies({projectId:reviewProject.id,id:directed.id,fingerprint:directed.fingerprint,expectedAttempt:0,dependencies:[]},
  {actor:'director',reason:'执行测量',sourceTurn:'Q1',decidedInTurn:'Q1',operation,at:new Date().toISOString()});
 for(let i=0;i<100&&hostJobs.get(reviewProject.id,directed.id).status!=='succeeded';i++)await delay(15);
 const [beforeReading]=await call('/api/jobs/updates',{query:'?id='+reviewProject.id});
 assert(beforeReading.timing.queueMs>=0&&Number.isFinite(beforeReading.timing.queueMs));
 assert.equal(beforeReading.timing.dependencyWaitMs,0);
 assert(Number.isFinite(beforeReading.timing.executionMs));
 assert.equal(beforeReading.timing.firstVisibleAt,null);
 assert.equal(beforeReading.timing.reviewMs,null);
 const visibility={projectId:reviewProject.id,id:directed.id,attempt:1,operation};
 for(const wrong of [{operation:'different-turn'},{projectId:saved.id},{attempt:2}])
  await call('/api/jobs/visible',{body:{...visibility,...wrong},expected:404});
 const firstSeen=await Promise.all([1,2].map(()=>call('/api/jobs/visible',{body:visibility})));
 assert.deepEqual(firstSeen[0],firstSeen[1]);
 assert(Number.isFinite(Date.parse(firstSeen[0].firstVisibleAt)));
 const lateAnswer={cited:[],finishedAt:'2099-01-01T00:00:00.000Z'};
 assert(needsResultReading(lateAnswer,beforeReading),'a receipt completed before the answer was saved can still be unread');
 assert(!needsResultReading({...lateAnswer,cited:[beforeReading.receiptRef+'/file-1-digest/L1']},beforeReading));
 assert(!allowsResultDelivery({...lateAnswer,outcome:'interrupted'}));
 assert(allowsResultDelivery({...lateAnswer,outcome:'interrupted',interruption:'response_failed'}));
 const linked=await taskView(reviewProject.id,'Q1');
 assert.deepEqual(linked.jobs[0].receipts,[{attempt:1,status:'succeeded',ref:beforeReading.receiptRef}]);
 // Reusing an earlier spec does not make its old attempt evidence of a newly requested experiment.
 reviewProject.cp.discussionLog.push({id:'Q2',operation:'followup-read',question:'换个方向，还没有运行',answer:'核对规格'});
 store.save({...reviewProject,serial:store.serial(reviewProject.id)});
 assert.equal(hostJobs.request({...directedRequest,origin:{turn:'Q2',operation:'followup-read'}}).id,directed.id);
 const reused=await taskView(reviewProject.id,'Q2');
 assert.equal(reused.jobs[0].current.status,'succeeded');assert.deepEqual(reused.jobs[0].receipts,[]);
 assert.equal(beforeReading.operation,operation);assert.equal(beforeReading.decidedInTurn,'Q1');
 assert.equal(beforeReading.reviewState,undefined);
 assert.deepEqual(beforeReading.values,[{name:'n',value:7}]);
 const independent=hostJobs.request({projectId:reviewProject.id,role:'experiment',capability:'test.measure',manifest:{title:'手动重试'}});
 const recoveryTicket={projectId:reviewProject.id,id:independent.id,fingerprint:independent.fingerprint,expectedAttempt:0,dependencies:[]};
 hostJobs.approveWithDependencies(recoveryTicket,{actor:'director',operation,sourceTurn:'Q1',decidedInTurn:'Q1',reason:'原派单',at:new Date().toISOString()});
 for(let i=0;i<100&&hostJobs.get(recoveryTicket.projectId,recoveryTicket.id).status!=='failed';i++)await delay(15);
 hostJobs.retry({...recoveryTicket,expectedAttempt:1});
 for(let i=0;i<100&&hostJobs.get(recoveryTicket.projectId,recoveryTicket.id).status!=='succeeded';i++)await delay(15);
 const manual=hostJobs.conversationReceipts(recoveryTicket.projectId,recoveryTicket.id);
 assert.deepEqual(manual.map(x=>[x.source,x.operation]),[['director',operation],['researcher',undefined]]);
 let reads=0,deliveredText='本次记录的计数为 7。';
 const modelServer=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const input=JSON.parse(Buffer.concat(chunks)).messages.at(-1);
  assert.match(input.content,/这轮测量的计数是多少/);assert.match(input.content,/"value":7/);
  assert.doesNotMatch(input.content,/PRIVATE_TEST_ONLY|NESTED_TEST_ONLY|DO_NOT_FORWARD|:\s*9012\b|accessToken|password/);
  const {sourceRef}=JSON.parse(input.content).input;
  reads++;await delay(60);
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({interpretation:deliveredText,sourceRef})}}]}));
 });
 modelServer.listen(0,'127.0.0.1');await once(modelServer,'listening');
 try{
  const body={projectId:reviewProject.id,id:directed.id,attempt:1,operation,model:{base:'http://127.0.0.1:'+modelServer.address().port,model:'local-fixture',token:'local-test'}};
  assert.equal((await call('/api/jobs/interpret',{body:{...body,projectId:saved.id},expected:404})).code,'not_found');
  const results=await Promise.all([call('/api/jobs/interpret',{body}),call('/api/jobs/interpret',{body})]);
  assert(results.some(r=>r.reviewState==='reviewed'));assert.equal(reads,1);
  const read=(await call('/api/jobs/updates',{query:'?id='+reviewProject.id})).find(n=>n.id===directed.id);
  assert.equal(read.interpretation,'本次记录的计数为 7。');assert.equal(read.attempt,1);assert.equal(read.operation,operation);
  assert.deepEqual(await call('/api/jobs/interpret',{body:{...body,retry:true}}),read);
  assert.equal(reads,1);assert.equal(hostJobs.get(reviewProject.id,directed.id).attempt,1);
  assert.equal(read.timing.firstVisibleAt,firstSeen[0].firstVisibleAt);
  assert.equal(read.timing.receiptToVisibleMs,Date.parse(read.timing.firstVisibleAt)-Date.parse(read.finishedAt));
  assert.equal(read.timing.receiptToReviewStartMs,Date.parse(read.timing.reviewStartedAt)-Date.parse(read.finishedAt));
  assert.equal(read.timing.reviewMs,Date.parse(read.timing.reviewFinishedAt)-Date.parse(read.timing.reviewStartedAt));
  assert(Number.isFinite(read.timing.reviewMs)&&read.timing.reviewMs>=0);
  const inaccurate=hostJobs.request({projectId:reviewProject.id,role:'experiment',capability:'test.measure',manifest:{title:'局部观测'}});
  hostJobs.approveWithDependencies({...recoveryTicket,id:inaccurate.id,fingerprint:inaccurate.fingerprint},{actor:'director',operation,sourceTurn:'Q1',decidedInTurn:'Q1',reason:'复核另一次观测',at:new Date().toISOString()});
  for(let i=0;i<100&&hostJobs.get(recoveryTicket.projectId,inaccurate.id).status!=='succeeded';i++)await delay(15);
  deliveredText='本次计数为99999。';
  const missing=await call('/api/jobs/interpret',{body:{...body,id:inaccurate.id}});
  assert.equal(missing.reviewState,'unavailable');assert.equal(missing.interpretation,undefined);
  deliveredText='比基线提升7%。';
  const unpaired=await call('/api/jobs/interpret',{body:{...body,id:inaccurate.id,retry:true}});
  assert.equal(unpaired.reviewState,'unavailable');
  deliveredText='两个框的 IoU = 0.94。';
  const bounded=await call('/api/jobs/interpret',{body:{...body,id:inaccurate.id,retry:true}});
  assert.doesNotMatch(bounded.interpretation||'',/0\.94/);assert.match(bounded.interpretation||'',/待核/);
  assert.equal(reads,4);
  const paused=store.get(reviewProject.id);
  paused.cp.researchDirection={direction:'暂停补读',mode:'paused',limits:'',sourceTurn:'Q2',operation:'pause-reading'};
  store.save(paused);
  assert.equal((await call('/api/jobs/interpret',{body,expected:403})).code,'forbidden');
  const stopped=store.get(reviewProject.id);delete stopped.cp.researchDirection;
  stopped.cp.discussionLog[0].outcome='interrupted';store.save(stopped);
  assert.equal((await call('/api/jobs/interpret',{body,expected:403})).code,'forbidden');
  assert.equal(reads,4);
  assert.equal((await call('/api/jobs/updates',{query:'?id='+reviewProject.id})).find(n=>n.id===directed.id).interpretationScope,'receipt_fields');


 }finally{await new Promise(resolve=>modelServer.close(resolve));}

 assert.equal((await readBoard(saved.id)).lanes.find(lane=>lane.role==='experiment').label,'作业已完成');
 assert.equal((await call('/api/jobs/artifact',{query:query+'&attempt=2&name=n.txt'})).toString(),'7');
 assert.equal((await call('/api/jobs/detail',{query:'?id='+restored.id+'&job='+job.id,expected:404})).code,'not_found');
 for(const [route,methods] of Object.entries(contract.paths)){
  const path=route.includes('{hash}')?originalPath:route;
  const res=await fetch(origin+path,{method:'PUT'});
  assert.equal(res.status,405,path);
  assert.equal(res.headers.get('Allow'),Object.keys(methods).map(method=>method.toUpperCase()).join(', '));
  const error=await res.json();
  check(contract.components.schemas.Error,error);
  assert.equal(error.code,'method_not_allowed');
  for(const [method,operation] of Object.entries(methods)){
   if(!operation.requestBody)continue;
   const mismatch=await fetch(origin+path,{method:method.toUpperCase(),body:'incorrect media'});
   assert.equal(mismatch.status,415,path);
   assert.equal((await mismatch.json()).code,'unsupported_media');
  }
 }
 assert.equal(touched.size,Object.values(contract.paths).reduce((count,methods)=>count+Object.keys(methods).length,0));
 console.log('通过 · 工作台公开 API 的请求、响应、二进制传输、异步回执、方法和媒体类型与 OpenAPI 契约一致。');
}finally{
 runs.shutdown();unblock();await hostJobs.close();await new Promise(resolve=>server.close(resolve));store.close();await rm(home,{recursive:true,force:true});
}
