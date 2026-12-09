import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {collectLibrary} from '../app/workflow/library-intake.mjs';

const papers=['D1','D2'].map(id=>({id,title:id,url:'https://example.org/'+id,coverage:'仅供测试的摘要',abstract:'摘要 '+id}));
const note=id=>({id,claim:'已核对的主张 '+id,limit:'已登记的阅读边界'});
const reply=data=>({model:'本地模拟 / 阅读复用验收',usage:{},data});
const reading=notes=>({notes,select:['D1'],synthesis:'沿用相同覆盖的旧笔记，仅阅读新增材料。'});
const classify=notes=>reply({entries:notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'方法',tags:['测试']}))});

// Register an actual edition, then open new projects against its accepted K1 receipt.
const seed=createWorkflow({invoke:async({input})=>input.materials?reply(reading([note('D1')])):classify(input.notes)});
await seed.step({papers:[papers[0]]});await seed.step();
const library=collectLibrary([seed.snapshot()]);
assert.equal(library.length,1);
for(const mode of ['mixed','all','legacy-echo','hold']) {
  const inputs=mode==='mixed' || mode==='legacy-echo'?papers:[papers[0]];
  const reads=[],indexed=[];
  const invoke=async({input})=>{
    if(input.notes){indexed.push(...input.notes.map(n=>n.id));return classify(input.notes);}
    reads.push(input.materials);
    if(mode==='hold' && !input.resolution)return reply({outcome:'blocked',reason:'需界定分析目标',evidence:['D1'],nextOwner:'director',nextAction:'补充目标后沿用登记笔记'});
    const fresh=input.materials.filter(p=>!p.registeredNote).map(p=>note(p.id));
    if(mode==='legacy-echo')fresh.push({id:'D1',claim:'旧模型尝试改写',limit:'旧模型拟稿'});
    return reply(reading(fresh));
  };
  let w=createWorkflow({invoke});
  await w.step({papers:inputs,library});
  if(mode==='hold'){
    assert.equal(w.phase,'role_hold');
    w=createWorkflow({checkpoint:w.snapshot(),invoke});
    await w.step({resolution:'同一目标与阅读范围。'});
  }
  assert.equal(w.phase,'catalog');
  assert.deepEqual(w.snapshot().outputs.read.notes,inputs.map(p=>({...note(p.id),numericReview:{interpretation:'unverified',comparisons:[]}})));
  assert(reads.every(batch=>batch[0].registeredNote.claim===note('D1').claim && !('abstract' in batch[0])));
  await w.step();
  assert.deepEqual(indexed,inputs.slice(1).map(p=>p.id));
  const n=w.snapshot().database.knowledge[0];
  assert.deepEqual(n.reusedFrom,library[0].origin);
  assert.deepEqual(n.questionUnits,library[0].node.questionUnits);
  assert.equal(n.scopes.reading_note.body.claim,note('D1').claim);
}
for(const invalid of [[],[note('D1')],[note('D2'),note('D2')],[note('D2'),note('X')]]) {
  const w=createWorkflow({invoke:async()=>reply(reading(invalid))});
  await assert.rejects(w.step({papers,library}),/与工单不符/);
  assert.equal(w.phase,'intake');
}
console.log('通过 · 复用项目仅交新读笔记，兼容旧模型回显、全命中、混合命中、补件恢复和交付校验。');

const article=seed.snapshot().database.knowledge[0].humanAnnotations[0];
assert.equal(article.author,'知识主管');
assert.deepEqual(article.refs,['abstract_paraphrase']);
for(const invalid of [undefined,{title:'错误定位',body:'[[passage_099]]'}]){
 const w=createWorkflow({invoke:async({input})=>input.materials?reply(reading([note('D1')])):reply({entries:[{id:'D1',kind:'方法',tags:['测试'],article:invalid}]})});
 await w.step({papers:[papers[0]]});
 await assert.rejects(w.step(),/读者笔记/);
 assert.equal(w.phase,'catalog');
 assert.equal(w.snapshot().database.knowledge.length,0);
}
const {prepareArticle}=await import('../app/workflow/reader-article.mjs');
const evidence=Array.from({length:9},(_,i)=>({key:'range'+i,location:'页'+i,text:'文'.repeat(10000)}));
const seen=[];
const prepared=await prepareArticle({id:'long',title:'长论文',goal:'检查第 7 页的数据划分',evidence},async batch=>{
 assert.equal(batch.goal,'检查第 7 页的数据划分');
 seen.push(...batch.evidence.map(e=>e.key));
 assert(batch.evidence.reduce((n,e)=>n+e.text.length,0)<=32000);
 return {findings:batch.evidence.map(e=>({key:e.key,text:'这一页的核对结果'}))};
});
assert.deepEqual(seen,evidence.map(e=>e.key));
assert.deepEqual(prepared.evidence.map(e=>e.key),seen);

