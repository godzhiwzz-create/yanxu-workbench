import assert from 'node:assert/strict';
import {researchGraph} from '../app/research/graph.mjs';

async function scenario(choices){
 const events=[],tools=[],paper={id:'W123',title:'Public paper',abstract:'Original abstract'};
 const graph=researchGraph({question:'Find papers',known:[paper],recent:[],note:t=>events.push(t),
  ask:async()=>choices.shift(),search:async q=>{tools.push('search:'+q);return [paper];},
  read:async id=>{tools.push('read:'+id);return paper;},
  register:async papers=>{assert.equal(papers[0],paper);tools.push('register');},
  answer:async state=>{tools.push('answer');return state.trace;}
 });
 const final=await graph.invoke({});
 assert.deepEqual(final.result,final.trace);
 return tools;
}
assert.deepEqual(await scenario([{action:'search',query:'first'},{query:'second'},{ids:['W123']}]),['search:first','search:second','read:W123','register','answer']);
assert.deepEqual(await scenario([{action:'reuse',ids:['W123']}]),['read:W123','register','answer']);
assert.deepEqual(await scenario([{action:'discuss'}]),['answer']);
await assert.rejects(scenario([{action:'reuse',ids:['invented']}]),/目录/);
await assert.rejects(scenario([{action:'search',query:'first'},{query:'second'},{query:'third'}]),/两次/);
for(const action of ['discuss','dispatch']){
 let delegated=0;
 const choice={action,planRef:'P1@1',approvalTurn:'current'};
 const graph=researchGraph({question:'继续吧',known:[],recent:[],experimentDecision:{ref:'P1@1'},note(){},ask:async()=>choice,
  dispatch:async selected=>{assert.deepEqual(selected,choice);delegated++;},answer:async()=>({})});
 await graph.invoke({});assert.equal(delegated,action==='dispatch'?1:0);
}
{
 const {recordResearchDirection}=await import('../app/workflow/research-direction.mjs');
 const {directorDispatchDecision,planDecisionContext}=await import('../app/workflow/plan-dispatch.mjs');
 let persisted={phase:'awaiting_approval',round:1,database:{orders:[]},outputs:{plan:{round:1,revision:1,question:'评估两个基线',protocol:{}}}};
 let issued=[];
 async function turn(question,choice){
  const cp=structuredClone(persisted);
  const graph=researchGraph({question,known:[],recent:[],experimentDecision:planDecisionContext(cp,question),researchDirection:cp.researchDirection,note(){},
   ask:async(_task,input)=>{assert.deepEqual(input.researchDirection,cp.researchDirection);return choice;},
   recordDirection:async args=>{const entry=recordResearchDirection(cp,args,{question});persisted=structuredClone(cp);return entry;},
   dispatch:async args=>issued.push(directorDispatchDecision(planDecisionContext(cp,question),cp,args)),answer:async()=>({})});
  await graph.invoke({});
  (cp.discussionLog??=[]).push({id:'Q'+((cp.discussionLog||[]).length+1),actor:'researcher',question,answer:'已记录'});
  persisted=structuredClone(cp);
 }
 await turn('这个比较先暂停',{action:'discuss',researchDirection:{direction:'比较基线',mode:'paused'}});
 assert.equal(persisted.researchDirection.mode,'paused');assert.equal(issued.length,0);
 await assert.rejects(turn('说说第一种方法',{action:'dispatch',planRef:'P1@1',scope:'execute'}),/暂停/);
 assert.equal(issued.length,0);
 await turn('原方向继续，你安排',{action:'dispatch',planRef:'P1@1',scope:'execute',researchDirection:{direction:'比较基线',mode:'proceed'}});
 assert.equal(persisted.researchDirection.sourceTurn,'Q2');
 assert.equal(issued.length,1);assert.equal(issued[0].sourceTurn,'Q2');assert.equal(issued[0].scope,'execute');
}
for(const action of ['revise_direction','design_experiment']){
 let revisions=0,designs=0;
 const initial={ref:'P1@1',phase:'awaiting_approval',better:'lower'};
 const updated={ref:'P1@2',phase:'awaiting_approval',better:'higher',proposal:'比较候选效用'};
 const choices=[{action,planRef:initial.ref,better:'higher'},{action:'dispatch',scope:'execute',planRef:updated.ref}];
 const graph=researchGraph({question:'按效用越高越好推进',known:[],recent:[],experimentDecision:initial,note(){},
  ask:async(_task,inputs)=>{if(choices.length===1)assert.deepEqual(inputs.experimentDecision,updated);return choices.shift();},
  reviseDirection:async choice=>{assert.equal(choice.better,'higher');revisions++;return updated;},
  designExperiment:async()=>{designs++;return updated;},
  dispatch:async choice=>assert.equal(choice.planRef,updated.ref),answer:async s=>s.trace});
 const {result}=await graph.invoke({});
 assert.equal(revisions,action==='revise_direction'?1:0);assert.equal(designs,action==='design_experiment'?1:0);
 assert.match(result[0],/P1@2/);assert.match(result[1],/执行/);
}
console.log('通过 · LangGraph 文献检索、改写、复用、普通对话、越界引用及有限重试。');

