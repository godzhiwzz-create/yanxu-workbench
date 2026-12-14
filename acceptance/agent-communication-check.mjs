// Verify the actual preparation dispatcher against a blocked receipt and a restored checkpoint.
import assert from 'node:assert/strict';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkPythonSyntax} from '../app/opencode/python-syntax.mjs';
import {inspectHostMemory} from '../app/opencode/local-hardware.mjs';
import {memoryFacts} from '../app/workflow/memory-facts.mjs';
import {registerMaintenanceTool} from '../app/opencode/maintenance.mjs';
import {readBoardDetail} from '../app/workflow/board.mjs';
import {environmentBoardOrder,experimentBoard} from '../app/workflow/experiment-board.mjs';
import {backup, unpack, storeOriginal} from '../app/opencode/backup.mjs';
import {openRuntime} from '../app/opencode/runtime.mjs';
import {registerDelegationTools} from '../app/opencode/delegation-tools.mjs';
import {createStore} from '../app/workflow/store.mjs';
import {resolveBoardHistory} from '../app/workflow/board-history.mjs';
import {appendCommit} from '../app/workflow/commits.mjs';
import {preparePlan, dispatchView, dispatchImplementation} from '../app/workflow/plan-dispatch.mjs';
import {directorMessage, citedReferences, citationProblem} from '../app/opencode/role-messages.mjs';
import {checkAnswerCitations,finishCitations} from '../app/opencode/answer-citations.mjs';
import {deliverDiscussion} from '../app/opencode/discussion-delivery.mjs';
import {indexAbstractRef} from '../app/opencode/evidence-cache.mjs';
import {registerEvidenceTools} from '../app/opencode/evidence-tools.mjs';
import {verifiedProgress} from '../app/opencode/verified-progress.mjs';

// A real tool may have returned only environment evidence before a prospective research answer.
const environmentEvidence=new Set(['X:host-job/example/environment/1']);
const prospective={requireEvidence:false};
const rationale='先比较配对耗时差的均值，误判率要等模拟后再看。';
assert.equal(citationProblem(rationale,[],environmentEvidence,prospective),null);
assert.equal(citationProblem('待核 [ref]',[],environmentEvidence,prospective),'missing_reference');
assert.equal(citationProblem('[X:unread]',['X:unread'],environmentEvidence,prospective),'unread_reference');
assert.equal(citationProblem(rationale,[],environmentEvidence),'missing_reference');

