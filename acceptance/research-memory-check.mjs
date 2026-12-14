import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {primaryGoalModel,registerGoalTool} from '../app/opencode/goal-runner.mjs';
import {runtimeModelScope} from '../app/opencode/runtime.mjs';
import {directorMessage} from '../app/opencode/role-messages.mjs';
import {directorRuntimeProject} from '../app/opencode/director-context.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {registerResearchNotes} from '../app/opencode/research-notes.mjs';
import {registerProjectState,pairedPage} from '../app/opencode/paired-evidence.mjs';
import {backup,unpack} from '../app/opencode/backup.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {readResearchDetail} from '../app/workflow/discuss.mjs';
import {searchDiscussion,continuationSnapshot} from '../app/workflow/research-memory.mjs';

const empty=id=>({id,goal:'比较估计误差',papers:[],cp:createWorkflow({experiment:null}).snapshot()});
test('自动唤醒和前台分开，长会话交还问题与本版缺口，历史全文按需回读',()=>{
 const project=empty('area');
 project.hostSessions={director:'chat',experiment:'bench'};
 const call={role:'director',session:'chat',usage:{input:500,cache:{read:31000},output:1500}};
 const cp=project.cp;
 cp.discussionLog=[{id:'Q1',question:'整景泛化',answer:'研究材料'.repeat(5000),calls:[call]},
  {id:'Q2',actor:'system',goalSource:{id:'ongoing'},question:'核对结果',answer:'已按景分组',calls:[{...call,session:'goal'}]}];
 const task=directorRuntimeProject(project,{automatic:true});
 assert.deepEqual(task,{id:'area'});
 assert.equal(project.hostSessions.director,'chat');
 assert.equal(directorMessage(project,'进展？').recent[0].answer,'已按景分组');
 cp.researchDirection={revision:2,direction:'整景泛化',mode:'proceed',requirements:[{item:1},{item:2}]};
 cp.requirementReviews=[{projectId:'area',revision:1,item:2,status:'supported'},
  {projectId:'other',revision:2,item:2,status:'supported'},
  {projectId:'area',revision:2,item:1,status:'supported'},
  {projectId:'area',revision:2,item:1,status:'partial',sourceTurn:'Q2',gap:'尚缺逐景表'}];
 assert.equal(directorRuntimeProject(project),project);
 assert.deepEqual(project.hostSessions,{experiment:'bench'});
 const message=directorMessage(project,'上一轮如何分组？');
 assert.equal(message.researchMemory.researcherIndex[0].question,'整景泛化');
 assert.deepEqual(message.requirementProgress,[{item:1,status:'partial',turn:'Q2',gap:'尚缺逐景表'},{item:2,status:'pending'}]);
 assert.equal(message.recent.length,2);assert(JSON.stringify(message).length<4200);
 assert.equal(cp.discussionLog[0].answer.length,20000);
});
test('短问沿用前台会话，未报告用量的长历史和中断流不再无限累加',()=>{
 const project=empty('test');
 project.hostSessions={director:'one'};
 const turn=usage=>({calls:[{role:'director',session:'one',usage}]});
 project.cp.discussionLog=[turn({total:5200})];
 assert.equal(directorRuntimeProject(project).hostSessions.director,'one');
 project.cp.discussionLog.push(...Array.from({length:8},()=>turn(undefined)));
 assert.equal(directorRuntimeProject(project).hostSessions.director,undefined);
 project.hostSessions.director='one';
 project.cp.discussionLog=[{...turn(undefined),delivery:'background_dispatch'}];
 assert.equal(directorRuntimeProject(project).hostSessions.director,undefined);
});
test('接续时原问 Q1 和当前 Q1 分开，未复制的实验号只保留来源',()=>{
 const ref='X:research-note/Q2/one',source=empty('A'),cited=['X:discussion/Q1','E1'];
 source.cp.discussionLog=[{question:'样本数',answer:'5'},{question:'依据',answer:'见 [X:discussion/Q1] 和 [E1]',cited}];
 source.cp.researchNotes=[ref];
 source.cp.archivedEvidence={[ref]:{ref,kind:'research-note',origin:{turn:'Q2'},data:{judgement:'5',evidence:cited}}};
 const branch={...continuationSnapshot(source),discussionLog:[{question:'新样本数',answer:'42'}]};
 const prior=branch.continuation.latest.evidence;
 assert.deepEqual(prior,['X:prior/A/Q1']);
 assert.equal(readResearchDetail(branch,prior[0]).data.answer,'5');
 assert.equal(readResearchDetail(branch,'X:discussion/Q1').data.answer,'42');
 const excerpt=readResearchDetail(branch,'X:prior/A/Q2');
 assert.deepEqual(excerpt.data.cited,prior);
 assert(!excerpt.data.answer.includes('[E1]'));
 assert.deepEqual(excerpt.origin.sourceRefs,cited);
 assert.deepEqual(continuationSnapshot({id:'B',cp:branch}).continuation.latest.evidence,prior);
 assert.equal(source.cp.discussionLog[1].answer,'见 [X:discussion/Q1] 和 [E1]');
});
test('自定义网关的连接测试与宿主 SDK 访问同一模型地址',async t=>{
 const {endpointFor,testConnection}=globalThis.ResearchModelTransport;
 let probed;
 t.mock.method(globalThis,'fetch',async url=>{
  probed=url.href;
  const reply='{"ok":true}';
  return Response.json(url.pathname.endsWith('/messages')?
   {stop_reason:'end_turn',content:[{type:'text',text:reply}]}:{choices:[{message:{content:reply},finish_reason:'stop'}]});
 });
 for(const [protocol,base,expected] of [
  ['anthropic-messages','https://gateway.invalid/proxy/messages','https://gateway.invalid/proxy/messages'],
  ['anthropic-messages','https://gateway.invalid/proxy/v1/messages/','https://gateway.invalid/proxy/v1/messages'],
  ['anthropic-messages','https://gateway.invalid/anthropic','https://gateway.invalid/anthropic/v1/messages'],
  ['chat-completions','https://gateway.invalid/proxy/chat/completions','https://gateway.invalid/proxy/chat/completions'],
  ['chat-completions','https://api.openai.com','https://api.openai.com/v1/chat/completions']
 ]){
  await testConnection({base,protocol,model:'fixture',token:randomUUID()});
  assert.equal(probed,expected);
  const suffix=protocol==='anthropic-messages'?'/messages':'/chat/completions';
  assert.equal(endpointFor(base,protocol).baseURL+suffix,probed);
 }
 for(const [path,protocol] of [['/messages','chat-completions'],['/chat/completions','anthropic-messages'],['/responses','chat-completions']])
  assert.throws(()=>endpointFor('https://gateway.invalid'+path,protocol),/协议不匹配/);
});
test('目标模式复用主模型身份，切账号或换模型隔离旧宿主历史',()=>{
 const id='scope',primary={base:'http://localhost/v1',token:randomUUID(),model:'study',provider:'fixture'};
 const model={...primary,imageInput:{projectId:id,session:randomUUID(),routing:'auto',reader:{token:randomUUID()}}};
 const grant=primaryGoalModel(model,id);
 assert.equal(runtimeModelScope(model,id),runtimeModelScope(grant,id));
 assert(!JSON.stringify(grant).includes(model.imageInput.reader.token));
 assert(!primaryGoalModel(model,'other').imageInput);
 for(const config of [primary,model])for(const key of ['model','base','token','provider'])
  assert.notEqual(runtimeModelScope(config,id),runtimeModelScope({...config,[key]:'other'},id));
});