const {searchPapers,openPaper}=await import('../app/research/literature.mjs');
const realFetch=globalThis.fetch;
const hosts=[];
let arxivAvailable=true,hubAvailable=true;
try{
 globalThis.fetch=async url=>{
  const host=new URL(url).hostname;
  hosts.push(host);
  if(host==='api.openalex.org')return new Response(null,{status:429,headers:{'Retry-After':'60'}});
  if(host==='export.arxiv.org')return arxivAvailable?
   new Response('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/1803.10122v1</id><title>World &amp; models</title><published>2018-03-27</published><summary>Test abstract</summary></entry></feed>'):
   new Response(null,{status:503});
  if(host==='huggingface.co'&&hubAvailable)return Response.json([{paper:{id:'1803.10122',title:'World Models',summary:'Test abstract',publishedAt:'2018-03-27'}}]);
  return new Response(null,{status:404});
 };
 const attemptedSources=[];
 const [arxiv]=await searchPapers('world models',undefined,undefined,name=>attemptedSources.push(name));
 assert.deepEqual(attemptedSources,['OpenAlex','arXiv']);
 assert.equal(arxiv.title,'World & models');assert.equal(arxiv.pdf,'https://arxiv.org/pdf/1803.10122v1');
 assert.deepEqual(hosts,['api.openalex.org','export.arxiv.org']);
 arxivAvailable=false;
 const [hub]=await searchPapers('World Models');
 assert.equal(hub.source,'Hugging Face Papers');assert.equal(hub.year,2018);
 assert.equal(hosts.filter(h=>h==='api.openalex.org').length,1);
 const abstract=await openPaper(hub);
 assert.equal(abstract.sourceKind,'论文索引摘要');assert.match(abstract.coverage,/Hugging Face Papers.*404/);
 hubAvailable=false;
 await assert.rejects(searchPapers('world models'),/OpenAlex.*arXiv.*503.*Hugging Face Papers.*404/);
}finally{globalThis.fetch=realFetch;}
console.log('通过 · 限流切源、冷却、开放 PDF 地址、摘要来源及全部来源失败。');

const {queuePapers,workPaperQueue,syncRegisteredPaper}=await import('../app/opencode/paper-queue.mjs');
let project={cp:{},papers:[{id:'A',title:'First',original:'pdf'}]};
queuePapers(project,['First','Second','Third','Second']);
const jobs=[],imports=[];
let down=true;
const deps={signal:new AbortController().signal,note(){},save(){},delay:async()=>{},search:async title=>{
 jobs.push(title);
 if(title==='Third'&&down)throw Error('fetch failed');
 return [{title,id:title}];
},importPaper:async key=>{
 imports.push(key);
 project.papers=project.papers.filter(p=>p.id!==key);
 const paper={id:key,title:key==='A'?'First':key,original:key==='Second'&&down?null:'pdf',coverage:'只取得摘要'};
 project.papers.push(paper);
 (project.cp.readingRuns??=[]).push({database:{knowledge:[{id:key,revision:1,scopes:{reading_note:{}}}],orders:[{id:'K1',status:'accepted',sourceRefs:[paper],report:{materials:[{id:key,revision:1}]}}]}});
}};
await workPaperQueue({...deps,project});
assert.deepEqual(project.cp.paperQueue.map(r=>r.status),['full','abstract','pending']);
const {verifiedPaperProgress}=await import('../app/opencode/verified-progress.mjs');
const partial=verifiedPaperProgress(project,project.cp.paperQueue);
assert.match(partial,/1 篇已有原件，1 篇已有摘要。尚待登记 1 篇/);
assert.match(partial,/《First》、《Second》/);assert(!partial.includes('Third'));
assert.equal(jobs.filter(t=>t==='Third').length,2);
project=JSON.parse(JSON.stringify(project));down=false;
await workPaperQueue({...deps,project});
assert.deepEqual(project.cp.paperQueue.map(r=>r.status),['full','full','full']);
assert.equal(imports.filter(key=>key==='A').length,1);assert.equal(jobs.filter(t=>t==='Second').length,1);
console.log('通过 · 批次逐篇记账、网络重试、摘要升级、重开后跳过已完成论文。');