// A repair may neither redirect a fixed digest nor hide an added citation in Markdown.
{
 const archivedEvidence={},checkpoint={archivedEvidence};
 function abstract(n){
  const origin={paper:'p'+n,scope:'abstract'},source='https://example.org/'+n;
  const data={title:'同名论文',source,sourceRef:source,sourceKind:'论文索引摘要',body:'摘要 '+n};
  const ref=indexAbstractRef(origin,data);
  archivedEvidence[ref]={ref,kind:'scope',origin,data};
  return ref;
 }
 const first=abstract(131),second=abstract(184),other=abstract(300);
 const prefix='X:read/index-b90c';
 assert(first.startsWith(prefix)&&second.startsWith(prefix)&&!other.startsWith(prefix));
 const supplied=new Set([first,other]);
 // Preserve all eleven positions in the draft, even when identical markers also appear as examples.
 const refs=Array.from({length:11},(_,i)=>abstract(500+i));
 const wrapped=refs.map(ref=>'[ref:'+ref+']');
 const draft=wrapped.map((marker,i)=>'第 '+(i+1)+' 项。'+marker).join('\n\n');
 const batch=await finishCitations({answer:draft,checkpoint,supplied:new Set(refs)},()=>assert.fail('无需模型补救'));
 assert.equal(batch.problem,null);
 assert.equal(batch.answer,draft.replaceAll('[ref:','['));
 assert.deepEqual(batch.cited,refs);
 const readingLog=['search_papers','read_paper · paper_key_not_found','read_paper','queue_papers'];
 const input={checkpoint,supplied:new Set(refs),answer:draft};
 assert.deepEqual(deliverDiscussion(input,readingLog),batch);
 const good='两组的比较条件不同。'+wrapped[0],bad='不可采用的比较 [ref:X:read/unavailable/section]';
 for(const answer of [good+'\n\n'+bad,good+'\n'+bad,'| 判断 |\n| --- |\n| '+good+' |\n| '+bad+' |',
  '- '+good+'\n- '+bad,'- '+good+'\n- 另一条 [X:missing]']){
  const result=deliverDiscussion({...input,answer},readingLog);
  assert.equal(result.provisional,true);
  assert.deepEqual(result.cited,[refs[0]]);
  assert.match(result.answer,/两组的比较条件不同/);
  assert.doesNotMatch(result.answer,/不可采用|X:missing|unavailable/);
  if(answer.startsWith('|'))assert.match(result.answer,/\| 判断 \|\n\| --- \|\n\| 两组/);
  const preparing={...input,answer,checkpoint:{...checkpoint,researchDirection:{mode:'prepare'}}};
  assert.deepEqual(deliverDiscussion(preparing,[...readingLog,'record_direction']).cited,[refs[0]]);
  assert.equal(deliverDiscussion({...input,answer},[...readingLog,'record_direction']),null);
  assert.equal(deliverDiscussion({...input,answer},[...readingLog,'run_host_job']),null);
  assert.equal(deliverDiscussion({...input,answer,supplied:new Set([...refs,'L1:R1/executionReceipt'])},readingLog),null);
 }
 assert.equal(deliverDiscussion({...input,answer:'提高了 42%'},readingLog),null);
 assert.equal(deliverDiscussion({...input,answer:bad},readingLog),null);
 for(const retainedCitations of [false,true]){
  const history={...checkpoint,discussionLog:[{outcome:'partial',retainedCitations,cited:[refs[0]],supplied:refs}]};
  const reuse=answer=>checkAnswerCitations({answer,checkpoint:history,supplied:new Set()});
  assert.equal(reuse(good).problem,retainedCitations?null:'unread_reference');
  assert.equal(reuse(wrapped[1]).problem,'unread_reference');
 }
 const protectedText=['`'+wrapped[0]+'`','~~~\n'+wrapped[0]+'\n['+first+']\n~~~',
  wrapped[0]+'(https://example.org/)', '[X:unread](https://example.org/)',
  '\\[ref:'+refs[0]+'\\]','[ref:普通说明] [普通文字] ref:'+second].join('\n\n');
 const mixed=checkAnswerCitations({answer:protectedText+'\n\n正文 '+wrapped[0],checkpoint,supplied:new Set(refs)});
 assert.equal(mixed.answer,protectedText+'\n\n正文 ['+refs[0]+']');
 assert.deepEqual(mixed.cited,[refs[0]]);
 assert.equal(mixed.problem,null);
 const example=checkAnswerCitations({answer:protectedText,checkpoint,supplied:new Set(refs)});
 assert.equal(example.answer,protectedText);
 assert.deepEqual(example.cited,[]);
 assert.equal(example.problem,'missing_reference');
 for(const marker of ['[ REF ： '+first+' ]','[ref: '+first+']','[ '+first+' ]','[ref:'+first.slice(0,22)+'…/abstract]']){
  const checked=checkAnswerCitations({answer:marker,checkpoint,supplied});
  assert.equal(checked.problem,null);
  assert.equal(checked.answer,'['+first+']');
  assert.deepEqual(checked.cited,[first]);
 }
 const previous={...checkpoint,discussionLog:[{supplied:[second],cited:[second]}]};
 const followUp={answer:'[ref：'+second+']',checkpoint:previous,supplied:new Set()};
 assert.deepEqual(checkAnswerCitations(followUp).rechecked,[second]);
 assert.equal(checkAnswerCitations({...followUp,checkpoint}).problem,'unread_reference');
 for(const marker of ['[ref:'+prefix+'.../abstract]','[ref:'+second+']','[ref:X:missing]']){
  const checked=checkAnswerCitations({answer:'已核 ['+first+']，待核 '+marker,checkpoint,supplied});
  assert.equal(checked.problem,'unread_reference');
 }
 const order=checkAnswerCitations({answer:'[ref： K1#/notes/0 ]',checkpoint,supplied:new Set(['K1#/notes/0'])});
 assert.equal(order.answer,'[K1#/notes/0]');
 assert.equal(order.problem,null);
 const repair=(answer,anchor)=>finishCitations({answer,checkpoint,supplied},
  ()=>JSON.stringify({edits:[{anchor,ref:other}]}));
 for(const anchor of ['['+prefix+'.../abstract]','['+second+']']){
  const answer='原文。'+anchor;
  const checked=await repair(answer,anchor);
  assert.equal(checked.problem,'unread_reference');
  assert.equal(checked.answer,answer);
 }
 for(const answer of ['例子 `marker`','~~~\nmarker\n~~~','[marker](https://example.org)',
   '[来源](https://example.org/marker)','见 https://example.org/marker/item']){
  const checked=await repair(answer,'marker');
  assert.equal(checked.problem,'missing_reference');
  assert.equal(checked.answer,answer);
 }
 for(const [answer,anchor] of [['可核实。','可核实。'],['可核实。 [ref]','[ref]']]){
  const checked=await repair(answer,anchor);
  assert.equal(checked.problem,null);
  assert.equal(checked.answer,'可核实。 ['+other+']');
 }

 // A corrupted cache must not be reported as a successful read, even in the partial response.
 const legacy='X:read/trial/ERR/passage_1';
 archivedEvidence[legacy]={ref:legacy,kind:'scope',data:{body:'历史原段'}};
 archivedEvidence[first].data.body='已修改的摘要';
 assert.equal(checkAnswerCitations({answer:'['+first+']',checkpoint,supplied}).problem,'unread_reference');
 const delivered=new Set(),project={cp:checkpoint};
 let read;
 registerEvidenceTools({directorTool(){},researchTool(){},sharedTool(name,description,schema,handler){
  if(name==='read_evidence')read=handler;
 }},{project},delivered);
 const delivery={afterReply:callback=>callback(true)};
 await assert.rejects(read({refs:[other,first]},delivery),/索引摘要与保存的引用不一致/);
 assert.equal(delivered.size,0);
 await read({refs:[other,legacy]},delivery);
 assert.deepEqual([...delivered],[other,legacy]);
 const partial=verifiedProgress({project,op:'fixture',supplied,before:new Map(),paperCount:3});
 assert.deepEqual(partial.cited,[other]);
 assert(!partial.answer.includes(first));
 assert.match(partial.answer,/3 篇论文列入精读清单/);
}

