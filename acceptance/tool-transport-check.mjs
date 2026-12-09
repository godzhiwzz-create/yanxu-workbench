import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {z} from 'zod';
import {registerWidgetTools} from '../app/opencode/widget-tools.mjs';
import {widgetLimits} from '../app/workflow/widgets.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {createToolServer} from '../app/opencode/tool-server.mjs';
import {createTurnTiming} from '../app/opencode/turn-timing.mjs';
import {createRunActivity} from '../app/opencode/run-activity.mjs';
import {describeDiagnostic,hasToolDiagnostic} from '../app/workflow/tool-diagnostics.mjs';

// Use actual HTTP close events and the SDK wire format. Never invoke a real job or model here.
async function fixture(t,timing) {
  const controller = new AbortController();
  const stages = [];
  const activity=createRunActivity({question:'合成测试',signal:controller.signal});
  const tools = createToolServer({signal: controller.signal,timing,role:'resources', note:(stage,info)=>{stages.push(stage);activity.record(stage,info);}});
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
