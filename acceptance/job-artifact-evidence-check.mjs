// Exercise real Python output through all three role endpoints, then reopen a portable citation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chmod,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {backup,unpack} from '../app/opencode/backup.mjs';
import {createExperimentCatalog} from '../app/opencode/experiment-catalog.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {reviewMandateOutcome} from '../app/opencode/background-delegations.mjs';
import {workbenchLibrary} from '../app/opencode/workbench-library.mjs';
import {publishKnowledge,searchLibrary,reviseReading} from '../app/storage/shared-knowledge.mjs';
import {openHostJobs} from '../app/opencode/host-jobs.mjs';
import {projectTools} from '../app/opencode/research.mjs';
import {createScientificPythonJob} from '../app/opencode/scientific-python-job.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {roles} from '../app/workflow/roles.mjs';
import {concurrentPaperSource,sampleKnowledge} from './reader-fixture.mjs';
import {readResearchDetail} from '../app/workflow/discuss.mjs';
import {reviewDirectorAnswer} from '../app/workflow/discussion-facts.mjs';

const home=await mkdtemp(join(tmpdir(),'yanxu-artifact-'));
process.env.YANXU_LIBRARY_DIR=join(home,'library');
const project={id:'artifact-review',goal:'逐行核对实验',papers:[],cp:createWorkflow({experiment:null}).snapshot()};
const pythonHost={getProject:()=>project};
const hostJobs=openHostJobs({home,adapters:[
  createScientificPythonJob(pythonHost),createScientificPythonJob(pythonHost,{diagnostic:true})
]});
const routes={};
const server=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  await routes[req.url.slice(1)].serve(req,res,JSON.parse(Buffer.concat(chunks)));
});
async function rpc(role,method,params){
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/'+role,{
    method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})
  });
  return response.json();
}
async function call(role,name,args){
  const {error,result}=await rpc(role,'tools/call',{name,arguments:args});
  if(error||result.isError)throw Error(error?.message||result.content[0].text);
  return JSON.parse(result.content[0].text);
}

async function checkNumericEvidence(context,locator){
  const question='核对同一对象的延时和不同条件下的观测';
  const study={...project,cp:createWorkflow({experiment:null}).snapshot(),
    lastRun:{action:'talk',state:'running',op:'check-numbers',pendingTurn:{id:'Q1',question}}};
  routes.numbers=projectTools({...context,project:study,question});
  const run=(name,args)=>call('numbers',name,args);
  const page=async(range={},name='precision.json')=>(await run('read_job_artifact',{...locator,name,...range})).evidence;
  const requirements=[0.25,9007199254740992,0].map(key=>({
    text:'核对条件 '+key,kind:'experiment',coverage:{field:'key',values:[key],observation:'score'}
  }));
  await run('record_direction',{direction:question,mode:'proceed',requirements:[...requirements,'同一对象的延时差']});
  const review=(item,extra)=>run('review_direction_requirement',{revision:1,item,status:'supported',finding:'逐项复核',...extra});
  const original=await page({limit:50}),csv=await page({},'precision.csv');
  for(const {ref} of [original,csv]){
    for(const [index,item] of [1,2,3,3,3].entries()){
      const row=ref===csv.ref?'L'+(index+2):'/scores/'+index;
      await assert.rejects(review(item,{rows:[{ref,row}]}),/有限数值/);
    }
  }
  assert.equal(study.cp.requirementReviews?.length||0,0);
  const at=(index,page=original)=>({ref:page.ref,row:'/rows/'+index});
  const pair=(left,right,operation='numeric_difference')=>run('measure_artifact_pair',{operation,left,right});
  await assert.rejects(pair(at(0),at(1)),/原始精度/);
  await assert.rejects(pair(at(2),at(4)),/不一致/);
  await assert.rejects(pair(at(2),at(5)),/原始精度/);
  await assert.rejects(pair(at(2),at(5),'xyxy_iou'),/xyxy/);
  const header=await page({limit:1}),left=await page({startLine:6,limit:1}),right=await page({startLine:7,limit:1});
  assert.equal(header.data.body,'{');
  await assert.rejects(pair(at(2,header),at(3,header)),/完整记录/);
  await assert.rejects(pair(at(2,left),at(3,left)),/完整记录/);
  await assert.rejects(pair(at(2,await page({startLine:6,offset:1,limit:1})),at(3,right)),/完整记录/);
  assert(!Object.values(study.cp.archivedEvidence).some(entry=>entry.kind==='measurement'));
  const answer=reviewDirectorAnswer({answer:'差值为 -6 ms。 ['+original.ref+']',cited:[original.ref],
    checkpoint:study.cp,read:ref=>readResearchDetail(study.cp,ref)});
  assert.match(answer,/对象差值待核/);
  const change=await pair(at(2,left),at(3,right));
  assert.equal(change.data.display,'-6.000');
  assert.equal(change.data.left.object,'9007199254740993');
  const refs=[change.data.left.evidenceRef,change.data.right.evidenceRef];
  assert.deepEqual(await run('read_evidence',{refs}),[left,right]);
  assert.match(left.data.body,/"value":17/);assert.match(right.data.body,/"value":11/);
  assert.equal((await review(4,{refs:[change.ref]})).status,'supported');
}