const question = '同一测量条件下，方法 B 能否更快？';
const planRef = 'P1@1';
const papers = Array.from({length: 50}, (_, i) => ({
  id: 'paper-' + i, title: '论文 ' + i, abstract: '只保存在原件的长篇段落',
}));
const cp = {
  format: 'research-flow/1', phase: 'awaiting_data', round: 1, database: createStore().snapshot(), audit: [],
  outputs: {plan: {round: 1, revision: 1, question, requirements: ['逐行给出配对差值']}},
  paperQueue: papers.map(paper => ({title: paper.title, status: 'pending', error: '历史检索错误'})),
  pendingReadings: papers.map(paper => ({paper})),
  discussionLog: [{question, answer: '上轮讨论已达成一致'}],
};
let project = {goal: question, papers, cp};
const message = directorMessage(project, '先讨论一下', null);
assert.deepEqual(message.directoryTotals, {paperQueue: 50, materials: 50, readingsAwaitingRegistration: 50});
assert.equal(message.paperQueue.length, 8);
assert.equal(message.materials.length, 8);
assert.equal(message.readingsAwaitingRegistration.length, 8);
assert.equal(message.materials.at(-1).id, 'paper-49');
assert(!JSON.stringify(message).includes('原件的长篇段落'));
assert(!JSON.stringify(message).includes('历史检索错误'));
assert.equal(message.recent.length, 1);
assert.equal(message.recent[0].actor,'researcher');
const restoredContext=directorMessage({...project,cp:{...cp,phase:'role_hold',handoff:{
  outcome:'blocked',reason:'测量列缺单位',nextOwner:'experiment',nextAction:'核对列定义',
  evidence:['只在按需展开时交付的原件']
},discussionLog:[...cp.discussionLog,{actor:'system',question:'后台入库完成',answer:'已经登记三篇'}]}},'接着上次',null);
assert.equal(restoredContext.recent.at(-1).actor,'system');
assert.equal(restoredContext.handoff.nextOwner,'experiment');
assert.equal(restoredContext.handoff.nextAction,'核对列定义');
assert(!JSON.stringify(restoredContext).includes('只在按需展开时交付的原件'));
assert.deepEqual(directorMessage({...project, hostSessions: {director: 'existing'}}, '', null).recent, []);
assert.deepEqual(citedReferences('原段 [X:library/ed/section_1] 与回执 [R1/protocol]。同上 [R1/protocol]。'),
  ['X:library/ed/section_1', 'R1/protocol']);

// An older round can prove a historical execution but cannot establish a new round's status.
const {reviewDirectorAnswer}=await import('../app/workflow/discussion-facts.mjs');
{
 const oldRun={id:'R1',to:'resources',round:1,planRef:'P1@1',report:{executionReceipt:{finishedAt:'fixture'}}};
 const checkpoint={...cp,outputs:{plan:{...cp.outputs.plan,revision:2,protocol:{executor:'unconfigured'}}},
  database:{...cp.database,orders:[oldRun],experiments:[{id:'E1',round:1,planRef:'P1@1'}]},
  researchDirection:{direction:'先做一个单种子试跑',mode:'proceed'}};
 const completed={id:'smoke',title:question,attempt:1,status:'succeeded',capability:'python.experiment',owner:'experiment',receiptRef:'X:host-job/study/smoke/1'};
 const probe={...completed,id:'probe',capability:'python.diagnostic',owner:'resources',receiptRef:'X:host-job/study/probe/1'};
 const state=jobs=>directorMessage({...project,cp:checkpoint,hostJobs:jobs},'实验进度如何？',null).execution;
 const probeOnly=state([probe,{...completed,status:'running',receiptRef:null}]);
 assert.equal(probeOnly.completedHostExperiments,0);assert(!probeOnly.latestIndependentExperiment);
 const probeReply=reviewDirectorAnswer({answer:'本轮训练已完成。',question:'执行状态如何？',cited:[],checkpoint,hostJobs:[probe]});
 assert.match(probeReply,/正式方案 P1@2 尚无已完成的执行回执/);assert(!probeReply.includes('独立实验已有完成回执'));
 const mixed=state([probe,completed]);
 assert.equal(mixed.completedHostExperiments,1);assert.equal(mixed.latestIndependentExperiment.receiptRef,completed.receiptRef);
 assert.deepEqual(mixed.formalPlan,{ref:'P1@2',phase:'awaiting_data',executor:'unconfigured',completedRuns:0,archives:0});
 const explicit={...checkpoint,database:{...checkpoint.database,
  orders:[oldRun,{id:'W2',planRef:'P1@2'},{...oldRun,id:'R2',planRef:undefined,parentId:'W2'}],
  experiments:[{id:'E2',orderId:'W2'}]}};
 const versioned=directorMessage({...project,cp:explicit,hostJobs:[completed]},'两版分别完成了什么？',null).execution.formalPlan;
 assert.equal(versioned.completedRuns,1);assert.equal(versioned.archives,1);
 const board=experimentBoard({...project,cp:checkpoint,hostJobs:[probe,completed]});
 assert.equal(board.direction.topic,'先做一个单种子试跑');
 assert.equal(board.plan.ref,'P1@2');assert.match(board.decision.text,/正式方案 P1@2.*实验输入/);
 const answer=reviewDirectorAnswer({answer:'本轮训练已完成。',question:'执行状态如何？',cited:[],checkpoint,hostJobs:[probe,completed]});
 assert.match(answer,/独立实验.*第 1 次执行已完成/u);assert.match(answer,/正式方案 P1@2 有 0 份执行回执、0 项归档实验。该版方案待配置执行器、待补实验输入/u);
}
const previousRun={round:2,database:{experiments:[],orders:[{to:'resources',round:1,report:{executionReceipt:{finishedAt:'fixture'}}}]}};
const review=(answer,question='实验进展如何？')=>reviewDirectorAnswer({answer,question,cited:[],checkpoint:previousRun});
assert.match(review('本项目实验已完成。'),/^本项目记录了 1 份已完成执行回执.*累计执行回执 1 份/s);
assert.match(review('本轮训练已完成。'),/^本轮尚无已完成的执行回执或归档实验。.*本轮已完成执行回执 0 份/s);
assert.equal(review('本次实验已完成。','外部论文的实验怎么样？'),'本次实验已完成。');
assert.equal(review('如果本轮训练已完成，可比较两项指标。'),'如果本轮训练已完成，可比较两项指标。');
for(const reply of ['本轮实验顺利完成。','本轮评测提前完成了。','本次复算完成。']){
  const stored=review(reply);
  assert(!stored.includes(reply));assert.match(stored,/尚无已完成的执行回执或归档实验/);
}
for(const reply of ['本轮实验的代码已完成。','本轮实验尚未完成。','本轮实验准备工作已完成。']){
  assert(review(reply).startsWith(reply));
}
assert.match(review('来信写道：“本轮实验顺利完成。”待查。'),/^来信写道：“本轮实验顺利完成。”待查。$/);

