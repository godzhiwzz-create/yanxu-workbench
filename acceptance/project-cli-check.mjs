import {sampleKnowledge} from './reader-fixture.mjs';
// Exercise the public entry point in a new project directory without a provider connection.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {loadProject,parsePairedCsv} from '../bin/project-inputs.mjs';
import {connectModel,resolveModelConfig} from '../bin/model-config.mjs';
import {runResearchCommand} from '../bin/research.mjs';

const dir = await mkdtemp(join(tmpdir(),'research-project-cli-'));
const manifest = join(dir,'project.json');
const id = '计时协议';
const goal = '比较两组计时的变化及其取值范围';
const papers = [{id,title:'计时方法',file:'read.md',coverage:'使用者提供的方法记录'}];
const experiment = {type:'paired-values',metric:'延时',unit:'ms',better:'lower',batches:[{id:'输入甲',csv:'batch.csv'}]};
const env = {RESEARCH_BASE_URL:'https://cli-check.invalid/v1',RESEARCH_MODEL:'controlled-role',RESEARCH_API_KEY:'local-acceptance-placeholder'};
const sourceText = '# 计时方法\r\n    使用同一查询配对，在计时前固定参数。\r\n';
const model = resolveModelConfig(env);
assert.equal(model.token,null);
assert.throws(()=>resolveModelConfig({RESEARCH_BASE_URL:'http://invalid.test'}),/HTTPS/);
await connectModel(model,env);
const logs=[];
const run=values=>runResearchCommand(values,{modelConfig:model,log:line=>logs.push(line)});
const store = data => writeFile(manifest,JSON.stringify(data));
let calls=0;
const previousFetch=globalThis.fetch;
globalThis.fetch = async (address,options) => {
  calls++;
  assert.equal(String(address),'https://cli-check.invalid/v1/chat/completions');
  assert.equal(options.headers.Authorization,'Bearer '+env.RESEARCH_API_KEY);
  const request=JSON.parse(options.body);
  assert.equal(request.model,env.RESEARCH_MODEL);
  const {input}=JSON.parse(request.messages[1].content);
  let data;
  if (input.directory) data={refs:[id+'@1/reading_note']};
  else if (input.context && input.evidence) data={answer:'见阅读笔记 ['+id+'@1/reading_note]。',cited:[id+'@1/reading_note']};
  else if (input.materials) data={notes:input.materials.map(p=>({id:p.id,claim:'来自计时说明',limit:p.coverage})),select:[id],synthesis:'聚焦配对观测'};
  else if (input.notes) data={entries:input.notes.map(n=>({id:n.id,...sampleKnowledge(n),kind:'方法',tags:['计时']}))};
  else if (input.goal) data={question:'同一查询的候选比基线快多少？',rationale:'读取已有记录并逐项配对。',support:'候选较快',oppose:'候选较慢',uncertain:'结果混合',
    expectations:input.requirements.map(r=>({key:r.key,expect:'按本批逐项核查'}))};
  else if (input.objective) data={executionRequest:'对照原表复算',checks:['同一对象'],returnNeeds:['原表和回执'],returnMeasures:[{op:'artifacts',paths:['observation/rows','executionReceipt']}]};
  else if (input.localFacts) data={ready:true,reason:'已核实当前批次',retain:['逐对观测'],returnCriteria:[{key:input.order.id+'-D1',expected:{op:'artifacts',paths:['observation/rows','executionReceipt']}}]};
  else if (input.measurement) data={items:input.requirements.map(r=>({key:r.key,finding:'核对宿主回执',interpretation:'限于本批'})),limit:'样本范围'};
  else if (input.preRegistered) data={accept:true,conclusion:'已逐对复核',limit:'仅本批',nextQuestion:'是否扩大样本',reason:'核验完成'};
  else if (input.experimentId) data={claim:'同一对象可核对差异',limit:'本批',tags:['配对']};
  else if (input.prior) data={question:'应扩大到哪些查询？',priorEvidence:input.prior.summary,prediction:'复测配对差异',stop:'无独立观测时停止'};
  else assert.fail('未识别的岗位交付');
  return Response.json({model:env.RESEARCH_MODEL,choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]});
};
try {
  assert.deepEqual(parsePairedCsv('\uFEFFcandidate,id,baseline\r\n1.5,"a,""x""",+2e0\r\n'),[{id:'a,"x"',baseline:2,candidate:1.5}]);
  for (const body of ['', 'id,baseline,candidate\n','id,baseline,candidate\nA,2,','id,baseline,candidate\nA,NaN,1',
    'id,baseline,candidate\nA,2,-Infinity','id,baseline,candidate\nA,1,2\nA,3,4','id,baseline,candidate\nA,"2"x,0',
    'id,baseline,baseline\nA,1,2','id,baseline,candidate\nA,2,1,0']) {
    assert.throws(()=>parsePairedCsv(body));
  }
  await mkdir(join(dir,'refs'));
  await writeFile(join(dir,'read.md'),sourceText);
  await writeFile(join(dir,'refs','papers.json'),JSON.stringify(papers));
  await writeFile(join(dir,'batch.csv'),'id,baseline,candidate\n查询一,12,10\n查询二,8,7\n查询三,4,4');
  for (const invalid of ['无效/号','无效@号','无效[号]','无效#号','x'.repeat(129),'P1','W2','E3','OBS-E1']) {
    await store({goal,papers:[{...papers[0],id:invalid}]});
    await assert.rejects(loadProject(manifest),/id/);
  }
  await store({goal,papers:'refs/papers.json',experiment:{...experiment,better:'unknown'}});
  await assert.rejects(run({project:manifest}),/better/);
  assert.equal(calls,0);
  await store({goal,papers:'refs/papers.json'});
  const parsed = await loadProject(manifest);
  assert.equal(parsed.experiment,null);
  assert.equal(parsed.papers[0].url,'project/read.md');
  assert.equal(parsed.papers[0].abstract,sourceText);
  const {path:resume,state} = await run({project:manifest});
  assert.equal(dirname(resume),join(dir,'runs'));
  assert.equal(state.phase,'awaiting_data');
  assert.equal(state.outputs.plan.revision,1);
  assert.deepEqual(state.database.orders.map(o=>o.id),['K1']);
  assert.equal(state.database.knowledge[0].scopes.passage_001.sourceKind,'使用者提供的阅读文本');
  assert.equal(state.database.knowledge[0].scopes.passage_001.body,sourceText);
  assert.ok(!state.database.knowledge[0].scopes.abstract_paraphrase);
  const before = calls;
  await assert.rejects(run({resume,approve:true}),/缺少实验数据/);
  assert.equal(calls,before);
  const discussion=await run({resume,ask:'哪些方法记录支撑这一判断？'});
  assert.equal(discussion.state.phase,'awaiting_data');
  assert.deepEqual(discussion.state.database,state.database);
  assert.ok(logs.includes(discussion.state.discussionLog[0].answer));
  await store({goal,papers:'refs/papers.json',experiment});
  await assert.rejects(run({resume,project:manifest,approve:true}),/单独/);
  const ready = (await run({resume,project:manifest})).state;
  assert.equal(ready.phase,'awaiting_approval');
  assert.equal(ready.outputs.plan.revision,2);
  assert.deepEqual(ready.database.orders.map(o=>o.id),['K1']);
  const complete = (await run({resume,approve:true})).state;
  assert.equal(complete.phase,'next_proposal');
  const observation = complete.database.orders.find(o=>o.id==='R1').report.observation;
  assert.equal(observation.batch,'输入甲');
  assert.deepEqual(observation.rows.map(r=>r.delta),[-2,-1,0]);
  assert.equal(observation.metrics.meanDelta,-1);
  assert.equal(observation.metrics.improved,2);
  assert.equal(complete.database.experiments[0].id,'E1');
  await assert.rejects(run({resume,next:true}),/独立输入/);
  await assert.rejects(run({resume,ask:'问题',approve:true}),/分别/);
  assert.ok(!(await readFile(resume,'utf8')).includes(env.RESEARCH_API_KEY));
  assert.ok(!logs.join('\n').includes(env.RESEARCH_API_KEY));
  console.log('通过 · 自有材料清单与 CSV 校验、无数据暂定提案、采证讨论、补入数据重冻版本、本机配对实验及私有凭据隔离。');
} finally {
  globalThis.fetch=previousFetch;
  await rm(dir,{recursive:true,force:true});
}
