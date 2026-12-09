import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {publishKnowledge,searchLibrary,searchQuestions,searchExperiments,readEdition,storedMaterial,matchingEditions,reviseReading} from '../bin/shared-knowledge.mjs';
import {runAgentCommand} from '../bin/agent.mjs';
import {handleKnowledgeWork} from '../bin/knowledge.mjs';
import {loadProject} from '../bin/project-inputs.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {workbenchLibrary} from '../app/opencode/workbench-library.mjs';
import {readBoardDetail} from '../app/workflow/board.mjs';
import {backup,unpack} from '../app/opencode/backup.mjs';
import {browserVault} from '../app/workflow/vault.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';

const dir=await mkdtemp(join(tmpdir(),'yanxu-cross-project-'));
const previous=process.env.YANXU_LIBRARY_DIR;
process.env.YANXU_LIBRARY_DIR=dir;
try{
  const project=join(dir,'project.json'), run=join(dir,'first.json');
  await writeFile(project,JSON.stringify({goal:'核对样例',papers:[{id:'paper-A',title:'样例',url:'https://example.org/p',abstract:'A=4，B=8',coverage:'摘要'}]}));
  let state=await runAgentCommand({project,run,route:true});
  const submit=async data=>{
    await writeFile(state.request.replyFile,JSON.stringify({requestId:state.request.requestId,data}));
    state=await runAgentCommand({run,route:true,reply:state.request.replyFile});
  };
  await submit({notes:[{id:'paper-A',claim:'A 大于 B',limit:'一个样本'}],select:['paper-A'],synthesis:'比较两行数据'});
  assert.equal(state.request.service,'shared-knowledge');
  assert.equal(state.request.agent,null);
  state=await handleKnowledgeWork(run,async req=>{
    assert.equal(req.role,'knowledge');
    assert.deepEqual(Object.keys(req.input),['notes']);
    return {data:{entries:[{...sampleKnowledge(req.input.notes[0]),id:'paper-A',kind:'方法',tags:['配对']}]},model:'independent-fixture',usage:{total_tokens:27}};
  });
  assert.equal(state.request.role,'director');
  const cp=JSON.parse(await readFile(run));
  assert(cp.audit.some(c=>c.role==='knowledge' && c.model==='independent-fixture' && c.usage.total_tokens===27));
  const [row]=searchLibrary('配对');
  assert.equal(readEdition(row.ref,'abstract_paraphrase').body,'A=4，B=8');
  assert.throws(()=>readEdition(row.ref,'missing'),/未登记/);
  const amendment={claim:'A 小于 B',limit:'只限这组',reason:'重新对照数值',scopes:['abstract_paraphrase']};
  const next=reviseReading(row.ref,amendment);
  const store=openProjectStore(dir);
  try{
    const origin=readEdition(row.ref).origin,scope='abstract_paraphrase';
    const refs=['X:library/'+next,'X:library/'+row.ref,'X:read/'+origin.run+'/'+encodeURIComponent(origin.id)];
    const turns=refs.map((ref,i)=>({question:'核对来源 '+(i+1),cited:[ref+'/'+scope]}));
    const citedProject={id:'cited',goal:'按证据讨论',papers:[],cp:{...createWorkflow({experiment:null}).snapshot(),discussionLog:turns}};
    store.save({id:'source',goal:'登记读本',papers:[{id:'paper-A'}],cp});
    store.save({...citedProject,id:'later-only',cp:{...citedProject.cp,discussionLog:turns.slice(0,1)}});
    store.save(citedProject);
    const reused=structuredClone(cp);
    reused.runId='reused-reading';
    reused.database.orders.find(o=>o.id==='K1').report.materials[0].reusedFrom=origin;
    reused.discussionLog=[{question:'沿用已登记阅读',cited:['X:read/reused-reading/paper-A/'+scope]}];
    store.save({id:'reused',goal:'沿用读本',papers:[{id:'paper-A'}],cp:reused});
    const hosted=workbenchLibrary({ref:row.ref,store,home:dir});
    const local=browserVault(store.list(false));
    const browser=local.note(local.catalog()[0].ref,row.ref);
    for(const note of [hosted,browser]){
      assert.deepEqual(note.uses.map(p=>p.id),['source','cited','reused']);
      const cited=note.uses.find(p=>p.id==='cited');
      assert.equal(cited.citationOnly,true);
      assert.deepEqual(cited.turns.map(t=>[t.index,t.scopes]),[[1,[scope]],[2,[scope]]]);
      assert(!note.uses[0].citationOnly);
      assert.deepEqual(note.uses.find(p=>p.id==='reused').turns.map(t=>t.scopes),[[scope]]);
    }
    const revised=workbenchLibrary({ref:next,store,home:dir});
    assert.deepEqual(revised.uses.find(p=>p.id==='cited').turns.map(t=>t.index),[0]);
  }finally{store.close();}
  assert.equal(reviseReading(row.ref,amendment),next);
  assert.throws(()=>reviseReading(row.ref,{...amendment,reason:'另一次修改'}),/已有更新/);
  assert.equal(readEdition(row.ref).supersededBy,next);
  assert.equal(searchLibrary('配对').length,1);
  assert.equal(matchingEditions([storedMaterial(row.ref)])[0].node.claim,amendment.claim);
  const second=join(dir,'second.json');
  await writeFile(second,JSON.stringify({goal:'另一项研究',papers:[{sharedRef:next}]}));
  const other=await runAgentCommand({project:second,run:join(dir,'second-run.json')});
  assert.equal(other.request.input.materials[0].registeredNote.claim,amendment.claim);
  const exact=matchingEditions((await loadProject(project)).papers,{'paper-A':row.ref});
  assert.equal(exact[0].node.claim,'A 大于 B');
  const synthetic=process.argv.includes('--synthetic');
  const fixture=synthetic ? join(dir,'paired.json') : new URL('../runs/paired-latency-deepseek.json',import.meta.url);
  if(synthetic) execFileSync(process.execPath,[fileURLToPath(new URL('paired-values-check.mjs',import.meta.url)),'--write-example',fixture]);
  const archived=JSON.parse(await readFile(fixture));
  publishKnowledge(archived,'fixture-run.json');
  publishKnowledge(archived,'fixture-run.json');
  const results=searchLibrary('').flatMap(e=>readEdition(e.ref).experiments);
  assert.equal(searchExperiments().length,synthetic ? 3 : 2);
  assert(results.some(e=>e.experiment==='E1' && e.rawRef==='R1'));
  assert(results.some(e=>e.experiment==='E2' && e.order==='W2'));
  const fork=structuredClone(archived);
  fork.experimentRun='independent-run';
  fork.database.experiments[0].summary='另一组输入的独立结果';
  publishKnowledge(fork,'fork.json');
  const unrelated='unmatched-key-for-archive-directory';
  assert.equal(searchExperiments(unrelated).length,0);
  const firstExperiment=searchExperiments()[0];
  const nearby=searchExperiments(unrelated,{paperRefs:firstExperiment.papers,limit:2});
  assert(nearby.length&&nearby.every(e=>e.match==='linked-paper'&&e.run&&e.experiment));
  assert.equal(searchExperiments(unrelated,{paperRefs:[],limit:1})[0].match,'catalog');
  const distinct=searchExperiments().filter(e=>e.experiment==='E1');
  assert.deepEqual(new Set(distinct.map(e=>e.run)),new Set([archived.runId||archived.audit[0].at,'independent-run']));
  assert.equal(distinct.find(e=>e.run==='independent-run').conclusion,'另一组输入的独立结果');

  // Restoring an old accepted edition keeps its actual draft while ordinary
  // reading and reuse quarantine the contradictory claim in every display.
  const legacy=structuredClone(cp);
  legacy.runId='legacy-latency';
  const legacyOrder=legacy.database.orders.find(o=>o.id==='K1');
  const input=legacyOrder.sourceRefs[0],node=legacy.database.knowledge[0];
  const wrong='候选延迟下降50%',quote='基线 100 ms、候选 150 ms、越低越好';
  input.title=node.title='历史计时读本';
  input.abstract=node.scopes.abstract_paraphrase.body=quote;
  node.claim=node.scopes.reading_note.body.claim=wrong;
  node.questionUnits[0].question='计时核对';
  node.questionUnits[0].interpretation=wrong;
  node.humanAnnotations[0].body=wrong+' [[abstract_paraphrase]]。';
  publishKnowledge(legacy,'restored backup');
  const [historical]=searchLibrary(input.title);
  const reading=readEdition(historical.ref,null,{directory:true});
  const hit=searchQuestions('计时核对').find(x=>x.edition===historical.ref);
  const [reuse]=matchingEditions([input]);
  const vault=browserVault([{id:'restored',goal:legacy.goal,cp:legacy}]);
  const local=vault.note(vault.catalog()[0].ref);
  for(const item of [reading.claim,reading.questionUnits[0].interpretation,reading.article.body,
    readEdition(historical.ref,'reading_note').body.claim,hit.interpretation,
    reuse.node.claim,reuse.node.scopes.reading_note.body.claim,reuse.article.body,
    local.claim,local.questionUnits[0].interpretation,local.article.body]){
    assert.match(item,/待复核/);assert(!item.includes(wrong));
  }
  for(const review of [reading.numericReview,hit.numericReview,reuse.node.numericReview,local.numericReview]){
    assert.equal(review.comparisons[0].relativeChangePercent,50);
    assert.equal(review.comparisons[0].quote,quote);
  }
  assert.equal(readEdition(historical.ref,'abstract_paraphrase').body,quote);
  assert.equal(node.claim,wrong);
  assert.equal(node.questionUnits[0].interpretation,wrong);
  assert.throws(()=>reviseReading(historical.ref,{claim:wrong,limit:'本批',reason:'重新解读',scopes:['abstract_paraphrase']}),{code:'numeric_claim_conflict'});
  legacyOrder.notes[0]={id:node.id,claim:wrong,limit:'历史草稿'};
  legacyOrder.reused=[{id:node.id,note:{...legacyOrder.notes[0]}}];
  const sourceProject={goal:legacy.goal,papers:[input],cp:legacy};
  const restored=(await unpack(dir,await backup(dir,sourceProject),()=>{})).cp;
  const pristine=structuredClone(restored);
  const refs=['K1#/notes/0','K1/notes/'+node.id,'intake/'+node.id+'/registeredNote'];
  const views=refs.map(ref=>readBoardDetail(restored,ref).data);
  for(const view of views){
    assert.deepEqual(view,views[0]);
    assert.match(view.claim,/待复核/);
    assert.equal(view.historicalDraft.claim,wrong);
    assert.equal(view.numericReview.comparisons[0].relativeChangePercent,50);
    assert.equal(view.numericReview.comparisons[0].quote,quote);
  }
  assert.deepEqual(restored,pristine);
  const incomplete=structuredClone(restored),order=incomplete.database.orders.find(o=>o.id==='K1');
  delete order.sourceRefs[0].abstract;
  for(const ref of refs)assert.equal(readBoardDetail(incomplete,ref).data.numericReview.comparisons[0].relativeChangePercent,50);
  order.report.materials[0].revision++;
  for(const ref of refs){
    const view=readBoardDetail(incomplete,ref).data;
    assert.match(view.claim,/待核/);
    assert.deepEqual(view.numericReview,{interpretation:'unverified',comparisons:[]});
    assert.equal(view.historicalDraft.claim,wrong);
  }
  const card=target=>readBoardDetail(target,node.id+'@'+node.revision).data;
  const scope=target=>readBoardDetail(target,node.id+'@'+node.revision+'/reading_note').data.body;
  for(const read of [card,scope]){
    assert.match(read(restored).claim,/待复核/);
    assert.equal(read(restored).numericReview.comparisons[0].delta,50);
  }
  const orphan=structuredClone(restored),original=orphan.database.knowledge.find(n=>n.id===node.id);
  delete original.scopes.abstract_paraphrase;
  assert.equal(scope(orphan).numericReview.comparisons[0].delta,50); // exact K1 still has the source
  orphan.database.orders.find(o=>o.id==='K1').report.materials[0].revision++;
  for(const read of [card,scope]){
    const view=read(orphan);
    assert.match(view.claim,/待核/);
    assert(!view.claim.includes(wrong));
    assert.deepEqual(view.numericReview.comparisons,[]);
  }
  console.log('共享库通过独立接单、用量保存、跨项目固定引用、纠错继承、重放幂等和实验回链。');
}finally{
  if(previous===undefined)delete process.env.YANXU_LIBRARY_DIR;else process.env.YANXU_LIBRARY_DIR=previous;
  await rm(dir,{recursive:true,force:true});
}