// Only a single trailing source can supply earlier sentences in the same paragraph.
const tableA='X:read/a/err/passage_003',tableB='X:read/b/err/passage_003';
const bodies={[tableA]:'误差越低越好；基线20，候选25。',[tableB]:'误差越低越好；基线80，候选60。'};
const judge=(answer,cited)=>reviewDirectorAnswer({answer,cited,checkpoint:previousRun,question:'请核查原表。',
 read:ref=>({kind:'scope',data:{body:bodies[ref]}})});
const firstClaim='表4显示候选误差下降75%。';
assert.match(judge(firstClaim+'本轮实验已经跑完了。 ['+tableA+']',[tableA]),/基线为 20，候选为 25，相对基线上升 25%/);
const tableCitation=' ['+tableA+']';
for(const metric of ['“候选误差”','「候选误差」','"候选误差"','`候选误差`']){
  const stored=judge('表4显示'+metric+'下降75%。'+tableCitation,[tableA]);
  assert(!stored.includes('75%'));assert.match(stored,/基线为 20，候选为 25，相对基线上升 25%/);
  const correct='表4显示'+metric+'上升25%。'+tableCitation;
  assert.equal(judge(correct,[tableA]),correct);
}
for(const attributed of ['来信写道：“候选误差下降75%。”待查。','作者转述：候选误差下降75%。','如果“候选误差”下降75%，需要查分母。']){
  const mixed=judge(attributed+'表4显示“候选误差”下降75%。'+tableCitation,[tableA]);
  assert(mixed.startsWith(attributed));assert(mixed.endsWith('原表基线为 20，候选为 25，相对基线上升 25%。'+tableCitation));
}
const separate=judge(firstClaim+'\n\n另一个研究的依据。 ['+tableB+']',[tableB]);
assert(!separate.includes('候选为 60'));assert.match(separate,/数值解读待核/);
const ambiguous=judge(firstClaim+'两组出处。 ['+tableA+'] ['+tableB+']',[tableA,tableB]);
assert(!ambiguous.includes('候选为 25'));assert.match(ambiguous,/数值解读待核/);

// An overview receipt only supplies an index abstract. Keep its actual comparisons and clickable evidence together.
{
  const index='X:read/index-'+'a'.repeat(64)+'/abstract',link=' ['+index+']';
  const check=answer=>reviewDirectorAnswer({answer,cited:citedReferences(answer),checkpoint:previousRun,
    read:ref=>({kind:'scope',ref,data:ref===index?{sourceKind:'论文索引摘要',body:'报告了误差和延迟。'}:{body:bodies[ref]}})});
  const reply='1. 误差下降 20%，延迟减少 3 ms。'+link;
  const stored=check(reply);
  assert(stored.startsWith(reply));
  assert.match(stored,/关于「误差下降 20%」、「延迟减少 3 ms」，这里只引用了论文摘要 .*核实比较条件和具体数值/u);
  assert.deepEqual(citedReferences(stored.slice(reply.length)),[index]);
  assert.doesNotMatch(stored,/数值解读待核|回读位置/u);
  for(const text of ['1. 候选方案更快。','（2）DINOv2 用于变化检测。','表 3 列出基线。',link+' 比较候选方案。']){
    const answer=text+link;
    assert.equal(check(answer),answer);
  }
  assert.match(check('图 2 中延迟降低 0.5 ms。'+link),/只引用了论文摘要/u);
  const mixed=check('延迟降低 0.5 ms。'+link+tableCitation);
  assert.match(mixed,/数值解读待核/u);
  assert.doesNotMatch(mixed,/只引用了论文摘要/u);
}

