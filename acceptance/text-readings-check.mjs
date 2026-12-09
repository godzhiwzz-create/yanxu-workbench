import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {collectLibrary} from '../app/workflow/library-intake.mjs';

const hidden='仅在校验段原文出现的原始标记';
const body='# 操作说明\r\n\r\n'+'准备步骤🌱'.repeat(940)+'\n\n## 目标校验\n\n'+hidden+'。\n## 后记\n答疑。';
const papers=Array.from({length:10},(_,i)=>({id:'D'+i,title:'工程计时方法 '+i,url:'project/test'+i+'.md',sourceKind:'使用者提供的阅读文本',
 coverage:'提供的 Markdown 方法记录',abstract:body+'文档 '+i}));
const returns=data=>({model:'本地模拟 / 长文阅读测试',usage:{},data});
function read(input,requests){
 return {notes:input.materials.filter(p=>!p.registeredNote).map(p=>({id:p.id,claim:'初读仅覆盖准备步骤',limit:p.readingBoundary})),
  select:['D0'],scopeRequests:requests??[],synthesis:'需要定向核实计时方法的校验段。'};
}
let requested;
const inputLog=[];
const invoke=async({input})=>{
 inputLog.push(input);
 if(input.materials){
  const material=input.materials[0];
  requested=material.sectionDirectory.find(s=>s.heading==='目标校验')?.name;
  assert(requested,'目录须给出与问题相符的命名位置');
  return returns(read(input,[{id:'D0',scopes:[requested]}]));
 }
 if(input.notes)return returns({entries:input.notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'方法',tags:['计时']}))});
 const readScope=input.evidence[0].scopes;
 assert.deepEqual(Object.keys(readScope),[requested]);
 assert(readScope[requested].body.includes(hidden));
 assert(!JSON.stringify(input.evidence).includes('文档 1'));
 return returns({question:'如何复核计时？',rationale:'已读取校验段。',support:'复核一致',oppose:'对照不一致',uncertain:'资料不足',
  expectations:input.requirements.map(r=>({key:r.key,expect:'固定条件后对照。'}))});
};
const initial=createWorkflow({experiment:null,invoke});await initial.step({papers,goal:'目标校验'});await initial.step();await initial.step();
const firstInput=inputLog[0],cp=initial.snapshot(),node=cp.database.knowledge[0];
assert(firstInput.materials.every(m=>m.preview.length<=720 && !('abstract' in m) && m.readingBoundary.includes('点名回读')));
assert(firstInput.materials.reduce((n,m)=>n+m.preview.length,0)<=6000);
assert(firstInput.materials.reduce((n,m)=>n+m.sectionDirectory.length,0)<=48);
assert(!JSON.stringify(firstInput).includes(hidden));
assert(cp.audit[0].inputRefs.every(r=>r.endsWith('/preview')));
assert(!node.scopes.abstract_paraphrase);
const chunks=Object.entries(node.scopes).filter(([id])=>id.startsWith('passage_'));
assert(chunks.length>4);assert.equal(node.documentSource.scopeCount,chunks.length);
assert.equal(chunks.map(([,s])=>s.body).join(''),papers[0].abstract);
for(const [,s] of chunks){
 assert.equal(s.body,papers[0].abstract.slice(s.start,s.end));assert(s.body.length<=1200);
 assert(s.anchor && s.sourceRef.endsWith(s.start+':'+s.end));
}
assert(cp.audit.find(c=>c.task==='propose').inputRefs.includes('D0@1/'+requested));
assert.equal(node.scopes.reading_note.coverage,firstInput.materials[0].readingBoundary);
const library=collectLibrary([cp]);
const run=createWorkflow({experiment:null,invoke});
const updated=papers.map((p,i)=>i===1?{...p,abstract:p.abstract+'尾段勘误'}:p);
await run.step({papers:updated,library,goal:'目标校验'});
const latest=inputLog.at(-1);
assert(latest.materials[0].registeredNote);
assert(!latest.materials[1].registeredNote);
assert.equal(latest.materials[1].preview,firstInput.materials[1].preview);
assert.equal(run.snapshot().database.orders[0].reused.length,9);
const names=chunks.map(([k])=>k);
for(const scopes of [names.slice(0,7),['passage_999']]){
 assert(scopes.length===7 || scopes[0]==='passage_999');
 const invalid=createWorkflow({experiment:null,invoke:async({input})=>returns(read(input,[{id:'D0',scopes}]))});
 await assert.rejects(invalid.step({papers}),/上限|无效/);assert.equal(invalid.phase,'intake');
}
console.log('通过 · 十份长文的跨文初读预算、按题选段、真实位置回读、全文指纹复用和取证上限。');

const {readingDocument,readingPreview}=await import('../app/workflow/text-readings.mjs');
const pdf={id:'P',sourceKind:'PDF 原文文本',abstract:'# PDF 第 1 页\n'+('INTRO '.repeat(210))+'\n# PDF 第 7 页\nOriginal table entries\n# PDF 第 8 页\nUnrequested page',coverage:'三页选段'};
const doc=await readingDocument(pdf);
const onPage=readingPreview(pdf,doc,0,1,'核对第 7 页的原表');
assert(onPage.preview.includes('Original table entries'));
assert(!onPage.preview.includes('INTRO')&&!onPage.preview.includes('Unrequested'));
assert(onPage.coverage.includes('PDF 第 7 页'));
assert(onPage.directory.some(s=>s.heading==='PDF 第 7 页'));
assert.equal(readingPreview(pdf,doc,0,1,'p. 7').preview,onPage.preview);
assert(readingPreview(pdf,doc,0,1,'第 900 页').preview.includes('INTRO'));
