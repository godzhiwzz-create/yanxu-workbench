import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer,IncomingMessage,ServerResponse} from 'node:http';
import {Duplex} from 'node:stream';
import {test} from 'node:test';
import {z} from 'zod';
import {registerWidgetTools} from '../app/opencode/widget-tools.mjs';
import {widgetLimits} from '../app/workflow/widgets.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {createToolServer} from '../app/opencode/tool-server.mjs';
import {registerReadingTools} from '../app/opencode/reading-tools.mjs';
import {createTurnTiming} from '../app/opencode/turn-timing.mjs';
import {createRunActivity} from '../app/opencode/run-activity.mjs';
import {describeDiagnostic,hasToolDiagnostic} from '../app/workflow/tool-diagnostics.mjs';

test('arXiv 概览仅补全唯一可核对的候选版本，冲突和缺项按原编号接续',async()=>{
  const key='ARXIV-2401-12345';
  const candidate=v=>({id:key+v,source:'arXiv',title:'合成题录',abstract:'合成摘要 '+v,
    url:'https://arxiv.org/abs/2401.12345'+v,pdf:'https://arxiv.org/pdf/2401.12345'+v});
  const first=candidate('v1'),second=candidate('v2');
  const project={papers:[],cp:{paperCandidates:[second]}};
  const signal=new AbortController().signal,activity=createRunActivity({question:'合成题录',signal});
  const tools=createToolServer({signal,note:activity.record});
  registerReadingTools(tools,{project,signal,note(){},save(){}},tools.supplied);
  // Exercise the SDK and diagnostic mapping entirely in memory.
  async function read(id,view='overview'){
    const request={id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'read_paper',arguments:{key:id,view}}};
    const bytes=[];
    const socket=new Duplex({read(){},write(chunk,encoding,done){bytes.push(chunk);done();}});
    const req=new IncomingMessage(socket);
    req.url='/internal/tools';req.method='POST';
    req.headers={host:'localhost',accept:'application/json, text/event-stream','content-type':'application/json'};
    req.rawHeaders=Object.entries(req.headers).flat();
    req.push(Buffer.from(JSON.stringify(request)));req.push(null);
    const res=new ServerResponse(req);res.assignSocket(socket);
    try{
      const done=once(res,'finish');
      await tools.serve(req,res,request);await done;
      const {result}=JSON.parse(Buffer.concat(bytes).toString().split('\r\n\r\n')[1]);
      return JSON.parse(result.content[0].text);
    }finally{res.emit('close');socket.destroy();}
  }
  const inferred=await read(key);
  assert.equal(inferred.id,second.id);
  assert.equal(project.cp.archivedEvidence[inferred.evidenceRef].origin.paper,second.id);
  assert.equal((await read(second.id)).evidenceRef,inferred.evidenceRef);
  assert.deepEqual((await read(key,'receipt')).receipts,[]);
  const missing=await read(first.id);
  assert.equal(missing.code,'paper_key_not_found');assert.match(missing.next,/search_papers/);
  project.cp.paperCandidates.push(first);
  const conflict=await read(key);
  assert.equal(conflict.code,'paper_version_required');
  assert.deepEqual(conflict.choices.sort(),[first.id,second.id]);assert.match(conflict.next,/完整编号/);
  const diagnostics=activity.history.map(describeDiagnostic).filter(Boolean);
  assert.deepEqual(diagnostics.map(d=>d.code),[missing.code,conflict.code]);
  assert(!JSON.stringify(diagnostics).includes(key));
  assert.equal((await read(first.id)).id,first.id);
  project.cp.paperCandidates=[second];
  project.cp.pendingReadings=[{key:first.id,paper:first}];
  assert.equal((await read(key)).code,conflict.code);
  project.papers=[{...first,id:key,title:'本地已有材料'}];
  assert.equal((await read(key)).title,'本地已有材料');
  project.papers=[];project.cp.pendingReadings=[];
  for(const mismatch of [{url:first.url},{pdf:first.pdf},{source:'OpenAlex'},{url:second.url.replace('arxiv.org','example.invalid')}]){
    project.cp.paperCandidates=[{...second,...mismatch}];
    assert.equal((await read(key)).code,missing.code);
  }
});