async function checkOpenArchive(actual,name){
  const store=openProjectStore(home);
  try{
    store.save({...project,cp:createWorkflow({experiment:null}).snapshot()});
    let rawReads=0,readingReads=0;
    const experimentCatalog=createExperimentCatalog({
      store:{...store,list(){assert.fail('索引查询不应展开全部项目');},get(){assert.fail('目录查询不应读取整份项目');},
        readingReceipts(id){readingReads++;return store.readingReceipts(id);}},
      hostJobs:{...hostJobs,readReceipt(...args){rawReads++;return hostJobs.readReceipt(...args);}}
    });
    const receiver={id:'reader',goal:'另一项研究',papers:[],cp:createWorkflow({experiment:null}).snapshot()};
    routes.archive=projectTools({project:receiver,home,hostJobs,experimentCatalog,onDemand:true,save(){},note(){},signal:new AbortController().signal});
    const lookup=query=>call('archive','lookup',{query});
    const nameOfTool='read_archived_experiment';
    const available=(await rpc('archive','tools/list',{})).result.tools.map(item=>item.name);
    const deferred=!available.includes(nameOfTool);
    if(deferred)assert.deepEqual((await call('archive','describe_tool',{name:nameOfTool})).inputSchema.required,['run','experiment']);
    const read=({run,experiment},fields)=>{
      const args={run,experiment,...fields};
      return deferred?call('archive','use_tool',{name:nameOfTool,args}):call('archive',nameOfTool,args);
    };
    const first=await lookup('');
    assert.equal(first.papers.length,0);
    assert.equal(rawReads,0,'浏览目录不应取回原始回执');
    assert.equal(first.experiments.length,1,'环境诊断不应变成独立实验');
    const [record]=first.experiments;
    assert.equal(record.status,'succeeded');assert.equal(record.review,'unreviewed');
    const detail=await read(record);
    assert.equal(detail.evidence.ref,actual.receiptRef);
    assert.equal(rawReads,1);
    assert.equal(detail.evidence.data.receipt.resultTruncated,true);
    assert(detail.available.includes(name));
    const raw=await read(record,{ref:name,startLine:3,limit:1});
    assert.equal(raw.evidence.data.body,'2');
    assert(routes.archive.supplied.has(raw.evidence.ref));
    const [reread,source]=await call('archive','read_evidence',{refs:[raw.evidence.ref,detail.evidence.ref],fullResult:true});
    assert.deepEqual(reread,raw.evidence);assert.equal(source.data.receipt.result.sweep.length,201);
    await assert.rejects(read(record,{ref:'local-only.log'}),/不属于/);
    await assert.rejects(read({...record,run:receiver.id}),/找不到/);
    const paper={id:'calibration',title:'偏差方向',url:'sample',coverage:'摘要',abstract:'样例'};
    const item={id:paper.id,revision:1};
    publishKnowledge({runId:'paper',database:{orders:[{id:'K1',status:'accepted',sourceRefs:[paper],report:{materials:[item]}}],
      experiments:[],knowledge:[{...item,title:paper.title,source:paper.url,scopes:{abstract_paraphrase:{body:paper.abstract}}}]}},'paper');
    const [{ref}]=searchLibrary(paper.title);
    const edited=reviseReading(ref,{claim:'已核对',limit:'样例材料',reason:'版本测试',scopes:['abstract_paraphrase']});
    const failedManifest={title:'故障测量',environmentRef:'system',code:'raise RuntimeError("synthetic_failure")',input:{},outputs:[],timeoutSeconds:10};
    const draft=(letter,manifest,requestedRefs=[])=>{
      const draftRef='X:delegation/'+letter.repeat(64),origin={operation:'dispatch-'+letter,turn:'Q1'};
      const job=hostJobs.request({projectId:project.id,role:'experiment',capability:'python.experiment',draftRef,origin,manifest});
      hostJobs.approveWithDependencies({projectId:project.id,id:job.id,fingerprint:job.fingerprint,expectedAttempt:job.attempt,dependencies:[]},
        {actor:'director',operation:origin.operation,sourceTurn:origin.turn,draftRef,reason:'核对本次输入'});
      store.delegations.issue(project.id,[{ref:draftRef,kind:'delegation',origin:{projectId:project.id,workType:'scientific_draft',
        execution:'background',task:origin,mandate:{goal:'校验样例'},requestedRefs},
        data:{title:'第 '+letter+' 个问题',status:'returned',stage:'approved',jobId:job.id}}]);
      return {draftRef,job};
    };
    const {draftRef,job}=draft('a',failedManifest,['X:library/'+ref+'/abstract_paraphrase']);
    const review=(mandateRef,receiptRef,state)=>reviewMandateOutcome({project:store.get(project.id),ledger:store.delegations,hostJobs,op:'judge'},
      {mandateRef,receiptRef,state,finding:state==='accepted'?'已核对':'原始观测缺失'});
    for(let i=0;i<300&&!hostJobs.get(project.id,job.id).receiptRef;i++)await wait(40);
    const failure=hostJobs.get(project.id,job.id);
    assert.equal(failure.status,'failed');
    review(draftRef,failure.receiptRef,'needs_work');
    const linked=await lookup(paper.title);
    assert.deepEqual(linked.papers.map(p=>p.ref),[edited]);
    assert.equal(linked.experiments.length,1);
    assert.equal(linked.experiments[0].match,'linked-paper');
    const report=await read(linked.experiments[0]);
    assert.equal(report.review,'needs_work');assert.equal(report.status,'failed');
    assert.equal(report.sourceRef,draftRef);assert.equal(report.evidence.ref,failure.receiptRef);
    assert.deepEqual(report.papers,[ref],'勘误显示后仍须保留实验当时的版本');
    const wiki=workbenchLibrary({ref:edited,store,home,hostJobs});
    assert.deepEqual(wiki.experiments.map(e=>e.receiptRef),[failure.receiptRef]);
    const b=draft('b',actual.manifest),c=draft('c',actual.manifest);
    assert.equal(b.job.id,actual.id);assert.equal(c.job.id,actual.id);
    review(b.draftRef,actual.receiptRef,'accepted');
    review(c.draftRef,actual.receiptRef,'needs_work');
    const historical=await read(record);
    assert.equal(historical.evidence.ref,actual.receiptRef);
    assert.equal(historical.review,'unreviewed','后来复用实测不能改变原始地址的验收状态');
    const own=(await lookup('校验样例')).experiments;
    assert.equal(own.length,3);
    const answers=await Promise.all(own.map(row=>read(row)));
    assert.equal(answers.find(row=>row.sourceRef===b.draftRef).review,'accepted');
    assert.equal(answers.find(row=>row.sourceRef===c.draftRef).review,'needs_work');
    assert.equal(answers.find(row=>row.sourceRef===draftRef).review,'needs_work');
    // The director commissions two questions about the same measurement before K1 accepts the reading.
    assert.equal(readingReads,0,'没有精读稿引用时不必读取知识单目录');
    const owner=store.get(project.id),sourceFixture=concurrentPaperSource();
    try{
      const key='W111',title='待登记的校准读本';
      owner.cp.paperCandidates=[{id:key,title,source:'OpenAlex',url:'https://openreview.net/forum?id=calibration',
        pdf:'https://openreview.net/pdf?id=calibration',abstract:'Index.'}];
      routes.reader=projectTools({project:owner,home,hostJobs,signal:new AbortController().signal,question:'核对研究依据',
        save(){store.save(owner);},note(){},invoke:async({task,input})=>{
          if(task===roles.director.closeRead){
            const note={...input,claim:'提供观测结果',limit:'只限该测试'};
            return {data:{id:key,claim:note.claim,limit:note.limit,...sampleKnowledge(note)},model:'test',usage:{}};
          }
          assert.equal(task,roles.knowledge.catalogHandoff);
          return {data:{entries:[{id:key,kind:'实验',tags:['合成记录']}]}};
        }});
      const reading=await call('reader','read_paper',{key});
      assert.equal(reading.registration.status,'queued');
      const cited=reading.evidence[0].ref;
      const target=draft('d',actual.manifest,[cited]);
      const foreignRun='8896532c-6bcd-401a-b238-f1b6ea6fd90a';
      const unrelated=draft('e',actual.manifest,[cited.replace(reading.registration.runId,foreignRun),
        cited.slice(0,cited.lastIndexOf('/'))+'/missing',cited.replace('/'+key+'/','/other/')]);
      for(const step of [target,unrelated])review(step.draftRef,actual.receiptRef,'accepted');
      const byQuestion=async question=>(await lookup(question)).experiments.find(row=>row.question===question);
      const pending=await byQuestion('第 d 个问题');
      assert.deepEqual((await read(pending)).papers,[],'待登记读本暂不作为共享库版次');
      const [done]=await routes.reader.runBatch();
      assert.equal(done.status,'full',done.error);
      const [{ref:fixed}]=searchLibrary(title);
      // Even the same paper and source in a second project cannot supply this project's reading identity.
      const twin={...structuredClone(owner.cp.readingRuns[0]),runId:foreignRun};
      store.persistProject({id:'elsewhere',goal:'另一研究',papers:owner.papers,
        cp:{...createWorkflow({experiment:null}).snapshot(),readingRuns:[twin]}});
      const twinEdition=searchLibrary(title).find(p=>p.ref!==fixed).ref;
      const priorReads=readingReads;
      const linkedAfter=(await lookup(title)).experiments;
      assert.equal(readingReads-priorReads,1,'同一目录页的多次引用共用一个项目的知识单目录');
      assert.deepEqual(linkedAfter,[{...pending,match:'linked-paper'}]);
      const after=await read(pending);
      assert.deepEqual(after.papers,[fixed]);
      assert.equal(after.review,'accepted');assert.equal(after.receiptRef,actual.receiptRef);
      assert.deepEqual((await read(await byQuestion('第 e 个问题'))).papers,[]);
      const detail=ref=>workbenchLibrary({ref,store,home,hostJobs}).experiments;
      assert.deepEqual(detail(twinEdition),[]);
      assert.deepEqual(detail(fixed).map(row=>row.sourceRef),[target.draftRef]);
      const correction=reviseReading(fixed,{claim:'调整校准解释',limit:'只限该测试',reason:'复核解释',scopes:['passage_001']});
      assert.deepEqual(detail(correction).map(row=>row.evidenceEdition),[fixed]);
      assert.deepEqual((await read(pending)).papers,[fixed]);
    }finally{sourceFixture.restore();}
  }finally{store.close();}
}
try{
  const context={project,home,hostJobs,save(){},note(){},signal:new AbortController().signal};
  const director=projectTools(context);
  Object.assign(routes,{director,experiment:director.experimentServer,resources:director.resourceServer,
    unrelated:projectTools({...context,project:{...project,id:'other-project'}})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const diagnostic={
    title:'实测本机可用的 SQLite 实现',environmentRef:'system',timeoutSeconds:15,
    code:"import json, sqlite3\nfrom pathlib import Path\nwith sqlite3.connect(':memory:') as db:\n    value=db.execute('SELECT sqlite_version()').fetchone()[0]\nPath('probe.log').write_text(value)\nPath('result.json').write_text(json.dumps({'sqlite':value,'generatedFiles':['probe.log']}))"
  };
  for(const [role,name] of [['experiment','submit_python_job'],['resources','submit_python_diagnostic']]){
    const {result}=await rpc(role,'tools/list',{});
    const {outputs}=result.tools.find(tool=>tool.name===name).inputSchema.properties;
    assert.equal(outputs.maxItems,16);assert.equal(outputs.items.maxLength,100);
    const cases=[
      [Array.from({length:17},(_,i)=>i+'.csv'),'outputs','maxItems',16],
      [['result.json'],'outputs.0','description',/result\.json/],
      [['group.tsv','GROUP.tsv'],'outputs','description',/不区分大小写/]
    ];
    for(const [files,path,hint,expected] of cases){
      const outcome=await rpc(role,'tools/call',{name,arguments:{...diagnostic,outputs:files}});
      assert.equal(outcome.result.isError,true);
      const issue=JSON.parse(outcome.result.content[0].text);
      assert.equal(issue.execution,'not_started');assert.equal(issue.issues[0].path,path);
      const actual=issue.issues[0].expected[hint];
      if(expected instanceof RegExp)assert.match(actual,expected);else assert.equal(actual,expected);
    }
  }
  assert.deepEqual(hostJobs.list(project.id),[]);
  // A wide data check and a second role's narrower check share one pending order and its verified output.
  const samples=[3,6,9],digest=createHash('sha256').update(JSON.stringify(samples)).digest('hex');
  const probe={title:'核对样本是否可读',environmentRef:'system',input:samples,timeoutSeconds:15,
    code:`from pathlib import Path
import json,hashlib
rows=json.loads(Path('input.json').read_text())
snapshot=hashlib.sha256(json.dumps(rows,separators=(',',':')).encode()).hexdigest()
report={'snapshot':snapshot,'checks':{'readable':len(rows)==3,'positive':all(i>0 for i in rows),'extra':False}}
Path('result.json').write_text(json.dumps({'preflight':report}))`,
    preflight:{snapshot:digest,checks:['readable','positive','extra']}};
  const broad=await call('resources','submit_preflight',probe);
  const narrow={...probe,title:'实验岗检查能否读取',preflight:{snapshot:digest,checks:['readable']}};
  const pending=await call('experiment','submit_preflight',narrow);
  assert.equal(pending.id,broad.id);assert.equal(pending.reusedCheck,true);
  assert.equal(hostJobs.list(project.id).length,1);
  const pendingProbe=hostJobs.get(project.id,broad.id);
  hostJobs.approve({id:pendingProbe.id,projectId:project.id,fingerprint:pendingProbe.fingerprint});
  for(let i=0;i<200&&hostJobs.get(project.id,broad.id).status!=='succeeded';i++)await wait(15);
  assert.equal(hostJobs.get(project.id,broad.id).status,'succeeded');
  const reuse=await call('experiment','submit_preflight',narrow);
  assert.equal(reuse.id,broad.id);assert.deepEqual(reuse.confirmed,['positive','readable']);
  const filter={preflight:{...narrow.preflight,environmentRef:'system'}};
  const found=(await call('director','list_host_jobs',filter)).matches;
  assert.equal(found.length,1);assert.equal(found[0].receiptRef,reuse.receiptRef);assert(!found[0].confirmed.includes('extra'));
  assert.deepEqual((await call('unrelated','list_host_jobs',filter)).matches,[]);
  const missing=await call('experiment','submit_preflight',{...narrow,preflight:{snapshot:digest,checks:['extra']}});
  assert.notEqual(missing.id,broad.id);
  const different=await call('resources','submit_preflight',{...narrow,input:[0],title:'新输入'});
  assert.notEqual(different.id,broad.id);
  const extraFile=await call('resources','submit_preflight',{...narrow,outputs:['new.csv']});
  assert.notEqual(extraFile.id,broad.id);
  const revisedCode={...narrow,code:narrow.code+'\n# revised protocol'};
  assert.notEqual((await call('experiment','submit_preflight',revisedCode)).id,broad.id);
  const versioned={...narrow,preflight:{...narrow.preflight,protocol:'data-read/v1'}};
  const registered=await call('resources','submit_preflight',versioned);
  assert.notEqual(registered.id,broad.id);
  assert.equal((await call('experiment','submit_preflight',{...versioned,code:revisedCode.code})).id,registered.id);
  assert.notEqual((await call('experiment','submit_preflight',{...versioned,preflight:{...versioned.preflight,protocol:'data-read/v2'}})).id,registered.id);
  const replay={...narrow,preflight:{...narrow.preflight,repeatOf:{id:broad.id,attempt:1}}};
  const retest=await call('experiment','submit_preflight',replay);
  assert.notEqual(retest.id,broad.id);assert.equal(retest.owner,'resources');assert.equal(retest.status,'awaiting_approval');
  assert.equal((await call('experiment','submit_preflight',replay)).id,retest.id);
  const submitted=await call('resources','submit_python_diagnostic',diagnostic);
  assert.equal(submitted.owner,'resources');assert.equal(submitted.status,'awaiting_approval');
  await assert.rejects(call('experiment','request_host_job',{capability:'python.diagnostic',manifest:diagnostic}));
  const ticket=hostJobs.get(project.id,submitted.id);
  hostJobs.approve({projectId:project.id,id:ticket.id,fingerprint:ticket.fingerprint});
  const diagnosticDeadline=Date.now()+20000;
  while(!hostJobs.get(project.id,ticket.id).receiptRef&&Date.now()<diagnosticDeadline)await wait(50);
  const checked=await call('resources','read_host_job',{id:ticket.id,attempt:1});
  assert.equal(checked.receipt.executor,'python.diagnostic');
  assert.equal(checked.execution.environmentRef,'system');
  assert.deepEqual(checked.delivery,{declaredCount:0,publishedCount:0,reportedGeneratedCount:1});
  assert.match(checked.receipt.result.sqlite,/^3\./);
  assert(!director.supplied.has(checked.receiptRef));
  const outputs=['样本.csv','复件.csv','long.txt','empty.txt','binary.bin','control.bin','paired.json',
    'summary.csv','duplicate.csv','ragged.csv','malformed.csv','checks.CSV','scores.json','precision.json','precision.csv'];
  const code=String.raw`
from pathlib import Path
for name in ['样本.csv','复件.csv']:
    Path(name).write_bytes(b'value\r\n1\r\n2\r\n9\r\n')
Path('long.txt').write_bytes(('a'*5999+'😀Z\nlast').encode('utf-8'))
Path('empty.txt').write_bytes(b'')
Path('binary.bin').write_bytes(b'\xff\x01')
Path('control.bin').write_bytes(b'\x00')
Path('summary.csv').write_bytes(('\ufeffsigma_ratio,gap_pp,note,other\r\n'
    '0,0,"a, ""quote""\r\ncontinued",10\r\n'
    '2.5e-1,-1.2E+1,b,23\r\n.5,+2.5,c,35\r\n'
    '0,,blank,5\r\n0,NaN,nonfinite,8\r\n0,0x10,hex,3\r\n'
    '0,1e999,overflow,9\r\n0,1e-999,underflow,9\r\n0.250000000000000001,1,round,9\r\n0,4,'+'x'*6100+',0').encode('utf-8'))
Path('duplicate.csv').write_bytes(b'sigma_ratio,gap_pp,gap_pp\n0,1,2')
Path('ragged.csv').write_bytes(b'sigma_ratio,gap_pp\n0,1,2')
Path('malformed.csv').write_bytes(b'sigma_ratio,gap_pp\n0,"1')
Path('checks.CSV').write_bytes(b'site,pass\r001,False\rB,true')
Path('scores.json').write_bytes(b'[\n{"sigma_ratio": 0, "gap_pp": 9},\n{"sigma_ratio": 0.25, "gap_pp": 1}\n]')
scores=['0.250000000000000001,1','9007199254740993,1','0,1e-999','0,0.250000000000000001','0,9007199254740993']
Path('precision.csv').write_text('key,score\n'+'\n'.join(scores))
Path('precision.json').write_text('''{
"sampleId":0,"settingId":"fixed","coordinateSpace":"pixel","metric":"latency","unit":"ms",
"rows":[
{"sampleId":9007199254740992,"id":"A","variant":"before","value":17},
{"sampleId":9007199254740993,"id":"A","variant":"after","value":11},
{"id":"9007199254740993","variant":0,"value":17,"xyxy":[0,0,8,8]},
{"id":"9007199254740993","variant":1,"value":11},
{"id":"9007199254740993","variant":1,"value":11,"sampleId":"0"},
{"id":"9007199254740993","variant":1,"value":1e-999,"xyxy":[1e-999,0,12,8]}
],"scores":['''+','.join('{"key":'+s.replace(',',',"score":')+'}' for s in scores)+']}')
import json
Path('result.json').write_text(json.dumps({'mean':4,'generatedFileCount':8,'cpu':{'rows':list(range(140))},'gpu':{'error':'cuBLASLt DLL missing','times':[]},'sweep':[{'value':i} for i in range(201)]}),encoding='utf-8')
Path('local-only.log').write_text('local observation')
import json
Path('paired.json').write_text(json.dumps({'sampleId':'case-A','settingId':'fixed','coordinateSpace':'pixel','metric':'latency','unit':'ms','observations':[{'seed':1,'score':0},{'seed':1,'score':12},{'seed':2,'score':14},{'seed':3,'score':16},{'seed':'3','score':22},{'seed':3}],'rows':[
 {'id':'T1','xyxy':[0,0,8,8]}, {'id':'B1','xyxy':[4,0,12,8]}, {'id':'T2','xyxy':[20,20,24,24]},
 {'id':'sample-a','variant':'before','value':17}, {'id':'sample-a','variant':'after','value':11}
]}),encoding='utf-8')
`;
  const job=hostJobs.request({projectId:project.id,capability:'python.experiment',role:'experiment',
    manifest:{title:'验证原始分布',environmentRef:'system',code,input:{},outputs,timeoutSeconds:20}});
  hostJobs.approve({projectId:project.id,id:job.id,fingerprint:job.fingerprint,expectedAttempt:0});
  const deadline=Date.now()+30000;
  let actual;
  do{
    actual=hostJobs.get(project.id,job.id);
    if(actual.receiptRef)break;
    await wait(30);
  }while(Date.now()<deadline);
  assert.equal(actual.status,'succeeded',JSON.stringify(actual.receipt));
  const locator={id:actual.id,attempt:actual.attempt};
  const name='样本.csv';
  const page=(role,extra={})=>call(role,'read_job_artifact',{...locator,name,...extra});
  const receipt=await call('director','read_host_job',locator);
  assert.equal(receipt.receipt.resultTruncated,true);
  assert.equal(receipt.receipt.result,undefined);
  assert.deepEqual(receipt.receipt.resultOverview.issues,[{path:'gpu.error',message:'cuBLASLt DLL missing'}]);
  assert(receipt.receipt.resultOverview.series.some(row=>row.path==='sweep'&&row.count===201));
  const original=await call('director','read_host_job',{...locator,fullResult:true});
  assert.equal(original.receipt.result.sweep.length,201);
  const [evidenceView]=await call('director','read_evidence',{refs:[receipt.receiptRef]});
  assert.deepEqual(evidenceView.data.receipt.resultOverview,receipt.receipt.resultOverview);
  assert.equal(receipt.execution.environmentRef,'system');assert.match(receipt.execution.binarySha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(receipt.delivery,{declaredCount:outputs.length,publishedCount:outputs.length,reportedGeneratedCount:8});
  const posted=hostJobs.conversationReceipts(project.id,actual.id,actual.attempt)[0];
  assert.deepEqual(posted.resultOverview.issues,receipt.receipt.resultOverview.issues);
  assert(posted.artifactNames.includes(name));
  assert.deepEqual(posted.delivery,receipt.delivery);assert.deepEqual(posted.execution,receipt.execution);
  const slice=await page('experiment',{startLine:3,limit:1});
  assert.equal(slice.evidence.data.body,'2');
  assert.deepEqual(slice.next,{startLine:4,offset:0});
  const origin=slice.evidence.origin;
  assert.equal(origin.sha256,receipt.receipt.artifacts.find(item=>item.name===name).sha256);
  assert.equal(origin.sourceRef,receipt.receiptRef);
  assert.equal(origin.startLine,3);assert.equal(origin.endLine,3);
  assert(director.experimentServer.supplied.has(slice.evidence.ref));
  assert(!director.supplied.has(slice.evidence.ref));
  assert(!director.resourceServer.supplied.has(slice.evidence.ref));
  const last=await page('resources',slice.next);
  assert.equal(last.evidence.data.body,'9');assert.equal(last.next,null);
  assert(director.resourceServer.supplied.has(last.evidence.ref));
  assert(!director.experimentServer.supplied.has(last.evidence.ref));
  assert(!director.supplied.has(last.evidence.ref));
  const [reread]=await call('director','read_evidence',{refs:[last.evidence.ref]});
  assert.equal(reread.data.body,'9');assert(director.supplied.has(last.evidence.ref));
  assert(!director.supplied.has(slice.evidence.ref));
  const copy=await page('director',{name:'复件.csv',...slice.next});
  assert.notEqual(copy.evidence.ref,last.evidence.ref);
  const source=(await page('director',{name:'paired.json'})).evidence.ref;
  const measure=(operation,left,right)=>call('director','measure_artifact_pair',{operation,left:{ref:source,row:'/rows/'+left},right:{ref:source,row:'/rows/'+right},precision:3});
  const geom=await measure('xyxy_iou',0,1),separate=await measure('xyxy_iou',2,1),change=await measure('numeric_difference',3,4);
  assert.equal(geom.data.display,'0.333');assert.equal(separate.data.display,'0.000');assert.equal(change.data.display,'-6.000');
  assert.equal(geom.data.left.source,geom.data.right.source);assert.notEqual(geom.data.left.row,geom.data.right.row);
  await assert.rejects(measure('xyxy_iou',0,7),/行位置/);
  await assert.rejects(measure('numeric_difference',0,3),/同一对象/);
  const review=(text,refs)=>reviewDirectorAnswer({answer:text,cited:refs,checkpoint:project.cp,read:ref=>readResearchDetail(project.cp,ref)});
  const fixed=review('T2 与 B1 高度重叠，IoU 为 0.983。 ['+geom.ref+']',[geom.ref]);
  assert.match(fixed,/case-A 的 T1 与 B1.*0\.333/);assert.doesNotMatch(fixed,/T2|0\.983/);
  const unsupported=review('框高度重叠，微调新增了假阳性，置信度校准变差。 ['+source+']',[source]);
  assert.match(unsupported,/重叠待核/);assert.match(unsupported,/假阳性是否新增待核/);assert.match(unsupported,/总体校准变化待核/);
  const corrected=review('差值为 999 ms。 ['+change.ref+']',[change.ref]);
  assert.match(corrected,/-6\.000 ms/);assert.doesNotMatch(corrected.replaceAll('['+change.ref+']',''),/999/);
  const table=review('| 对象 | IoU | 来源 |\n| --- | --- | --- |\n| T2 | 0.983 | ['+source+'] |',[source]);
  assert.match(table,/对象间重叠待核/);assert.doesNotMatch(table,/0\.983/);
  const full=await page('director');
  assert.equal(full.evidence.data.body,'value\r\n1\r\n2\r\n9');
  const long=await page('experiment',{name:'long.txt'});
  assert.equal(long.evidence.data.body,'a'.repeat(5999));
  assert.deepEqual(long.next,{startLine:1,offset:5999});
  const tail=await page('experiment',{name:'long.txt',...long.next});
  assert.equal(tail.evidence.data.body,'😀Z\nlast');assert.equal(tail.next,null);
  const empty=await page('resources',{name:'empty.txt'});
  assert.equal(empty.evidence.data.body,'');assert.equal(empty.next,null);
  for(const invalid of [{startLine:5},{name:'long.txt',offset:6000},{name:'binary.bin'},{name:'control.bin'},
    {name:'../样本.csv'},{attempt:2},{limit:51}])await assert.rejects(page('director',invalid));
  await assert.rejects(page('unrelated'));
  // Keep the experiment engine waiting while resource and experiment workers use real role tools.
  await call('director','read_evidence',{refs:[receipt.receiptRef]});
  const savedReceipt=project.cp.archivedEvidence[receipt.receiptRef];
  assert.equal(savedReceipt.data.title,actual.title);
  savedReceipt.data.title=actual.id; // Older archives used the job ID as the title.
  project.cp.phase='role_hold';
  project.cp.handoff={outcome:'blocked',role:'experiment',nextOwner:'resources',task:'report',
    resumePhase:'report',reason:'核对测量来源',nextAction:'回读工单',evidence:[receipt.receiptRef]};
  const originalFetch=globalThis.fetch;
  let concurrentRef;
  try{
    // Only the public paper index is a fixture; the role endpoints still use the HTTP transport.
    globalThis.fetch=(url,options)=>{
      const host=new URL(url).hostname;
      if(host==='127.0.0.1')return originalFetch(url,options);
      if(host==='api.openalex.org')return Response.json({results:[{id:'https://openalex.org/W333',title:'Measurement methods'}]});
      return new Response(null,{status:404});
    };
    const running=projectTools({...context,invoke:async({role})=>{
      assert.equal(role,'resources');
      const [,detail]=await Promise.all([
        call('resources','read_host_job',locator),
        page('experiment',{startLine:2,limit:1}),
        call('experiment','search_papers',{query:'measurement methods'})
      ]);
      concurrentRef=detail.evidence.ref;
      return {data:{summary:'已核对工单，尚待仪器校准',cited:[receipt.receiptRef],resolved:false}};
    }});
    await running.advance({consult:true});
  }finally{globalThis.fetch=originalFetch;}
  assert.equal(project.cp.handoff.consultation.role,'resources');
  assert.equal(project.cp.archivedEvidence[receipt.receiptRef].data.title,actual.title);
  assert.equal(project.cp.archivedEvidence[concurrentRef].data.body,'1');
  assert(project.cp.paperCandidates.some(candidate=>candidate.id==='W333'));
  await checkNumericEvidence(context,locator);
  await checkOpenArchive(actual,name);
  // Exercise direction changes and evidence reuse through the director's real MCP transport.
  const study={...project,cp:structuredClone(project.cp)};
  study.cp.discussionLog=[];
  const turn=(id,question)=>{
    const n=Number(id.slice(1)),op='study-turn-'+n;
    study.lastRun={action:'talk',state:'running',op,pendingTurn:{id,question}};
    routes.study=projectTools({...context,project:study,question});
    return ()=>study.cp.discussionLog.push({id,question,operation:op,answer:'引用已留存'});
  };
  let end=turn('Q1','先只核对单个样本');
  await assert.rejects(call('study','record_direction',{mode:'paused'}),/先记录研究方向/);
  const first={mode:'proceed',direction:'检查单样本',requirements:['保存该样本的原件']};
  assert.equal((await call('study','record_direction',first)).revision,1);
  assert.equal((await call('study','record_direction',first)).revision,1);
  const accepted={revision:1,item:1,status:'supported',finding:'本次样本原行已读',refs:[last.evidence.ref]};
  await assert.rejects(call('study','review_direction_requirement',accepted),/先在本轮回读/);
  await call('study','read_job_artifact',{...locator,name,...slice.next});
  const held=await call('study','review_direction_requirement',accepted);
  assert.deepEqual(await call('study','review_direction_requirement',accepted),held);
  end();end=turn('Q2','改成需要两组样本');
  assert.equal((await call('study','record_direction',{mode:'proceed',direction:'比较两组',limits:'固定预算',requirements:['核对两组逐例观测']})).revision,2);
  assert.equal((await call('study','project_state',{turn:'current'})).directions[0].requirements[0].review,undefined);
  await call('study','read_host_job',{id:checked.id,attempt:checked.attempt});
  await assert.rejects(call('study','review_direction_requirement',{...accepted,revision:2,refs:[checked.receiptRef]}),/仍缺成功的对应作业/);
  await call('study','read_evidence',{refs:[last.evidence.ref]});
  const partial=await call('study','review_direction_requirement',{...accepted,revision:2,status:'partial',gap:'缺另一组的逐例原件'});
  assert.equal((await call('study','project_state',{turn:'Q1'})).directions[0].requirements[0].review.status,'supported');
  assert.equal((await call('study','project_state',{turn:'current'})).requirementReviews[0].gap,partial.gap);
  end();end=turn('Q3','同一目标先暂停');
  await assert.rejects(call('study','record_direction',{}),/改变了/);
  const paused=await call('study','record_direction',{mode:'paused'});
  assert.equal(paused.revision,2);assert.equal(paused.limits,'固定预算');assert.equal(paused.requirements[0].text,'核对两组逐例观测');
  assert.deepEqual(await call('study','record_direction',{mode:'paused'}),{...paused,stopped:[]});
  await assert.rejects(call('study','record_direction',{mode:'proceed'}),/变更需要另一轮/);
  assert.equal((await call('study','project_state',{turn:'current'})).directions[0].requirements[0].review.status,'partial');
  assert.equal((await call('study','project_state',{turn:'Q2'})).directions[0].mode,'proceed');
  end();
  end=turn('Q4','验收固定三个种子的观测');
  const coverage={field:'seed',values:[1,2,3],observation:'score'};
  const withCoverage={mode:'proceed',direction:'核对多种子结果',requirements:[{text:'交付三次随机种子的得分',kind:'experiment',coverage}]};
  assert.equal((await call('study','record_direction',withCoverage)).revision,3);
  const jsonRef=(await call('study','read_job_artifact',{...locator,name:'paired.json'})).evidence.ref;
  const at=i=>({ref:jsonRef,row:'/observations/'+i});
  const assessed={revision:3,item:1,status:'supported',finding:'已从原件核对每个种子',refs:[jsonRef]};
  await assert.rejects(call('study','review_direction_requirement',assessed),/仍缺实测键/);
  await assert.rejects(call('study','review_direction_requirement',{...assessed,rows:[at(0),at(0),at(1)]}),/2,3/);
  await assert.rejects(call('study','review_direction_requirement',{...assessed,rows:[at(4)]}),/不属于目标范围/);
  await assert.rejects(call('study','review_direction_requirement',{...assessed,rows:[at(5)]}),/缺少实测键或观测/);
  const badPointer=await rpc('study','tools/call',{name:'review_direction_requirement',arguments:{...assessed,rows:[at(999)]}});
  assert.equal(badPointer.result.isError,true);
  const failure=JSON.parse(badPointer.result.content[0].text);
  assert.equal(failure.code,'review_evidence_invalid');
  assert.equal(failure.execution,'not_recorded');
  assert.match(failure.message,/原件没有这个行位置/);
  assert.equal(study.cp.requirementReviews.filter(review=>review.revision===3).length,0);
  const one=await call('study','review_direction_requirement',{...assessed,rows:[at(0),at(0),at(1)],status:'partial',gap:'尚缺种子 2 与 3'});
  assert.deepEqual(one.coverage.matched,[1]);assert.deepEqual(one.coverage.missing,[2,3]);assert.equal(one.coverage.rows.length,2);
  const completeCoverage={...assessed,rows:[at(0),at(2),at(3)]};
  const three=await call('study','review_direction_requirement',completeCoverage);
  assert.deepEqual(three.coverage.missing,[]);assert.deepEqual(three.coverage.rows.map(x=>x.value),[0,14,16]);
  assert.deepEqual(await call('study','review_direction_requirement',completeCoverage),three);
  end();end=turn('Q5','增加第四个种子');
  assert.equal((await call('study','record_direction',{...withCoverage,requirements:[{...withCoverage.requirements[0],coverage:{...coverage,values:[1,2,3,4]}}]})).revision,4);
  assert.equal((await call('study','project_state',{turn:'current'})).directions[0].requirements[0].review,undefined);
  assert.deepEqual((await call('study','project_state',{turn:'Q4'})).directions[0].requirements[0].review.coverage.matched,[1,2,3]);
  end();
  end=turn('Q6','继续这个目标');
  const current=await call('study','record_direction',{mode:'prepare'});
  assert.equal(current.revision,4);assert.deepEqual(current.requirements[0].coverage.values,[1,2,3,4]);
  end();end=turn('Q7','只调整预算限制');
  const limited=await call('study','record_direction',{limits:'最多两小时'});
  assert.equal(limited.mode,'prepare');assert.equal(limited.direction,current.direction);
  assert.equal(limited.revision,5);assert.deepEqual(limited.requirements,current.requirements);
  end();
  {
    end=turn('Q8','核对三组噪声条件和两个测试站点');
    const contract={field:'sigma_u_over_delta',values:[0,0.25,0.5],observation:'gap_pp'};
    const requirements=[
      {text:'每个约定条件的实测差值',kind:'experiment',coverage:contract},
      {text:'核对站点',kind:'experiment',coverage:{field:'site',values:['001','B'],observation:'pass'}}
    ];
    const measured=await call('study','record_direction',{direction:'逐个条件核查原表',mode:'proceed',requirements});
    assert.equal(measured.revision,6);
    const reviewRows=(rows,extra={})=>call('study','review_direction_requirement',{
      revision:6,item:1,status:'supported',finding:'按已读原表逐行复核。',rows,...extra});
    const rawRef=async(name,range={})=>(await page('study',{name,...range})).evidence.ref;
    assert.match(measured.evidenceContract.formats.csv,/L2/);
    assert.deepEqual((await call('study','project_state',{})).evidenceContract,measured.evidenceContract);
    assert(!Object.hasOwn(study.cp.researchDirection,'evidenceContract'));
    const jobsBefore=hostJobs.list(project.id).map(job=>job.id);
    const table=await rawRef('summary.csv',{limit:11});
    const columns={field:'sigma_ratio',observation:'gap_pp'};
    const selected=(line,ref=table)=>({ref,row:'L'+line,columns});
    const all=[selected(2),selected(4),selected(5)];
    const verified=await reviewRows(all);
    assert.deepEqual(verified.coverage.matched,contract.values);
    assert.deepEqual(verified.coverage.rows,[
      {...all[0],key:0,value:0,endLine:3},{...all[1],key:.25,value:-12,endLine:4},{...all[2],key:.5,value:2.5,endLine:5}
    ]);
    assert.deepEqual(await reviewRows([...all,selected(2)]),verified);
    assert.deepEqual(study.cp.researchDirection.requirements[0].coverage,contract);
    await assert.rejects(reviewRows([{ref:table,row:'L2'}]),/缺少实测键或观测/);
    await assert.rejects(reviewRows([{...selected(2),columns:{...columns,field:'gap_pp'}}]),/不同/);
    await assert.rejects(reviewRows([{...selected(2),columns:{...columns,observation:'other'}}]),/已有/);
    await assert.rejects(reviewRows([...all,{...selected(2),columns:{...columns,field:'other'}}]),/映射不一致/);
    await assert.rejects(reviewRows([selected(1)]),/记录起始/);
    await assert.rejects(reviewRows([selected(3)]),/记录起始/);
    for(const line of [6,7,8,9,10,11])await assert.rejects(reviewRows([selected(line)]),/有限数值/);
    const header=await rawRef('summary.csv',{limit:1});
    const truncated=await rawRef('summary.csv',{limit:2});
    const long=await rawRef('summary.csv',{startLine:12,limit:1});
    for(const ref of [header,truncated,long])await assert.rejects(reviewRows([selected(ref===long?12:2,ref)]),/完整/);
    const fragment=await rawRef('summary.csv',{startLine:4,offset:1,limit:1});
    await assert.rejects(reviewRows([selected(4,fragment)]),/完整/);
    for(const [name,reason] of [['duplicate.csv',/重复/],['ragged.csv',/列数/],['malformed.csv',/引号/]])
      await assert.rejects(reviewRows([selected(2,await rawRef(name))]),reason);
    const scoreRef=await rawRef('scores.json',{startLine:2,limit:1});
    const both=await reviewRows([{ref:scoreRef,row:'/0',columns},selected(4),selected(5)]);
    assert.equal(both.coverage.rows.find(row=>row.ref===scoreRef).value,9);
    await assert.rejects(reviewRows([{ref:scoreRef,row:'/1',columns}]),/完整/);
    const checks=await rawRef('checks.CSV');
    const sites=await reviewRows([{ref:checks,row:'L2'},{ref:checks,row:'L3'}],{item:2});
    assert.deepEqual(sites.coverage.rows.map(({key,value})=>[key,value]),[['001',false],['B',true]]);
    const tampered=join(home,'host-job-artifacts',project.id,actual.id,'attempt-'+actual.attempt,'published','summary.csv');
    await chmod(tampered,0o600);await writeFile(tampered,'sigma_ratio,gap_pp\n0,99\n');
    await assert.rejects(reviewRows(all),/指纹/);
    assert.deepEqual(hostJobs.list(project.id).map(job=>job.id),jobsBefore);
    assert.equal(study.cp.requirementReviews.filter(review=>review.revision===6).length,3);
    assert.deepEqual((await call('study','project_state',{turn:'current'})).directions[0].requirements[1].review,sites);
    end();
  }
  const restoredStudy={...study,id:'forked-direction',cp:structuredClone(study.cp)};
  routes.forked=projectTools({...context,project:restoredStudy,question:'复核恢复的目标'});
  assert.equal((await call('forked','project_state',{turn:'Q2'})).directions[0].requirements[0].review,undefined);
  await call('forked','read_evidence',{refs:[last.evidence.ref]});
  await assert.rejects(call('forked','review_direction_requirement',{...accepted,revision:2}),/本项目已回读/);
  await call('forked','read_evidence',{refs:[jsonRef]});
  await assert.rejects(call('forked','review_direction_requirement',completeCoverage),/本项目已回读/);
  const path=join(home,'host-job-artifacts',project.id,actual.id,'attempt-'+actual.attempt,'published',name);
  await chmod(path,0o600);await writeFile(path,'value\r\n1\r\n2\r\n0\r\n');
  await assert.rejects(page('director',slice.next),/指纹/);
  const restored=await unpack(home,await backup(home,project),()=>{});
  const frozen=readResearchDetail(restored.cp,last.evidence.ref);
  assert.deepEqual(frozen,reread);
  console.log('作业产物实测通过。三岗按物理行取证，CSV 与 JSON 按原列和引用范围验收，开放实验可跨项目查回失败与实测，精读稿登记后仅关联引用原稿的委托，同次计算分别验收，勘误保留原实验回链。');
}finally{
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  await hostJobs.close();
  await rm(home,{recursive:true,force:true});
}
