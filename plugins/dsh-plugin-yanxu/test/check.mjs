// Portable CI exercises the same package as the Web integration without requiring DSH.
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {Registry} from '../storage.mjs';
import {identity,initialize,put,read,prepareOrder,roles} from '../project.mjs';
import {Team} from '../team.mjs';
import {receipt} from '../host.mjs';

import {calibrationPdf} from './reader-fixture.mjs';
import {Reader,witness,projectPages} from '../papers.mjs';
import {trimWork} from '../context.mjs';
import {review} from '../review.mjs';
import {receiptMarkdown} from '../receipts.mjs';

const bytes = name=>readFileSync(new URL('../'+name,import.meta.url));
const manifest=JSON.parse(bytes('package.json'));
assert.equal(manifest.name, 'dsh-plugin-yanxu');
assert.ok(!manifest.private && !manifest.scripts?.postinstall);
assert.match(bytes(manifest.dsh.bundle.patch).toString(),/name: dsh-plugin-yanxu/);
const gallery=JSON.parse(bytes('screenshots.json'));
assert.ok(gallery.length>0 && new Set(gallery).size===gallery.length);
const readme=bytes('README.md').toString();
for (const path of ['assets/icon.png',...gallery]) {
  assert.match(path,/^assets\/[a-z0-9-]+\.png$/);
  assert.equal(bytes(path).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.ok(readme.includes('/'+path), 'README is missing '+path);
}
const kit=JSON.parse(bytes('kit.json'));
const files=JSON.parse(kit['yanxu-kit.json']).files;
assert.deepEqual(Object.keys(kit).sort(),[...Object.keys(files),'yanxu-kit.json'].sort());
for (const [path,hash] of Object.entries(files)) assert.equal(createHash('sha256').update(kit[path]).digest('hex'),hash);
for (const role of ['director','knowledge','resources','experiment','maintenance']) assert.ok(kit['rules/'+role+'/AGENTS.md']);
const event = (type,data)=>({type,data});
const message = {id:'job',source:{kind:'yanxu-team'}};
const inbox = (start,inserted,removedCount=0,outcome)=>event('agent/inbox/spliced',{target:'next-turn',start,removedCount,inserted,outcome});
const queued = inbox(3,[message]);
const start = event('turn/start',{turn:11});
const end = kind=>event('turn/end',{turn:11,reason:{kind}});
const question = event('user/message',message);
const other = event('user/message',{id:'other',source:{kind:'user'}});
const answer = event('assistant/message',{turn:11,message:{content:[{type:'text',text:'真实回复'},{type:'reasoning',text:'忽略'}]}});
const result = (...events)=>receipt(events,'job');
assert.deepEqual(result(start,question,answer,end('completed'),other),{state:'replied',reply:'真实回复'});
assert.equal(result(start,other,answer,end('completed')).state,'unknown');
assert.equal(result(start,question,other,answer,end('completed')).state,'mixed');
assert.equal(result(start,question,answer,end('error')).state,'interrupted');
assert.equal(result(queued,inbox(0,[],2),inbox(1,[],1,'canceled')).state,'interrupted');
assert.equal(result(queued,start,inbox(3,[],1),end('blocked')).state,'interrupted');
assert.equal(result(queued,inbox(1,[],1,'canceled')).state,'queued');

const base = realpathSync(mkdtempSync(join(tmpdir(),'yanxu-dsh-check-')));
const dir = name=>{const path=join(base,name); mkdirSync(path); return path;};
const w={id:'sandbox',path:dir('test')};
const owner={id:'owner'};
const signal = new AbortController().signal;
const codes = new Map(), returned = new Map(), sessions = new Set([owner.id]), sent=[];
let readonly=false, failBefore=false, failAfter=false;
const host={
  workspace:()=>w,
  writable:()=>{if(readonly)throw new Error('只读');},
  authorize:async()=>host.writable(),
  open:async(_,seat)=>sessions.add(seat.id),
  member:(_,sid)=>sessions.has(sid),
  resolve:async(_,sid)=>assert(sessions.has(sid)),
  send:async(_,sid,id,text,claim)=>{
    host.writable();
    if (failBefore && sid!==owner.id) throw new Error('暂时不可达');
    claim();
    assert(sessions.has(sid));
    assert(!sent.some(m=>m.id===id),'同一消息重复发送');
    sent.push({sid,id,text});
    const match=text.match(/YX-PROBE (\w+) ([a-f0-9]{16})/);
    if (match) {
      codes.set(sid,match[2]);
      returned.set(id,{state:'replied',reply:'我是'+roles[match[1]]+'。'});
    } else if (text.startsWith('YX-RESUME')) {
      await assert.rejects(team.confirm({id:sid},'wrong',signal));
      await team.confirm({id:sid},codes.get(sid),signal);
      returned.set(id,{state:'replied',reply:'我已就绪'});
    }
    else if(failAfter && sid!==owner.id) throw new Error('入队后断连');
  },
  observe:async(_,sid,id)=>{
    assert.equal(sent.find(m=>m.id===id)?.sid,sid);
    return returned.get(id)??{state:'working'};
  }
};
const dbRoot=dir('db');
let store = new Registry(dbRoot);
let team = new Team(store,host,signal);
const order = {order:'O1',revision:'v1',roles:['knowledge','maintenance'],brief:'校对两库索引'};
const dispatched=()=>sent.filter(m=>m.text.includes('YX-ORDER'));
const reports=()=>sent.filter(m=>m.text.startsWith('YX-REPORT'));
try {
  const foreign=dir('foreign');
  writeFileSync(join(foreign,'notes.md'),'keep');
  assert.throws(()=>initialize(foreign));
  assert.equal(read(foreign,'notes.md'),'keep');
  if(process.platform!=='win32') {
    symlinkSync(foreign,join(w.path,'linked'));
    assert.throws(()=>put(w.path,'linked/notes.md','overwrite'));
    rmSync(join(w.path,'linked'));
  }
  readonly=true;
  await assert.rejects(team.start(owner,signal),/只读/);
  readonly=false;
  const [a,b]=await Promise.all([team.start(owner,signal),team.start(owner,signal)]);
  assert(a.verified && b.verified && sessions.size===5 && sent.length===8);
  assert.equal((await team.start(owner,signal)).verified,true);
  assert.equal(sent.length,8);
  const project=identity(w.path);
  assert.equal(initialize(w.path),project);
  const handoff=read(w.path,'handoff.md');
  const editPage=page=>writeFileSync(join(w.path,'handoff.md'),page);
  editPage(handoff.replace('knowledge/README.md','knowledge/README.md（三篇已入库）'));
  assert.equal(identity(w.path),project);
  const stable=read(w.path,'.yanxu-project.json');
  rmSync(join(w.path,'.yanxu-project.json'));
  assert.equal(identity(w.path),project); // legacy project, no new descriptor
  put(w.path,'.yanxu-project.json',stable);
  editPage(handoff.replace('knowledge/README.md','knowledge/README.md.other'));
  assert.throws(()=>identity(w.path),/外部库/);
  editPage(handoff.replace('knowledge/README.md','../other/README.md'));
  assert.throws(()=>identity(w.path),/外部库/);
  editPage(handoff+'\n- 论文库入口：knowledge/README.md');
  assert.throws(()=>identity(w.path),/重复/);
  editPage('仅更新研究进展');
  assert.equal(identity(w.path),project);
  editPage(handoff);
  const wrong = {id:a.members[0].sessionId};
  await assert.rejects(team.start(wrong,signal));
  await assert.rejects(team.dispatch(wrong,order,signal));
  for (const change of [{roles:['director']},{roles:['resources','resources']},{order:'../escape'},{order:'NUL'},{revision:'v0'},{brief:''}]) {
    assert.throws(()=>prepareOrder(project,{...order,...change}));
  }
  await assert.rejects(team.dispatch(owner,{...order,revision:'v2'},signal));
  failBefore=true;
  const deferred=await team.dispatch(owner,order,signal);
  assert(deferred.jobs.every(j=>j.state==='planned' && j.issue));
  assert.equal(dispatched().length,0);
  failBefore=false;
  failAfter=true;
  await team.poll();
  assert.equal(dispatched().length,2);
  assert.equal(sent.filter(m=>m.text.startsWith('YX-ALERT')).length,1);
  failAfter=false;
  store.close();
  store=new Registry(dbRoot);
  team=new Team(store,host,signal);
  await team.poll();
  await team.dispatch(owner,order,signal);
  await assert.rejects(team.dispatch(owner,{...order,brief:'换任务'},signal));
  await assert.rejects(team.dispatch(owner,{...order,order:'O2'},signal));
  const [first,second]=dispatched();
  returned.set(first.id,{state:'replied',reply:'已核对一个入口'});
  readonly=true;
  await team.poll();
  const firstRole=a.members.find(m=>m.sessionId===first.sid).role;
  const ref='orders/O1/receipts/v1-'+firstRole+'.md';
  assert.equal(read(w.path,ref),null);
  readonly=false;
  await team.poll();
  assert(read(w.path,ref).includes('已核对一个入口'));
  assert.equal(reports().length,0);
  returned.set(second.id,{state:'interrupted'});
  await Promise.all([team.poll(),team.poll()]);
  assert.equal(reports().length,1);
  assert.equal(reports()[0].sid,owner.id);
  assert.equal(team.status(owner).orders[0].reported,true);
  assert.equal(dispatched().length,2);
  assert.deepEqual(store.pending(),[]);
  // A tool error, an interrupted pair and the pending evidence survive pressure.
  const events=[{...other,seq:0}];
  const pair=(name,id,bad=false)=>{
    events.push({type:'assistant/message',seq:events.length,data:{turn:1,message:{content:[{type:'tool-call',name,id,arguments:'{}'}]}}});
    events.push({type:'tool/result',seq:events.length,data:{message:{isError:bad,source:{callId:id}}}});
  };
  pair('yanxu_paper','p1');
  pair('yanxu_paper','p2',true);
  pair('yanxu_dispatch','d');
  const writes=[];
  const surface={header:{cwd:w.path},surface:{nodes:events.keys()},eventAt:n=>events[n],append:(...data)=>writes.push(data)};
  const trim=()=>{
    surface.surface.nodes=events.keys();
    trimWork(surface,'knowledge',1,{estimateMessage:m=>m.role==='user'?8:19000});
  };
  trim();
  assert.equal(writes.length,1);
  assert.equal(writes[0][1].source.reminder,true);
  events.push({type:'user/message',data:writes[0][1],seq:events.length});
  trim();
  assert.equal(writes.length,1);
  pair('yanxu_checkpoint','bad',true);
  trim();
  assert.equal(writes.length,1);
  pair('yanxu_checkpoint','ok');
  pair('yanxu_paper','open');
  events.pop();
  trim();
  assert.deepEqual(writes.filter(([kind])=>kind==='compaction/prune').map(x=>x[1].shadowedSeqs),[[1,2]]);
  assert.deepEqual(writes.at(-1)[2].sourceEventSeqs,[1,2]);

  const artifact='knowledge/结果 A.md';
  writeFileSync(join(w.path,artifact),'测试结果');
  const link='[原件](<knowledge/结果 A.md#图>)';
  const code='[站点](https://example.com/)\n`'+link+'`\n~~~md\n'+link+'\n~~~';
  const converted=receiptMarkdown(w.path,ref,link+'\n'+code);
  assert.equal(converted,'[原件](<../../../knowledge/'+encodeURIComponent('结果 A.md')+'#图>)\n'+code);
  assert.equal(receiptMarkdown(w.path,ref,converted),converted);

  const file='校准.pdf',reader=new Reader();
  writeFileSync(join(w.path,file),calibrationPdf(['Table 6 3.89','Figure 4 4.38 312 ms']));
  const extract=pages=>reader.lookup(w.path,{file,pages,query:''},signal,host.writable);
  const p=await extract([2]);
  assert.match(p.excerpt,/4\.38 312/);
  assert(!p.excerpt.includes('3.89'));
  assert.equal((await extract([1])).source,p.source);
  assert.match(read(w.path,p.source),/Table 6/);
  await assert.rejects(extract([3]),/页码/);
  await assert.rejects(reader.open(w.path,'../abc.pdf',signal));
  const rotated={lines:['28-10'],labels:[[23,82,90,'4.38'],[23,70,0,'312'],[80,33,0,'3.89']]};
  assert.match(projectPages([rotated],[1]).excerpt,/23,82,90,4.38\n23,70,0,312/);
  assert.deepEqual(witness(rotated,['4.38','312','12','4.3']),['12','4.3']);

  const numbers=[1,2,3,4,5,6,7];
  assert.throws(()=>projectPages(numbers.map(()=>rotated),numbers),/六页/);
  assert(projectPages(numbers.map(()=>rotated),numbers,'4.38').excerpt.includes('[p7]'));
  const input={key:'O1@v1',decision:'accept',reason:'核查第一版',artifacts:[artifact],checks:[]};
  const decide=(values={},actor=owner)=>review(team,actor,{...input,...values},reader,signal);
  await assert.rejects(decide(),/未正常回报/);
  await assert.rejects(decide({},wrong));
  readonly=true;
  await assert.rejects(decide({decision:'blocked'}),/只读/);
  readonly=false;
  await decide({decision:'blocked'});
  await decide({decision:'revise'});
  assert.equal(store.order(w.id,input.key).history[0].decision,'blocked');
  await assert.rejects(team.dispatch(owner,{...order,revision:'v3'},signal),/递增/);
  const next=await team.dispatch(owner,{...order,revision:'v2',roles:['knowledge'],brief:'复核原页'},signal);
  assert.equal(next.parent,input.key);
  input.key='O1@v2';
  const draft='orders/O1/receipts/v2-knowledge.md';
  put(w.path,draft,'岗位手稿不能代替原始会话');
  returned.set(dispatched().at(-1).id,{state:'replied',reply:link});
  await team.poll();
  const revision=store.order(w.id,input.key);
  assert(revision.reported);
  assert.equal(read(w.path,draft),'岗位手稿不能代替原始会话');
  assert.equal(revision.jobs.knowledge.reference,'orders/O1/receipts/v2-knowledge-'+revision.jobs.knowledge.receiptHash+'.md');
  assert(reports().at(-1).text.includes(revision.jobs.knowledge.reference));
  assert.match(read(w.path,revision.jobs.knowledge.reference),/\.\.\/\.\.\/\.\.\/knowledge\//);
  await assert.rejects(decide({artifacts:[revision.jobs.knowledge.reference]}),/实际成果/);
  const mismatch=await decide({checks:[{file,page:2,values:['312','3.89']}]});
  assert.equal(mismatch.accepted,false);
  assert.deepEqual(mismatch.conflict[0].missing,['3.89']);
  assert.equal(store.order(w.id,input.key).review.decision,'blocked');
  store.close();
  store=new Registry(dbRoot);
  team=new Team(store,host,signal);
  await assert.rejects(decide(),/有争议/);
  await assert.rejects(decide({checks:[{file,page:1,values:['3.89']}]}),/有争议/);
  input.checks=[{file,page:2,values:['312','4.38']},{file,page:1,values:['3.89']}];
  const accepted=await decide();
  assert.equal(accepted.decision,'accept');
  assert.equal(accepted.evidence[0].sha,p.sha);
  store.close();
  store=new Registry(dbRoot);
  team=new Team(store,host,signal);
  assert.deepEqual(await decide(),accepted);
  await assert.rejects(decide({reason:'改口'}),/已有验收/);
  const current=()=>team.status(owner).orders.find(r=>r.order===input.key).review;
  assert.deepEqual(current().changed,[]);
  writeFileSync(join(w.path,artifact),'后续勘误');
  assert.deepEqual(current().changed,[artifact]);
  assert.equal(current().decision,'accept');
  const followup=await team.dispatch(owner,{...order,order:'O2',roles:['resources'],brief:'从 O1@v2 出发核实资源差异。X1@v7 未知。'},signal);
  assert.deepEqual(followup.references,['O1@v2']);
  assert.equal(followup.parent,null);
  const sid=store.team(w.id).seats.knowledge.id;
  sessions.delete(sid);
  assert.equal(team.status(owner).verified,false);
  await assert.rejects(team.dispatch(owner,{...order,revision:'v2'},signal));
  sessions.add(sid);
  writeFileSync(join(w.path,'handoff.md'),read(w.path,'handoff.md').replace(project,'f'.repeat(32)));
  await assert.rejects(team.dispatch(owner,{...order,revision:'v2'},signal));
  assert.equal(Object.keys(roles).length,4);
  console.log('DSH 插件校验通过 · 同版包、项目隔离、乱序回报、同轮插话、断线恢复、只读切换、进度保存、跨页误引、链接与验收续版。');
} finally {
  store.close();
  rmSync(base,{recursive:true,force:true});
}