// A restored row can refer to one of several works with the same title.
const twinTitle='Two works, one title';
const [firstTwin,secondTwin]=['A','B'].map(id=>({id,title:twinTitle,original:id+'-original'}));
const twins={papers:[firstTwin,secondTwin],cp:{paperQueue:[{title:twinTitle,status:'pending'}]}};
const twinImports=[];
const twinDeps={...deps,project:twins,search:async()=>assert.fail('两份材料均在本地'),importPaper:async key=>{
 twinImports.push(key);
 const source=twins.papers.find(p=>p.id===key);
 (twins.cp.readingRuns??=[]).push({database:{knowledge:[{id:key,revision:1,scopes:{reading_note:{}}}],
  orders:[{id:'K1',status:'accepted',sourceRefs:[source],report:{materials:[{id:key,revision:1}]}}]}});
}};
await workPaperQueue(twinDeps);
assert.match(twins.cp.paperQueue[0].error,/同名/);
assert.deepEqual(twinImports,[]);
assert.equal(syncRegisteredPaper(twins,secondTwin),false);
queuePapers(twins,[],undefined,['B','A','B']);
await workPaperQueue(twinDeps);
assert.deepEqual(twinImports,['B','A']);
assert.deepEqual(twins.cp.paperQueue.map(row=>[row.key,row.status]),[['B','full'],['A','full']]);
syncRegisteredPaper(twins,firstTwin);
await workPaperQueue(twinDeps);
assert.deepEqual(twinImports,['B','A']);
assert.deepEqual(twins.cp.paperQueue.map(row=>row.key),['B','A']);
const {paperState,applyPaperChanges}=await import('../app/opencode/batch-updates.mjs');
const savedTwins=structuredClone(twins);
const beforeFork=structuredClone(paperState(twins));
twins.cp.paperQueue[1].error='worker progress';
applyPaperChanges(savedTwins,beforeFork,paperState(twins));
assert.deepEqual(savedTwins.cp.paperQueue.map(row=>row.key),['B','A']);
const selection=structuredClone(savedTwins);
selection.cp.paperQueue[0]={title:twinTitle,status:'pending'};
const fork=structuredClone(selection);
const beforeChoice=structuredClone(paperState(selection));
queuePapers(selection,[],undefined,['B']);
Object.assign(fork.cp.paperQueue[0],{key:'A',status:'full'});
applyPaperChanges(selection,beforeChoice,paperState(fork));
assert.deepEqual(selection.cp.paperQueue.map(row=>row.key),['B','A']);
console.log('通过 · 同名材料分单、历史题名续办、后台旧快照不覆盖前台已选论文。');

const attempts=[];
try{
 globalThis.fetch=async url=>{
  attempts.push(String(url));
  return new Response(null,{status:403});
 };
 await openPaper({id:'fixture',title:'Example',url:'https://example.org',abstract:'abstract',pdf:'https://arxiv.org/pdf/1234.56789',alternatePdfs:['https://unverified.example/paper.pdf','https://proceedings.mlr.press/test/paper.pdf']});
 assert.deepEqual(attempts,['https://arxiv.org/pdf/1234.56789','https://proceedings.mlr.press/test/paper.pdf']);
}finally{globalThis.fetch=realFetch;}
