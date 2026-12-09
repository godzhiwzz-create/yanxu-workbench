// Exercise real Python output through all three role endpoints, then reopen a portable citation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chmod,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {backup,unpack} from '../app/opencode/backup.mjs';
import {openHostJobs} from '../app/opencode/host-jobs.mjs';
import {projectTools} from '../app/opencode/research.mjs';
import {createScientificPythonJob} from '../app/opencode/scientific-python-job.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {readResearchDetail} from '../app/workflow/discuss.mjs';
import {reviewDirectorAnswer} from '../app/workflow/discussion-facts.mjs';

const home=await mkdtemp(join(tmpdir(),'yanxu-artifact-'));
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
  const outputs=['样本.csv','复件.csv','long.txt','empty.txt','binary.bin','control.bin','paired.json'];
  const code=String.raw`
from pathlib import Path
for name in ['样本.csv','复件.csv']:
    Path(name).write_bytes(b'value\r\n1\r\n2\r\n9\r\n')
Path('long.txt').write_bytes(('a'*5999+'😀Z\nlast').encode('utf-8'))
Path('empty.txt').write_bytes(b'')
Path('binary.bin').write_bytes(b'\xff\x01')
Path('control.bin').write_bytes(b'\x00')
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
  console.log('作业产物实测通过：三岗按物理行读取、独立引用、指纹校验及备份回读。');
}finally{
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  await hostJobs.close();
  await rm(home,{recursive:true,force:true});
}