const {matchUnits,validateUnits}=await import('../app/workflow/question-units.mjs');
const frozen=seed.snapshot().database.knowledge[0];
const [unit]=validateUnits(frozen.questionUnits,Object.keys(frozen.scopes));
assert.throws(()=>validateUnits([{...unit,refs:['passage_099']}],Object.keys(frozen.scopes)),/有效原文/);
assert.deepEqual(matchUnits('unknown-keyword',[{ref:'old',title:frozen.title,units:[unit]}]),[]);
assert.deepEqual(matchUnits(unit.question,[{ref:'old',title:frozen.title,units:[unit]}])[0].refs,['old/abstract_paraphrase']);

const {readingContract,requestReceipt}=await import('../app/opencode/reading-receipt.mjs');
const {roles}=await import('../app/workflow/roles.mjs');
const contract=readingContract(roles.director.read,{materials:[papers[0]]});
let attempts=0;
const fixed=await requestReceipt(async message=>{
 if(attempts++)assert.match(message,/D1/);
 return {answer:JSON.stringify(reading(attempts===1?[]:[note('D1')])),sessionID:'test',tokens:{input:8,output:3}};
},'首轮',contract);
assert.equal(attempts,2);assert.equal(fixed.data.notes[0].id,'D1');assert.equal(fixed.usage.prompt_tokens,16);
const extract=readingContract(roles.knowledge.extract,{evidence:[{key:'p1'}]});
attempts=0;
await assert.rejects(requestReceipt(async()=>{attempts++;return {answer:JSON.stringify({findings:Array(13).fill({key:'p1',text:'样例'})}),tokens:{}};},'首轮',extract),/分段精读.*13 条/);
assert.equal(attempts,2);
attempts=0;
await assert.rejects(requestReceipt(async()=>{attempts++;throw Error('HTTP 401');},'首轮',contract),/401/);
assert.equal(attempts,1);
console.log('通过 · 初读漏项修正、分段回单两次失败和鉴权错误独立处理。');

const articleContract=readingContract(roles.knowledge.catalogHandoff,{notes:[{id:'scope-tag'}]});
for(const initial of [[' '],['正确词','　'],'字符串',[]]){
 let calls=0;
 await requestReceipt(async()=>{
  const tags=++calls===1?initial:['有效词'];
  return {answer:JSON.stringify({entries:[{id:'scope-tag',kind:'方法',tags}]}),tokens:{}};
 },'仅办分类',articleContract);
 assert.equal(calls,2);
}
await assert.rejects(requestReceipt(async()=>({answer:JSON.stringify({entries:[{id:'scope-tag',kind:'方法',tags:[' ']}]}),tokens:{}}),'仅办分类',articleContract),/缺少检索词/);
const {sourceComparisons,checkNumericClaims}=await import('../app/workflow/numeric-evidence.mjs');
for(const after of ['', ' ', '\n']){
 const text='基线 100 ms、候选 150 ms、越低越好。'+after+'本批仅含十二个午间请求。';
 const result=sourceComparisons([{key:'abstract_paraphrase',text}]);
 assert.equal(result.length,1);
 assert.equal(result[0].relativeChangePercent,50);
 assert.throws(()=>checkNumericClaims(['候选延迟下降50%。'],result),{code:'numeric_claim_conflict'});
}
const decimal=sourceComparisons([{key:'passage_001',text:'Baseline latency 10.5 ms, candidate latency 15.75 ms. Reported on matched rows.'}]);
assert.equal(decimal.length,1);assert.equal(decimal[0].delta,5.25);
const {readBoardDetail}=await import('../app/workflow/board.mjs');
const qualitative=readBoardDetail(seed.snapshot(),'K1/notes/D1').data;
assert.equal(qualitative.claim,note('D1').claim);
assert.deepEqual(qualitative.numericReview,{interpretation:'unverified',comparisons:[]});
assert(!qualitative.historicalDraft);