// Start with fifty healthy catalogue entries, one historical missing original and one stale parent link.
const auditHome=await mkdtemp(join(tmpdir(),'yanxu-order-fixture-'));
try{
  const hash=await storeOriginal(auditHome,Buffer.from('%PDF-1.4\nhealthy'));
  const workspace={...project,papers:papers.map(p=>({...p,original:hash})),cp:structuredClone(cp)};
  workspace.cp.readingRuns=[{database:{orders:[{id:'K1',sourceRefs:[{id:'prior-edition',original:'a'.repeat(64)}]}]}}];
  const store=createStore(workspace.cp.database);
  for(let n=1;n<=12;n++){
    store.issue({id:'W'+n,from:'director',to:'experiment',goal:'合成工单',...(n===1?{parentId:'absent'}:{})});
  }
  workspace.cp.database=store.snapshot();
  let packet,calls=0;
  const inspect=registerMaintenanceTool(()=>{},{home:auditHome,project:workspace,save(){},invoke:async({role,input,receipt})=>{
    assert.equal(role,'maintenance');packet=input;calls++;
    const data={order:input.order,priority:input.candidates[0]?.key??null};
    receipt.check(data);return {data};
  }});
  const original=await inspect({scope:'originals'});
  assert.deepEqual(packet.totals,{originals:2});
  assert.equal(packet.candidates.length,1);
  assert(!JSON.stringify(packet).includes('paper-49'));
  assert(!JSON.stringify(packet).includes('长篇段落'));
  assert(!JSON.stringify(packet).includes('历史检索错误'));
  assert.match(original.summary,/prior-edition/);
  assert.match(original.summary,/原件缺失/);
  const links=await inspect({scope:'handoffs'});
  assert.deepEqual(packet.totals,{orders:13});
  assert.equal(packet.candidates.length,1);
  assert(!JSON.stringify(packet).includes('prior-edition'));
  assert.match(links.summary,/W1.*父工单 absent 缺失/);
  const {data}=readBoardDetail(workspace.cp,links.id+'/report');
  assert.equal(data.openCount,12);assert.equal(data.issueCount,1);assert.equal(data.items.length,13);
  assert.deepEqual((await inspect({scope:'handoffs'})),links);
  assert.equal(calls,2);
  assert.equal(workspace.cp.database.experiments.length,0);
  assert.equal(workspace.cp.phase,cp.phase);
}finally{await rm(auditHome,{recursive:true,force:true});}

assert.deepEqual(citedReferences('[K1#/notes/0] [E1] [intake/id/abstract] [localFacts/batch/1] [自定义引用] [普通文本]',new Set(['自定义引用'])),
  ['K1#/notes/0','E1','intake/id/abstract','localFacts/batch/1','自定义引用']);

assert.deepEqual(citedReferences('[timing.v2@1/abstract_paraphrase] [计时窗口.v2@1/reading_note] [K1#/notes/0] [普通标题]'),
  ['timing.v2@1/abstract_paraphrase','计时窗口.v2@1/reading_note','K1#/notes/0']);

// The same free-page sample can accompany different pressure levels or no pressure reading.
const legacyMac={platform:'darwin',totalMemoryBytes:32*2**30,freeMemoryBytes:1530000000};
{
 const osApi={totalmem:()=>legacyMac.totalMemoryBytes,freemem:()=>legacyMac.freeMemoryBytes};
 const probe=(platform,options={})=>inspectHostMemory({osApi,platform,...options});
 for(const [level,pressure] of [['1','normal'],['2','warning'],['4','critical'],['0',null],['3',null],['',null]]){
  const mac=await probe('darwin',{execute:async(file,args)=>{
   assert.equal(file,'/usr/sbin/sysctl');assert.deepEqual(args,['-n','kern.memorystatus_vm_pressure_level']);
   return {stdout:level+'\n'};
  }});
  assert.equal(mac.memoryPressure,pressure);
  assert.equal(mac.availableMemoryBytes,null);
  assert.equal(mac.freeMemoryGiB,1.42);
  assert.equal(mac.totalMemoryGiB,32);
  assert.match(mac.memorySummary,/内存总量 32 GiB.*系统可用内存未知.*瞬时空闲 1.42 GiB/);
  assert.match(mac.memoryGuidance,/不得仅凭空闲值.*限制实验.*预算/);
 }
 const unavailable=async()=>{throw Error('不可读取');};
 const restricted=await probe('darwin',{execute:unavailable});
 assert.equal(restricted.memoryPressure,null);assert.equal(restricted.freeMemoryBytes,legacyMac.freeMemoryBytes);
 await assert.rejects(probe('darwin',{execute:unavailable,signal:AbortSignal.abort()}),{name:'AbortError'});
 const linux=await probe('linux',{read:async()=>'MemFree: 0 kB\nMemAvailable: 8388608 kB\nCached: 1048576 kB\n'});
 assert.equal(linux.freeMemoryBytes,0);assert.equal(linux.availableMemoryGiB,8);assert.equal(linux.memoryPressure,null);
 assert.equal((await probe('linux',{read:async()=>'MemFree: 2048 kB\nCached: 4096 kB'})).availableMemoryBytes,null);
 assert.equal((await probe('linux',{read:unavailable})).availableMemoryBytes,null);
 assert.equal(memoryFacts({...legacyMac,platform:'linux'}).availableMemoryBytes,null);
 const win=await probe('win32');
 assert.equal(win.freeMemoryBytes,null);assert.equal(win.availableMemoryGiB,1.42);
 assert.equal((await probe('unknown')).availableMemoryBytes,null);
 assert.equal(environmentBoardOrder({facts:{device:legacyMac}}).facts.device.availableMemoryBytes,null);
}