// Use actual HTTP close events and the SDK wire format. Never invoke a real job or model here.
async function fixture(t,timing,options={}) {
  const controller = new AbortController();
  const stages = [];
  const activity=createRunActivity({question:'合成测试',signal:controller.signal});
  const tools = createToolServer({...options,signal: controller.signal,timing,role:'resources', note:(stage,info)=>{stages.push(stage);activity.record(stage,info);}});
  const received = new Map(), disconnected = new Map();
  const http = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    res.once('close', () => disconnected.get(body.id)?.());
    const served = tools.serve(req, res, body);
    received.get(body.id)?.();
    await served;
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => {
    controller.abort();
    http.closeAllConnections();
    http.close();
  });
  let serial = 0;
  return {tools, stages, activity, request(method, params, signal) {
    const id = ++serial;
    const admitted = new Promise(resolve => received.set(id, resolve));
    const closed = new Promise(resolve => disconnected.set(id, resolve));
    const response = fetch('http://127.0.0.1:' + http.address().port, {
      method: 'POST', signal, headers: {'Content-Type':'application/json', Accept:'application/json, text/event-stream'},
      body: JSON.stringify({jsonrpc:'2.0', id, method, params})
    }).then(async res => (await res.json()).result);
    return {admitted, closed, response};
  }, call(name,args={},signal) { return this.request('tools/call',{name,arguments:args},signal); }};
}

test('按需工具只公布本岗登记项，错误参数和未获权限的工具均不能执行',async t=>{
 const bridge=await fixture(t,undefined,{activeTools:new Set(),allowedTools:new Set(['check_input'])});
 let calls=0;
 bridge.tools.sharedTool('other_role','unavailable',{},()=>assert.fail('越岗执行'));
 bridge.tools.sharedTool('check_input','复核输入',{count:z.number().int().positive()},({count})=>{calls++;return {count};});
 const list=await bridge.request('tools/list',{}).response;
 assert.deepEqual(list.tools.map(t=>t.name),['describe_tool','use_tool']);
 assert.deepEqual(list.tools[0].inputSchema.properties.name.enum,['check_input']);
 const call=async(name,args)=>bridge.call('use_tool',{name,args}).response;
 assert((await call('other_role',{})).isError);
 assert((await call('use_tool',{})).isError);
 const bad=await call('check_input',{count:'private-example'});
 assert(bad.isError);assert(!JSON.stringify(bad).includes('private-example'));
 assert.equal(JSON.parse(bad.content[0].text).tool,'check_input');
 assert.equal(calls,0);
 assert.deepEqual(JSON.parse((await call('check_input',{count:3})).content[0].text),{count:3});
 assert.equal(calls,1);
 assert.equal(bridge.tools.log.at(-1),'check_input');
});

test('native tool handlers keep their single argument unless registered for delivery notifications', async t => {
  const bridge = await fixture(t);
  function submit(args, role='experiment') {
    return {argc:arguments.length,role};
  }
  bridge.tools.sharedTool('submit','Check native defaults',{},submit);
  const result=await bridge.call('submit').response;
  assert.deepEqual(JSON.parse(result.content[0].text),{argc:1,role:'experiment'});
  let received;
  bridge.tools.sharedTool('observe','Opt into delivery',{},(args,{afterReply,role})=>{
    afterReply(sent=>{received={sent,role};});
    return {admitted:true};
  },undefined,{observeDelivery:true});
  await bridge.call('observe').response;
  assert.deepEqual(received,{sent:true,role:'resources'});
});

test('the advertised fields match the executor and a typo in an optional field cannot change the job', async t => {
  const bridge = await fixture(t);
  const written = [];
  bridge.tools.sharedTool('prepare', 'Prepare a test job', {title:z.string(), budget:z.number().int().optional()},
    args => { written.push(args); return {id:'JOB1'}; });
  const response = await bridge.call('prepare',{title:'example',budegt:99}).response;
  assert.equal(written.length,0,'silently removing a misspelled budget would execute a different job');
  assert.equal(response.isError,true);
  const problem = JSON.parse(response.content[0].text);
  assert.equal(problem.code,'invalid_arguments');
  assert.equal(problem.execution,'not_started');
  assert(problem.fields.includes('budget'));
  assert(problem.issues.some(issue=>issue.path==='$' && issue.code==='unrecognized_keys' && issue.fields.includes('budget')));
  assert(bridge.stages.includes('tool_invalid_arguments'));
  const required = JSON.parse((await bridge.call('prepare',{budget:'private-test-value'}).response).content[0].text);
  assert(required.issues.some(issue=>issue.path==='title'));
  assert(required.issues.some(issue=>issue.path==='budget'));
  assert(!JSON.stringify(required).includes('private-test-value'));
  const listed = await bridge.request('tools/list',{}).response;
  assert.equal(listed.tools[0].inputSchema.additionalProperties,false);
  assert.deepEqual(listed.tools[0].inputSchema.required,['title']);
  assert.deepEqual(JSON.parse((await bridge.call('prepare',{title:'example',budget:99}).response).content[0].text),{id:'JOB1'});
  assert.equal(written.length,1);
});