test('跨回合研究判断、讨论和原行独立回读，分支与备份不携带执行许可',async t=>{
 const home=await mkdtemp(join(tmpdir(),'yanxu-brief-'));
 const old=process.env.YANXU_LIBRARY_DIR;
 process.env.YANXU_LIBRARY_DIR=join(home,'library');
 let store=openProjectStore(home);
 t.after(async()=>{
  store.close();if(old===undefined)delete process.env.YANXU_LIBRARY_DIR;else process.env.YANXU_LIBRARY_DIR=old;
  await rm(home,{recursive:true,force:true});
 });
 const project=empty('original'),cp=project.cp;
 cp.experiment={type:'paired-values',metric:'error',unit:'%',better:'lower',
  batches:[{id:'fold-B',rows:Array.from({length:23},(_,i)=>({id:'img-'+i,baseline:i,candidate:i-1}))}]};
 cp.discussionLog=['评估模型','独立验证集用 HOLDOUT_27','先看均值','还要看中位数'].map((question,i)=>({id:'Q'+(i+1),question,answer:'好的'}));
 cp.discussionLog.push(...Array.from({length:20},(_,i)=>({id:'Q'+(i+5),actor:'system',question:'自动进度',answer:'已有回执'})));
 project.hostSessions={director:randomUUID()};project.hostModelScope='local-only';
 store.save(project);
 const server={supplied:new Set(),sharedTool(name,description,schema,fn){this.read=fn;},
  directorTool(name,description,schema,fn){this[name]=fn;}};
 const save=()=>store.save(project);
 registerProjectState(server,'',{},()=>({}),{project,save});
 registerResearchNotes(server,{project,save,question:'先看验证集'});
 assert.equal(pairedPage(cp.experiment,{}).items[0].count,23);
 const {nextOffset}=pairedPage(cp.experiment,{batch:'fold-B'}).data;
 assert.equal(nextOffset,20);
 assert.equal(pairedPage(cp.experiment,{batch:'fold-B',offset:nextOffset}).data.rows.length,3);
 const read=sent=>server.read({paired:{batch:'fold-B',sample:'img-22'}},{afterReply:fn=>fn(sent)});
 const {ref}=read(false);
 const note={judgement:'固定 HOLDOUT_27，不调参',counterevidence:'样本量有限',next:'负责人核查外部验证',evidence:[ref]};
 assert.throws(()=>server.record_research_note(note),/回读/);
 assert.equal(read(true).ref,ref);
 const saved=server.record_research_note(note);
 assert.deepEqual(server.record_research_note(note),saved);
 assert.equal(cp.researchNotes.length,1);
 cp.discussionLog.push({id:'Q25',question:'先看验证集',answer:'已保留选择。'});
 const msg=directorMessage({...project,hostSessions:{}},'换模型接续');
 assert(msg.researchMemory.researcherIndex.some(t=>t.id==='Q2'&&t.question.includes('HOLDOUT_27')));
 assert.equal(msg.researchMemory.latest.ref,saved.ref);
 assert.equal(msg.recent.filter(t=>t.actor==='researcher').length,2);
 assert(msg.recent.some(t=>t.actor==='system'));
 cp.researchDirection={direction:'测量误差',mode:'proceed',operation:'study',sourceTurn:'Q1'};
 save();
 const corrected=store.get(project.id);
 corrected.cp.experiment.batches[0].rows[22].candidate=557;
 corrected.cp.researchNotes=[];corrected.cp.archivedEvidence={};
 store.saveClientProject(corrected);
 const restored=store.get(project.id);
 assert.equal(readResearchDetail(restored.cp,ref).data.rows[0].candidate,21);
 assert.notEqual(pairedPage(restored.cp.experiment,{batch:'fold-B',sample:'img-22'}).ref,ref);
 assert.equal(searchDiscussion(restored.cp,{scope:'notes'}).items[0].ref,saved.ref);
 assert.equal(searchDiscussion(restored.cp,{query:'Q2'}).items[0].ref,'X:discussion/Q2');
 restored.cp.phase='awaiting_approval';store.save(restored);
 const overwrite=store.get(project.id);overwrite.cp.experiment=null;
 assert.throws(()=>store.saveClientProject(overwrite),/冻结/);
 const thaw=store.get(project.id);thaw.cp.phase='intake';
 assert.throws(()=>store.saveClientProject(thaw),/冻结/);
 const branch=store.saveClientProject({...empty('branch'),continueFrom:'original',cp:restored.cp});
 assert(!branch.cp.researchDirection&&!branch.cp.experiment&&!branch.cp.discussionLog?.length);
 assert.deepEqual(branch.hostSessions,{});
 const prior=searchDiscussion(branch.cp,{scope:'prior',query:'Q2'}).items[0];
 assert.equal(readResearchDetail(branch.cp,branch.cp.continuation.latest.ref).data.judgement,note.judgement);
 assert.equal(readResearchDetail(branch.cp,prior.ref).data.question,cp.discussionLog[1].question);
 assert.equal(directorMessage(branch,'接着研究').researchMemory.priorDiscussion.latest.judgement,note.judgement);
 assert.throws(()=>store.saveClientProject({...branch,continueFrom:project.id}),/新会话/);
 branch.cp.archivedEvidence.test={origin:{sessionId:'worker',sessionScope:'local-only'}};
 const bytes=await backup(home,branch);
 const imported=await unpack(home,bytes,p=>store.validate({...p,id:'copy'}));
 assert(!JSON.stringify(imported).includes('local-only'));
 assert.equal(readResearchDetail(imported.cp,prior.ref).data.question,cp.discussionLog[1].question);
 store.close();store=openProjectStore(home);
 assert.equal(readResearchDetail(store.get('branch').cp,prior.ref).data.question,cp.discussionLog[1].question);
 server.supplied.add(prior.ref);
 registerGoalTool(server,{objective:'复核'},branch);
 assert.throws(()=>server.update_research_goal({criterion:'有实测',decision:'complete',note:'结论',refs:[prior.ref]}),/回读的依据/);
});