for (const outcome of ['blocked', 'decision']) {
  project = {...project, cp: structuredClone(cp)};
  let checkpoint, attempts = 0, codeCalls = 0;
  async function invoke({role, input}) {
    assert.deepEqual(input.order, {id: role === 'resources' ? 'RP1-1' : 'WP1-1', from: 'director', to: role, scope: 'prepare'});
    assert.equal(input.planRef, planRef);
    if (role === 'experiment') {
      codeCalls++;
      return {data: {summary: '已准备代码', code: 'print(1)'}};
    }
    assert.equal(input.device.logicalCpus, 2);
    assert.equal(input.device.totalMemoryGiB,32);
    assert.equal(input.device.availableMemoryBytes,null);
    if (++attempts === 1) {
      return {data: {outcome, reason: '申请的设备尚未到位', nextAction: '核对备用机', summary: '已有一部分信息'}};
    }
    assert.match(input.previousBlock, /申请的设备尚未到位/);
    return {data: {summary: '备用机已核对'}};
  }
  const run = () => preparePlan({project, ref: planRef, invoke, checkPythonSyntax:async()=>({syntax:'passed',runtime:'测试检查器',executed:false}), inspect: async () => ({logicalCpus: 2,...legacyMac}),
    save() { checkpoint = JSON.stringify(project.cp); }});
  await assert.rejects(run(), /申请的设备尚未到位/);
  assert.deepEqual(dispatchView(project.cp).rows.map(row => row.status), ['delivered', 'blocked']);
  assert.equal(project.cp.database.orders.find(row => row.to === 'resources').report, undefined);
  assert.match(dispatchView(project.cp).rows[1].summary, /核对备用机/);
  project = {...project, cp: JSON.parse(checkpoint)};
  await run();
  assert.deepEqual(dispatchView(project.cp).rows.map(row => row.status), ['delivered', 'delivered']);
  assert.equal(project.cp.phase, 'awaiting_data');
  assert.equal(project.cp.database.experiments.length, 0);
  assert.equal(attempts, 2);
  assert.equal(codeCalls, 1);
  const prep=project.cp.database.orders.find(order=>order.to==='resources');
  assert.match(prep.report.summary,/2 个逻辑核/);
  assert.match(prep.report.summary,/未启动实验/);
  assert.equal(prep.report.assessment,'备用机已核对');
  // Old model prose may overstate execution; a restored preparation card still reports its actual scope.
  prep.report.summary='已完成远端四卡训练并释放资源。';
  assert(!dispatchView(project.cp).rows.find(row=>row.role==='resources').summary.includes('四卡'));
  prep.report.summary='可用内存 1.4 GiB';
  const before=JSON.stringify(project.cp);
  const detail=readBoardDetail(project.cp,'RP1-1/device').data;
  assert.equal(detail.freeMemoryBytes,legacyMac.freeMemoryBytes);
  assert.equal(detail.availableMemoryBytes,null);
  for(const summary of [dispatchView(project.cp).rows[1].summary,experimentBoard(project).lanes[1].orders[0].summary,
    readBoardDetail(project.cp,'RP1-1/report').data.summary,detail.memorySummary]){
   assert.match(summary,/内存总量 32 GiB.*内存压力未知.*系统可用内存未知.*瞬时空闲 1.42 GiB/);
   assert.doesNotMatch(summary,/可用内存 1|偏低/);
  }
  assert.equal(JSON.stringify(project.cp),before);
}