test('a long comparison card round-trips every row; oversized input reports counts without contents',async t=>{
 const bridge=await fixture(t),project={cp:createWorkflow({experiment:null}).snapshot()};
 registerWidgetTools(bridge.tools.sharedTool,{project,supplied:new Set(),save(){}});
 const fields=Array.from({length:widgetLimits.fields},(_,i)=>({label:'行 '+i,value:'PRIVATE_TEST_VALUE_'+i}));
 const put=rows=>bridge.call('put_widget',{id:'comparison',title:'对比表',fields:rows}).response;
 assert.equal((await put(fields)).isError,undefined);
 const read=await bridge.call('list_widgets',{id:'comparison'}).response;
 assert.deepEqual(JSON.parse(read.content[0].text).fields,fields);
 const excess=[...fields,...fields.slice(0,2)];
 const rejected=JSON.parse((await put(excess)).content[0].text);
 assert.equal(rejected.execution,'not_started');
 assert.equal(rejected.issues[0].actualLength,excess.length);
 assert.equal(rejected.issues[0].expected.maxItems,widgetLimits.fields);
 const raw=bridge.activity.history.filter(hasToolDiagnostic).at(-1);
 assert.match(describeDiagnostic(raw).fields[0],new RegExp('fields.*'+excess.length+' 项.*最多 '+widgetLimits.fields+' 项'));
 assert(!JSON.stringify([raw,rejected]).includes('PRIVATE_TEST_VALUE'));
 assert.deepEqual(project.cp.agentWidgets[0].fields,fields);
});

test('direction failures return a specific next action to the agent and safe categories to the researcher',async t=>{
 const bridge=await fixture(t);
 bridge.tools.sharedTool('review_direction_requirement','test',{},()=>{
  throw Object.assign(new Error('PRIVATE_FIXTURE_DETAIL'),{code:'review_evidence_unread',recovery:{retry:'after_evidence',next:'read_evidence'}});
 });
 const result=JSON.parse((await bridge.call('review_direction_requirement').response).content[0].text);
 assert.equal(result.code,'review_evidence_unread');assert.equal(result.retry,'after_evidence');assert.equal(result.execution,'not_recorded');
 const event=bridge.activity.history.filter(hasToolDiagnostic).at(-1);
 assert.match(describeDiagnostic(event).reason,/尚未回读/);assert(!JSON.stringify(event).includes('PRIVATE_FIXTURE'));
});

test('input errors only repeat contract fields, never pasted keys, values or validator text', async t => {
  const bridge = await fixture(t);
  const privateText = 'PRIVATE_FIXTURE_PARAGRAPH_'.repeat(60);
  const privateKey = 'token_FIXTURE_PRIVATE_123';
  const checked = z.string().refine(()=>false,{error:issue=>'private test detail '+issue.input});
  bridge.tools.sharedTool('inspect','Check input only',{data:z.record(z.string(),checked)},()=>assert.fail('invalid input ran'));
  const reply = await bridge.call('inspect',{[privateText]:1,data:{[privateKey]:privateText}}).response;
  const info = JSON.parse(reply.content[0].text);
  assert(info.issues.some(issue=>issue.path==='data.*'));
  assert(!JSON.stringify([reply,bridge.tools.log]).includes('PRIVATE_'));
  assert(!JSON.stringify(bridge.activity.history).includes('PRIVATE_'));
  const unknown = await bridge.call(privateKey).response;
  assert(!JSON.stringify(unknown).includes(privateKey));
});

test('every failed attempt has a distinct event, legacy records keep their limits', async t=>{
 const bridge=await fixture(t);
 bridge.tools.sharedTool('submit_environment','test',{packages:z.array(z.string())},()=>{});
 for(let i=0;i<8;i++)await bridge.call('submit_environment',{packages:'PRIVATE_SYNTHETIC_INPUT'}).response;
 const rows=bridge.activity.history.filter(hasToolDiagnostic);
 assert.equal(rows.length,8);assert.equal(new Set(rows.map(r=>r.id)).size,8);
 for(const event of rows){
  const d=describeDiagnostic(event);
  assert.equal(d.role,'资源主管');assert.equal(d.tool,'submit_environment');assert.equal(d.code,'invalid_arguments');
  assert.match(d.fields[0],/packages/);assert.match(d.phase,/尚未执行/);assert(Number.isFinite(Date.parse(event.at)));
 }
 assert(!JSON.stringify(rows).includes('PRIVATE_SYNTHETIC_INPUT'));
 const legacy={stage:'tool_failed',text:'工具调用未能完成'};
 assert(hasToolDiagnostic(legacy));assert.equal(describeDiagnostic(legacy),undefined);
 const citation=bridge.activity.record('citation_review_failed',{reason:'unread_reference',title:'PRIVATE_TITLE',message:'PRIVATE_MSG'});
 assert.equal(citation.diagnostic.code,'unread_reference');assert(!JSON.stringify(citation).includes('PRIVATE_'));
});

