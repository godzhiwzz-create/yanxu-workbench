// Run the real reading tools, project store and paper workers against controlled model connections.
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createPaperBatches,turnPaperHandoff} from '../app/opencode/paper-batches.mjs';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {projectTools} from '../app/opencode/research.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {roles} from '../app/workflow/roles.mjs';
import {calibrationPdf,sampleKnowledge} from './reader-fixture.mjs';

const home=await mkdtemp(join(tmpdir(),'yanxu-paper-batches-'));
process.env.YANXU_LIBRARY_DIR=join(home,'library');
const localFetch=globalThis.fetch;
globalThis.fetch=async input=>{
 const url=new URL(input);
 if(url.hostname==='api.openalex.org'){
  const query=url.searchParams.get('search'),id=query.replace(/^updated-/,'');
  return Response.json({results:[{id:'https://openalex.org/'+id,title:'Study '+id,
   locations:[{pdf_url:'https://openreview.net/pdf?id='+query}]}]});
 }
 if(url.hostname==='openreview.net')return new Response(calibrationPdf(['Observation '+url.searchParams.get('id')]));
 return new Response(null,{status:404});
};
let store=openProjectStore(home),foreground;
const server=createServer(async(req,res)=>{
 const chunks=[];
 for await(const chunk of req)chunks.push(chunk);
 await foreground.serve(req,res,JSON.parse(Buffer.concat(chunks)));
});
const getOrigin=()=>'http://127.0.0.1:'+server.address().port;
async function call(name,args){
 const response=await localFetch(getOrigin(),{method:'POST',headers:{Accept:'application/json, text/event-stream','Content-Type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
 const {result,error}=await response.json();
 if(error||result.isError)throw Error(error?.message||result.content[0].text);
 return JSON.parse(result.content[0].text);
}
async function until(check,message){
 for(let i=0;i<1000;i++){if(check())return;await delay(10);}
 assert.fail(message);
}

async function scenario(id,keys,{explicit=false,stop=false,replace=false,mixed=false,silent=false}={}){
 store.save({id,goal:'核对论文',papers:[],cp:createWorkflow({experiment:null}).snapshot()});
 const jobs=new Map(),mcp=new Map(),reads=[],catalogs=[],reports=[],opened=[],drafts=new Map();
 const gate=Promise.withResolvers();
 const models=['A','B','C'].map(key=>({base:'https://connection-'+key+'.invalid',model:'model-'+key,token:'synthetic-key-'+key}));
 const question=key=>'登记 '+key;
 function invoke(model){
  return async({task,input})=>{
   const result=data=>({data,model:model.model,usage:{}});
   if(task===roles.director.closeRead){
    reads.push([input.id,model]);
    const note={...input,claim:input.id+' 独立判断',limit:'仅限样例材料'};
    return result({id:note.id,claim:note.claim,limit:note.limit,...sampleKnowledge(note)});
   }
   assert.equal(task,roles.knowledge.catalogHandoff);
   const [{id:key,claim}]=input.notes;
   catalogs.push([key,model,claim]);
   if(key===keys[0])await gate.promise;
   return result({entries:[{id:key,kind:'实验',tags:['合成观测']}]});
  };
 }
 const completed=[];
 const workers=()=>createPaperBatches({store,home,jobs,mcp,getOrigin,wake(){if(mixed)completed.push(store.get(id).paperBatch);},timedInvocation:(args,host)=>host.invoke(args),
  async openHost({model}){
   opened.push(model);
   return {invoke:invoke(model),async close(){},async prompt(role,text){
    const {question,rows,previousAnswer,instruction}=JSON.parse(text);
    reports.push([model,question,rows.map(row=>[row.key,row.status])]);
    if(silent){
     assert.equal(previousAnswer,'先讨论可证伪的假设。');
     assert(instruction.includes('NO_UPDATE'));
     return {answer:'NO_UPDATE'};
    }
    return {answer:'已经核对 '+question};
   }};
  }
 });
 let service=workers();
 const idle=()=>until(()=>!service.status(id),'后台批次没有结束');
 async function submit(key,model,mode){
  const project=store.get(id),done=Promise.withResolvers();
  jobs.set(id,{done});
  try{
   foreground=projectTools({project,home,question:question(key),save:()=>store.save(project),note(){},
    signal:new AbortController().signal,invoke:invoke(model),findReading:store.findReading,
    registeringDraft:run=>service.registeringDraft(id,run)});
   if(mode!=='resume'){
    const [candidate]=await call('search_papers',{query:mode==='replace'?'updated-'+key:key});
    assert.equal(candidate.id,key);
    if(mode==='replace')return;
   }
   if(mode==='mixed'){
    await call('search_papers',{query:keys[2]});
    await call('queue_papers',{keys:[key,keys[2]],titles:['Study '+keys[3]]});
   }else if(mode==='automatic'){
    const {registration}=await call('read_paper',{key});
    assert.equal(registration.status,'queued');
    drafts.set(key,registration.runId);
    assert.deepEqual(foreground.batchRequest,{draftRuns:[registration.runId]});
   }else{
    await call('queue_papers',{keys:[key]});
    assert.deepEqual(foreground.batchRequest,{requestIds:[mode==='resolve'?'title:Study '+key:'paper:'+key]});
   }
   if(explicit&&mode==='automatic'){
    // Finish the first worker while a foreground turn owns the next write.
    // Its final report must merge before the second worker is allowed to start.
    gate.resolve();
    await until(()=>!mcp.size,'后台未释放第一批工具');
    assert.deepEqual(opened,[models[0]]);
    assert.equal(store.get(id).cp.paperQueue[0].status,'pending');
   }
   service.startBatch(project,model,question(key),{...foreground.batchRequest,operation:'op-'+key});
  }finally{jobs.delete(id);done.resolve();service.flushPapers(id);}
 }
 try{
  await submit(keys[0],models[0],explicit?'explicit':'automatic');
  await until(()=>catalogs.length===1,'首批未到达知识归类');
  assert(service.activePaperRequest(store.get(id),keys[0]));
  if(silent){
   const current=store.get(id),op='op-'+keys[0];
   current.cp.discussionLog=[{id:'Q1',operation:op,answer:'先讨论可证伪的假设。'},
    {id:'Q2',operation:'unrelated',answer:'另一个问题'}];
   store.save(current);
   service.startBatch(current,models[1],'重复指定同一篇',{operation:'another'});
   assert.equal(service.status(id).waiting,undefined);
   gate.resolve();await idle();
   assert.equal(store.get(id).paperBatch.state,'finished');
   assert.deepEqual(store.get(id).cp.discussionLog,current.cp.discussionLog);
   assert.equal(reads.length,1);assert.equal(reports.length,1);
   assert(!service.activePaperRequest(store.get(id),keys[0]));
   return;
  }
  if(mixed){
   // While A is busy, B gets three items. One source changes and C chooses
   // a specific record for the title. B may only read the unchanged item.
   await submit(keys[1],models[1],'mixed');
   await submit(keys[1],models[2],'replace');
   await submit(keys[3],models[2],'resolve');
   gate.resolve();await idle();
   assert.deepEqual(opened,models);
   assert.deepEqual(reads,[[keys[0],models[0]],[keys[2],models[1]],[keys[3],models[2]]]);
   assert.equal(completed[1].state,'finished');
   assert.equal(completed[1].skippedCount,2);
   assert.deepEqual(reports[1][2],[[keys[2],'full']]);
   assert.deepEqual(reports[2][2],[[keys[3],'full']]);
   const rows=store.get(id).cp.paperQueue;
   assert.deepEqual(keys.map(key=>rows.find(row=>row.key===key).status),['full','pending','full','full']);
   return;
  }
  await submit(keys[1],models[1],explicit?'explicit':'automatic');
  assert.deepEqual(opened,[models[0]]);
  assert.equal(service.status(id).operation,'op-'+keys[0]);
  assert.deepEqual(service.status(id).waiting,[{operation:'op-'+keys[1],requestIds:['paper:'+keys[1]]}]);
  assert.doesNotMatch(JSON.stringify(service.status(id)),/synthetic-key-|connection-\w\.invalid/);
  if(replace)await submit(keys[1],models[2],'replace');
  else if(!stop)await submit(keys[2],models[2],'automatic');
  for(const run of drafts.values())assert(service.registeringDraft(id,run));
  assert.doesNotMatch(JSON.stringify(store.get(id)),/synthetic-key-|connection-\w\.invalid/);
  if(stop)service.stopBatch(id);
  gate.resolve();
  await idle();
  if(replace){
   const latest=store.get(id);
   assert.deepEqual(opened,[models[0]],'来源已替换时不应把新原件交给先前的连接');
   assert.deepEqual(latest.cp.paperQueue.map(row=>row.status),['full','pending']);
   assert.equal(latest.cp.paperCandidates.find(p=>p.id===keys[1]).pdf,'https://openreview.net/pdf?id=updated-'+keys[1]);
   assert.equal(latest.paperBatch.state,'failed');
   assert.match(latest.paperBatch.stage,/论文清单或精读稿已有变化/);
   assert.deepEqual(reports,[[models[0],question(keys[0]),[[keys[0],'full']]]]);
   return;
  }
  if(stop){
   assert.deepEqual(opened,[models[0]]);
   assert.equal(store.get(id).paperBatch.state,'interrupted');
   assert.equal(store.get(id).paperBatch.stopRequested,true);
   await service.close();store.close();store=openProjectStore(home);service=workers();
   assert.equal(service.status(id),undefined);
   assert.deepEqual(store.get(id).cp.paperQueue.map(row=>row.status),['pending','pending']);
   await submit(keys[1],models[2],'resume');
   await idle();
   assert.deepEqual(opened,[models[0],models[2]]);
   assert.deepEqual(store.get(id).cp.paperQueue.map(row=>row.status),['pending','full']);
   assert.deepEqual(store.get(id).cp.readingRuns.map(run=>run.runId),[drafts.get(keys[1])]);
   assert.deepEqual(reports,[[models[2],question(keys[1]),[[keys[1],'full']]]]);
   return;
  }
  const latest=store.get(id);
  assert.deepEqual(opened,models);
  assert.deepEqual(catalogs,keys.map((key,i)=>[key,models[i],key+' 独立判断']));
  assert.deepEqual(reads.toSorted(([a],[b])=>a.localeCompare(b)),keys.map((key,i)=>[key,models[i]]));
  assert.equal(latest.paperBatch.state,'finished',latest.paperBatch.stage);
  assert.deepEqual(latest.cp.paperQueue.map(row=>[row.key,row.status]),keys.map(key=>[key,'full']));
  assert.deepEqual(latest.cp.readingRuns.map(run=>run.database.knowledge[0].id),keys);
  for(const [key,run] of drafts)assert.equal(latest.cp.readingRuns[keys.indexOf(key)].runId,run);
  const announced=explicit?keys.slice(0,2):[];
  assert.deepEqual(reports,announced.map((key,i)=>[models[i],question(key),[[key,'full']]]));
  assert.deepEqual((latest.cp.discussionLog||[]).map(row=>row.question),announced.map(key=>'论文批次汇报 · '+question(key)));
  assert.doesNotMatch(JSON.stringify(latest),/synthetic-key-|connection-\w\.invalid/);
 }finally{gate.resolve();await service.close();assert.equal(mcp.size,0);}
}
try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const submitted=[],project={cp:{paperQueue:[{requestId:'paper:A',key:'A',draftRunId:'draft'}]}};
 const send=turnPaperHandoff(project,scope=>submitted.push(scope));
 send({draftRuns:['draft']});send({draftRuns:['draft']});
 project.cp.paperQueue.push({requestId:'paper:B',key:'B'});
 send({});send({});
 assert.deepEqual(submitted,[{draftRuns:['draft'],requestIds:['paper:A']},{requestIds:['paper:B']}]);
 await scenario('silent',['W701'],{explicit:true,silent:true});
 await scenario('automatic',['W101','W102','W103']);
 await scenario('explicit',['W111','W222','W333'],{explicit:true});
 await scenario('stop',['W401','W402'],{stop:true});
 await scenario('replace',['W501','W502'],{explicit:true,replace:true});
 await scenario('mixed',['W601','W602','W603','W604'],{explicit:true,mixed:true});
 console.log('通过 · 三次论文委托分别使用原连接。追加检索候选可完成登记，汇报限定本批，停止重开后按指定稿件接续。');
}finally{
 globalThis.fetch=localFetch;store.close();
 await new Promise(resolve=>server.close(resolve));
 await rm(home,{recursive:true,force:true});
}