// Scope only the two pinned references to the named colleague, then resume the original owner after reload.
{
 const local={...project,cp:structuredClone(cp)};
 let knowledgeCalls=0, resourceCalls=0, laboratoryCalls=0;
 async function invoke({role,input}){
  if(role==='experiment'){laboratoryCalls++;return {data:{summary:'已准备',code:'print(1)'}};}
  if(role==='knowledge'){
   knowledgeCalls++;
   assert.equal(input.from,'resources');
   assert.deepEqual(input.evidence.map(e=>e.ref),['RP1-1','P1@1']);
   assert(!JSON.stringify(input).includes('历史检索错误'));
   if(knowledgeCalls===1)return {data:{summary:'计时器说明仍待补充。',cited:[],resolved:false}};
   return {data:{summary:'已核对本版计时窗。',cited:['P1@1'],resolved:true}};
  }
  if(!resourceCalls++)return {data:{outcome:'decision',nextOwner:'knowledge',reason:'计时口径待核',nextAction:'核对本版时窗',evidence:['RP1-1','P1@1']}};
  assert.equal(input.handoff.consultation.role,'knowledge');
  assert.deepEqual(input.handoff.consultation.cited,['P1@1']);
  return {data:{summary:'按回执复核设备'}};
 }
 const run=()=>preparePlan({project:local,ref:planRef,invoke,inspect:async()=>({}),checkPythonSyntax:async()=>({syntax:'passed'}),save(){}});
 await assert.rejects(run(),/计时器说明仍待补充/);
 assert.deepEqual(dispatchView(local.cp).rows[1].handoff.evidence,['RP1-1','P1@1']);
 local.cp=JSON.parse(JSON.stringify(local.cp));
 assert.equal(local.cp.database.orders.find(o=>o.id==='RP1-1').status,'taken');
 await run();
 assert.deepEqual([laboratoryCalls,resourceCalls,knowledgeCalls],[1,2,2]);
 assert.equal(local.cp.database.orders.find(o=>o.id==='RP1-1').report.resumedFrom.consultation.resolved,true);
 assert.equal(dispatchView(local.cp).rows[1].handoff.consultation.role,'knowledge');
 assert.deepEqual(readBoardDetail(local.cp,'RP1-1/report').data.resumedFrom.consultation.cited,['P1@1']);
 await run();
 assert.equal(knowledgeCalls,2);
}

// A slow resource probe and a request for its result start concurrently. One grant
// covers the evidence exchange and the experiment owner finishing its existing order.
{
 const local={cp:structuredClone(cp)},grant={source:'plan_control',scope:'prepare',planRef};
 let unblock;
 const needDevice=new Promise(resolve=>{unblock=resolve;});
 const seen=[];
 const device={target:'单机',graphics:{source:'合成探针',devices:[{model:'测试显卡',freeMiB:4321}]}};
 await preparePlan({project:local,ref:planRef,authorization:grant,save(){},checkPythonSyntax:async()=>({syntax:'passed'}),
  inspect:async()=>{await needDevice;return device;},invoke:async({role,input})=>{
   if(input.from){
    seen.push('handoff');
    assert.equal(role,'resources');assert.equal(input.orderId,'WP1-1');
    assert.equal(input.evidence[0].ref,'RP1-1/device');
    assert.equal(input.evidence[0].data.graphics.devices[0].freeMiB,4321);
    return {data:{summary:'已核对空闲显存。',resolved:true,cited:['RP1-1/device']}};
   }
   if(role==='resources'){seen.push('resource');return {data:{summary:'设备已核验'}};}
   if(!input.handoff){seen.push('request');unblock();return {data:{outcome:'blocked',reason:'需核对显存',nextOwner:'resources',nextAction:'回报当前可用显存',evidence:[]}};}
   seen.push('resume');assert.equal(input.handoffEvidence[0].data.graphics.devices[0].freeMiB,4321);
   return {data:{summary:'沿用已核对资源准备对照',code:'print(1)'}};
  }});
 assert.deepEqual(seen,['request','resource','handoff','resume']);
 assert.deepEqual(local.cp.planAuthorization,grant);
 assert.deepEqual(local.cp.database.orders.map(o=>o.status),['delivered','delivered']);
 assert.equal(local.cp.database.experiments.length,0);
 const board=experimentBoard(local);
 assert.deepEqual(board.handoffs.filter(row=>row.type.startsWith('handoff.')).map(({from,to,orderId,type})=>[from,to,orderId,type]),
  [['experiment','resources','WP1-1','handoff.requested'],['resources','experiment','WP1-1','handoff.returned']]);
 assert(board.lanes[1].orders[0].summary.includes('瞬时空闲显存 4321 MiB'));
 assert(board.lanes[0].orders[0].refs.includes('RP1-1/device'));
}

// A browser can keep a Python draft across restore without completing its preparation order.
const syntax=await checkPythonSyntax('raise RuntimeError("syntax check must never run me")');
const broken='def unfinished(', fixed='raise RuntimeError("syntax check must never run me")';
const missing={syntax:'unchecked',reason:'本机未找到 Python 3 解释器',executed:false};
const previousPath=process.env.PATH;
try{
  process.env.PATH='';
  assert.deepEqual(await checkPythonSyntax(broken),missing);
}finally{process.env.PATH=previousPath;}