test('disconnect before the head of the queue never starts work; after start it does not replay the work', async t => {
  const bridge = await fixture(t), executions = [];
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(release.resolve);
  bridge.tools.sharedTool('work','Record the operation',{key:z.string()},async ({key})=>{
    executions.push(key);
    if(key==='running'){started.resolve();await release.promise;}
    return {key};
  });
  const opening = new AbortController(), waiting = new AbortController();
  const a = bridge.call('work',{key:'running'},opening.signal);
  await started.promise;
  const b = bridge.call('work',{key:'waiting'},waiting.signal);
  await b.admitted;
  const rejectedA = assert.rejects(a.response), rejectedB = assert.rejects(b.response);
  opening.abort();waiting.abort();
  await Promise.all([a.closed,b.closed,rejectedA,rejectedB]);
  release.resolve();
  await bridge.call('work',{key:'next'}).response;
  assert.deepEqual(executions,['running','next']);
  assert(bridge.stages.includes('tool_receipt_disconnected'));
  assert(bridge.stages.includes('tool_call_withdrawn'));
});

test('an upstream timeout after a write reports unknown delivery without repeating it', async t => {
  const bridge = await fixture(t);
  let writes = 0;
  const source = createServer(() => {});
  source.listen(0,'127.0.0.1');await once(source,'listening');
  t.after(()=>{source.closeAllConnections();source.close();});
  bridge.tools.sharedTool('exchange','Save and await an upstream handoff',{},async ()=>{
    writes++;
    await fetch('http://127.0.0.1:'+source.address().port,{signal:AbortSignal.timeout(40)});
  });
  const reply = await bridge.call('exchange').response;
  const error = JSON.parse(reply.content[0].text);
  assert.equal(writes,1);
  assert.equal(reply.isError,true);
  assert.equal(error.code,'transport_timeout');
  assert.equal(error.execution,'started');
  assert.equal(error.receipt,'unconfirmed');
  assert(bridge.stages.includes('tool_receipt_unconfirmed'));
});


test('measures only admitted work, with no double counting across simultaneous tools or roles',async t=>{
 let clock=0;
 const timing=createTurnTiming(()=>clock),bridge=await fixture(t,timing);
 bridge.tools.sharedTool('read_paper','read one page',{page:z.number()},()=>{clock=25;return {done:true};});
 await bridge.call('read_paper',{page:'invalid'}).response;
 assert.deepEqual(timing.snapshot(),{});
 const finished=timing.role('knowledge');
 clock=5;
 const other=timing.role('experiment');
 clock=10;
 await bridge.call('read_paper',{page:1}).response;
 finished();finished();
 clock=30;other();
 assert.deepEqual(timing.snapshot(),{materialsMs:25,experimentMs:25,coveredMs:30});
});

test('产物已保存但回传中断时，当前岗位必须重新取回才能据此复算',async t=>{
 const {registerJobAccess}=await import('../app/opencode/workbench-jobs.mjs');
 const bridge=await fixture(t),reads=new Set(),project={id:'study',cp:{}};
 const entered=Promise.withResolvers(),resume=Promise.withResolvers(),saved=Promise.withResolvers();
 const body=Buffer.from('{"rows":[]}');
 const hostJobs={
  get:()=>({id:'run'}),
  readReceipt:()=>({receiptRef:'X:host-job/study/run/1',receipt:{artifacts:[{name:'rows.json',sha256:'a'.repeat(64),bytes:body.length}]}}),
  async readArtifact(){entered.resolve();await resume.promise;return body;}
 };
 registerJobAccess(bridge.tools.sharedTool,'resources',reads,new Set(),{project,hostJobs,save:()=>saved.resolve()});
 const locator={id:'run',attempt:1,name:'rows.json'},cancel=new AbortController();
 const pending=bridge.call('read_job_artifact',locator,cancel.signal);
 await entered.promise;
 cancel.abort();await assert.rejects(pending.response,{name:'AbortError'});await pending.closed;
 resume.resolve();await saved.promise;
 const [ref]=Object.keys(project.cp.archivedEvidence);
 const row={ref,row:'/rows/0'};
 const rejected=await bridge.call('measure_artifact_pair',{operation:'numeric_difference',left:row,right:row}).response;
 assert.equal(rejected.isError,true);assert.match(rejected.content[0].text,/本轮回读/);
 assert(!reads.has(ref));
 assert(!(await bridge.call('read_job_artifact',locator).response).isError);
 assert(reads.has(ref));
});