for(const initial of [fixed,broken]){
  project={...project,cp:structuredClone(cp)};
  let codeCalls=0,resourceCalls=0;
  const submit=checker=>preparePlan({project,ref:planRef,checkPythonSyntax:checker,inspect:async()=>({}),save(){},
    invoke:async({role,input})=>{
      if(role==='resources'){resourceCalls++;return {data:{summary:'设备已核对'}};}
      if(codeCalls++===0)return {data:{summary:'待核验的草稿',code:initial}};
      assert.equal(input.previousCode,broken);
      assert.match(input.previousBlock,/语法检查失败.*第 1 行/);
      return {data:{summary:'修订后源码',code:fixed}};
    }});
  await assert.rejects(submit(),/草稿已保存/);
  assert.deepEqual(dispatchView(project.cp).rows.map(r=>r.status),['blocked','delivered']);
  assert.match(dispatchView(project.cp).rows[0].label,/草稿待语法核验.*未运行/);
  assert.equal(project.cp.database.orders[0].status,'taken');
  assert.equal(project.cp.database.orders[0].report,undefined);
  assert.equal(dispatchImplementation(project.cp).code,initial);
  const resource=structuredClone(project.cp.database.orders[1]);
  const restoreHome=await mkdtemp(join(tmpdir(),'yanxu-python-draft-'));
  try{
    const saved=await unpack(restoreHome,await backup(restoreHome,project),()=>{});
    project={...saved,id:'restored-draft'};
  }finally{await rm(restoreHome,{recursive:true,force:true});}
  await assert.rejects(submit(async()=>missing),/未找到 Python 3/);
  assert.equal(codeCalls,1);
  if(syntax.syntax==='passed'){
    await submit(checkPythonSyntax);
    assert.equal(codeCalls,initial===broken?2:1);
    assert.deepEqual(project.cp.database.orders.map(o=>o.id),['WP1-1','RP1-1']);
    assert.equal(project.cp.database.orders[0].status,'delivered');
    assert.deepEqual(project.cp.database.orders[0].report.verification,syntax);
    assert.deepEqual(project.cp.database.orders[1],resource);
    assert.match(dispatchView(project.cp).rows[0].label,/通过语法检查.*未运行/);
    assert.equal(project.cp.preparationDrafts['WP1-1'],undefined);
  }
  assert.equal(resourceCalls,1);
  assert.equal(project.cp.database.experiments.length,0);
}

// A restored legacy receipt remains readable at its original cursor during re-verification.
project={...project,cp:structuredClone(cp)};
const legacyStore=createStore(project.cp.database);
const ref=planRef,legacyReport={code:fixed,summary:'旧版未核验回单',codeLanguage:'python',verification:missing};
for(const [id,role,goal] of [['WP1-1','experiment','准备实验实现与测量代码'],['RP1-1','resources','核对本机设备、资源余量和执行条件']]){
  legacyStore.issue({id,from:'director',to:role,round:1,planRef:ref,goal});
  legacyStore.take(id,role);legacyStore.deliver(id,role,role==='experiment'?legacyReport:{summary:'已核对'});
}
project.cp.database=legacyStore.snapshot();
appendCommit(cp,project.cp,'dispatch');
const legacyCursor=project.cp.commits.at(-1).id;
assert.equal(dispatchView(project.cp).rows[0].status,'blocked');
const recheck=checker=>preparePlan({project,ref:planRef,checkPythonSyntax:checker,save(){},
  inspect:assert.fail,invoke:assert.fail});
await assert.rejects(recheck(),/草稿已保存/);
assert.equal(project.cp.database.orders[0].status,'taken');
assert.deepEqual(resolveBoardHistory(project.cp,legacyCursor).snapshot.database.orders[0].report,legacyReport);
if(syntax.syntax==='passed'){
  await recheck(checkPythonSyntax);
  assert.deepEqual(project.cp.database.orders[0].report.verification,syntax);
  assert.deepEqual(resolveBoardHistory(project.cp,legacyCursor).snapshot.database.orders[0].report,legacyReport);
}

// A lost final receipt must neither hide the other worker's reply nor repeat a potentially completed action.
{
  const workspace = {id:'receipt-test',cp:{}, lastRun:{action:'talk',state:'running',op:'operation',pendingTurn:{id:'Q1'}}};
  const sends = [];
  const delegate = () => {
    let submit;
    registerDelegationTools({role:'director', supplied:new Set(), directorTool(name,description,schema,execute){submit=execute;}}, {
      experimentServer:{supplied:new Set(),sharedTool(){}}, resourceServer:{supplied:new Set(),sharedTool(){}}
    }, {
      project:workspace, signal:new AbortController().signal,
      async invoke({role}) { sends.push(role); return {data:'岗位已核查',policy:{sessionID:role}}; },
      save() {
        const rows = Object.values(workspace.cp.archivedEvidence);
        if (rows.some(row=>row.origin.role==='experiment'&&row.data.status==='returned')) throw Error('模拟最终回执写入中断');
      }
    });
    return submit;
  };
  const assignments = [{role:'experiment',goal:'核对计算'},{role:'resources',goal:'核对资源'}];
  const first = await delegate()({assignments});
  assert.deepEqual(first.map(row=>row.status),['unconfirmed','returned']);
  assert.equal(workspace.cp.archivedEvidence[first[0].ref].data.status,'unconfirmed');
  assert.equal(experimentBoard(workspace,[]).lanes[0].reports[0].status,'unconfirmed');
  assert.equal(workspace.cp.archivedEvidence[first[1].ref].data.status,'returned');
  const reconnected = await delegate()({assignments});
  assert.deepEqual(reconnected,first);
  assert.deepEqual(sends,['experiment','resources']);
}

const home = await mkdtemp(join(tmpdir(), 'yanxu-stopped-session-'));
try {
  await assert.rejects(openRuntime({home, project: {id: 'stopped'}, signal: AbortSignal.abort(),
    model: {base: 'http://127.0.0.1:1/v1', model: 'fixture', token: 'fixture'}}), {name: 'AbortError'});
  assert.deepEqual(await readdir(home), []);
} finally {
  await rm(home, {recursive: true, force: true});
}

console.log('通过 · 会话目录按需交付、准备工单与岗位绑定、受阻或请求决定的回单保留原单，恢复只补未交付岗位。');
