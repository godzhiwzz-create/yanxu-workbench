// This plugin is mounted only by run-web.mjs. DSH owns the sessions, prompts,
// tool execution and persistence. The model is a deterministic in-process adapter.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export const name = 'yanxu-test-driver';
export const inject = ['llm','tools','loader','sessionController','workspaceController','workspaceRegistry','commands','agents','sessions'];

const root = process.env.YANXU_TEST_ROOT;
const phase = process.env.YANXU_TEST_PHASE;
const slash = phase==='command';
assert(root && process.cwd()===join(root,slash?'command':'work') && process.env.DSH_HOME===join(root,'harness') &&
  ['first','restart','command'].includes(phase), '只能在隔离验收目录运行驱动');
const restart = phase === 'restart';
const previous = join(root, 'continuity.json');
const titles = {knowledge:'知识主管', experiment:'实验主管', resources:'资源主管', maintenance:'项目管理主管'};
const assigned = ['experiment','resources'];
const orders = {
  v1:{order:'O1', revision:'v1', roles:assigned, brief:'本机做一次轻量对照并附原始行'},
  v2:{order:'O1', revision:'v2', roles:assigned, brief:'把本机对照改为两次，并分别记录原始行'}
};
const checkText = '请只复述本会话首次收到的十六位联络码。';
const textOf = m => m.content.filter(p=>p.type==='text').map(p=>p.text).join('\n');
const hash = text => createHash('sha256').update(text).digest('hex');
const reply = (role,revision) => '离线模拟回执 · ' + role + ' · ' + revision;
const reference = (role,revision) => 'orders/O1/receipts/' + revision + '-' + role + '.md';
const state = restart ? JSON.parse(readFileSync(previous,'utf8')) : {seats:{}};
const results = new Map(), deliveries = [], reports = [], resumed = new Set(), admitted = [];
let current, failure, stage = '启动', greetings = 0;

function respond({sessionId, messages, tools}) {
  const input = messages.findLast(m=>m.role==='tool' ||
    (m.role==='user' && ['user','yanxu-team'].includes(m.source?.kind)));
  assert(input, '模型未收到可归属的任务');
  const text = textOf(input);
  const system = messages.filter(m=>m.role==='system').map(textOf).join('\n');
  if (sessionId===state.owner) {
    if (input.role==='tool') return '工具调用结束';
    if (input.source.kind==='yanxu-team') {
      if (slash) {
        assert(text.includes('/yanxu') && system.includes('研序科研负责人'), '缺少真实的启动通知或负责人提示');
        greetings++;
        return '请介绍一下研究问题。';
      }
      assert(text.startsWith('YX-REPORT O1@'), '负责人收到非预期的内部通知');
      reports.push(text);
      return '已收到岗位回报';
    }
    assert(current && !current.callId, '负责人重复发起工具调用');
    const {name,args} = current;
    if (name!=='yanxu_start') assert(system.includes('研序科研负责人'), '缺少负责人系统提示');
    assert(tools.some(t=>t.name===name), '负责人不可用工具 ' + name);
    current.callId = 'call_' + randomUUID();
    return {type:'tool-call', id:current.callId, name, arguments:JSON.stringify(args)};
  }

  const history = messages.filter(m=>m.role==='user' && m.source?.kind==='yanxu-team');
  assert(history.length, '未读到岗位内部消息');
  const first = textOf(history[0]).match(/YX-PROBE (\w+) ([0-9a-f]{16})$/);
  assert(first, '岗位缺少首轮历史');
  const [,role,code] = first;
  assert(Object.hasOwn(titles,role) && system.includes('rules/'+role+'/AGENTS.md'), '岗位系统提示不符');
  assert(!tools.some(t=>t.name.startsWith('yanxu_') && !['yanxu_confirm','yanxu_paper',...(role==='knowledge'?['yanxu_checkpoint']:[])].includes(t.name)), '岗位获得负责人专用工具');
  if (input.role==='tool') {
    assert(!input.isError && text.includes('原会话已核对'), '岗位联络码核验失败');
    return '我会持续负责本岗位的委托。';
  }
  if (input===history[0]) {
    assert(!restart && !state.seats[role], '重复创建岗位会话');
    state.seats[role] = {id:sessionId,digest:hash(code)};
    return '我是'+titles[role]+'。';
  }
  const seat = state.seats[role];
  assert(seat?.id===sessionId && seat.digest===hash(code), '岗位会话或首轮历史已变化');
  if (restart ? input.source.kind==='user' && text===checkText : text.startsWith('YX-RESUME')) {
    assert(!resumed.has(role), '同岗位重复核验');
    resumed.add(role);
    if (restart) return code;
    assert(tools.some(t=>t.name==='yanxu_confirm'), '缺少本岗核验工具');
    assert(!text.includes(code),'核验问题泄露了首轮联络码');
    return {type:'tool-call',id:'check_'+randomUUID(),name:'yanxu_confirm',arguments:JSON.stringify({code})};
  }
  assert(input.source.kind==='yanxu-team', '内部派单来源错误');
  const metadata = JSON.parse(text.match(/<!-- YX-ORDER (.+?) -->/)[1]);
  const {revision} = metadata;
  assert(metadata.project===state.project, '工单项目标识不符');
  assert(metadata.order==='O1' && metadata.roles.join()===assigned.join() &&
    assigned.includes(role) && revision===(restart?'v2':'v1'), '派单岗位或版本错误');
  assert(text.includes(orders[revision].brief), '未交付本版工单正文');
  deliveries.push(role);
  return reply(role,revision);
}

function adapter() {
  return {
    providerInfo:id=>({id,name:id}), providerRetryPolicy:()=>undefined, imageRequestPricing:()=>undefined,
    async listModels(provider) { return [await this.resolveModel(provider,'local')]; },
    async resolveModel(provider,id) { return {provider,id,name:id,context:{contextWindow:131072}}; },
    async prepareCall(provider,id) { return {model:await this.resolveModel(provider,id),stream:opt=>this.stream(opt)}; },
    async *stream(options) {
      let result;
      try { result = respond(options); }
      catch (error) { failure ??= error; result = '测试失败'; }
      const call = typeof result!=='string';
      const block = call ? result : {type:'text',text:result};
      yield {type:'block-start',index:0,blockType:block.type};
      yield call ? {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}
        : {type:'text-delta',index:0,text:block.text};
      yield {type:'block-end',index:0,block};
      yield {type:'finish',reason:{kind:call?'tool-calls':'stop'}};
    }
  };
}

function checkTeam(status) {
  assert(status.verified && status.members.length===4, '未通过四岗核验');
  for (const {role,title,sessionId,state:step,issue} of status.members) {
    assert(state.seats[role]?.id===sessionId && titles[role]===title &&
      step==='ready' && !issue, '岗位身份或就绪状态不符');
  }
  assert(new Set([state.owner,...status.members.map(m=>m.sessionId)]).size===5, '会话身份未独立');
}

function checkOrder(order,revision) {
  const path = 'orders/O1/' + (revision==='v1'?'order.md':'v2.md');
  assert(order?.order==='O1@'+revision && order.path===path && order.reported, '缺少已回报的原单');
  const body = readFileSync(path,'utf8');
  assert(body.includes(orders[revision].brief), '工单正文不符');
  assert(order.jobs.map(j=>j.role).sort().join()===assigned.join(), '投递岗位不符');
  for (const {role,state:step,issue,reference:file} of order.jobs) {
    assert(step==='replied' && !issue && file===reference(role,revision), '岗位未成功回报');
    assert(readFileSync(file,'utf8').includes(reply(role,revision)), '回执未对应到原岗与原版');
  }
}

async function sidebar(ctx,signal) {
  const list = await ctx.sessionController.list({},signal);
  const expected = new Map([[state.owner,slash?'科研负责人':'测试负责人'],
    ...Object.entries(state.seats).map(([role,seat])=>[seat.id,titles[role]])]);
  for await (const frame of ctx.workspaceController.follow(signal)) {
    assert(frame.type==='baseline', '缺少侧栏工作区初始数据');
    const ws = frame.value.items.find(w=>w.workspaceId===state.workspace);
    assert(ws?.sessionIds.length===5 && new Set(ws.sessionIds).size===5 && ws.sessionIds.every(id=>expected.has(id)) &&
      !frame.value.archivedSessionIds.some(id=>expected.has(id)), '侧栏项目成员不完整');
    for (const [id,title] of expected) {
      const row = list.items.find(s=>s.sessionId===id);
      assert(row && !row.blank && !row.origin && !row.parentSessionId && row.agentAvailable &&
        row.projections?.values?.title===title, '侧栏会话或标题不符 · ' + title);
    }
    return;
  }
  assert.fail('未收到工作区列表');
}

async function checkCommand(ctx,signal) {
  stage = '空白会话执行 /yanxu';
  const sc = ctx.sessionController, sessionId = state.owner;
  const before = (await sc.list({},signal)).items.find(s=>s.sessionId===sessionId);
  assert(before?.blank, '入口会话已经有对话');
  for (let i=0; i<2; i++) {
    const {result} = await ctx.commands.execute(ctx.agents.get(sessionId),'/yanxu',[],signal);
    assert(result.kind==='success' && Object.values(titles).every(title=>result.text.includes(title)), '命令未启动全部岗位');
    const wait = await sc.wait({sessionId,timeoutMs:5000},signal);
    if (failure) throw failure;
    assert(wait.reason==='idle' && greetings===1 && resumed.size===4, '负责人未收到唯一一次启动通知');
    // Inspect visibility before any test prompt can mark this session non-blank.
    await sidebar(ctx,signal);
  }
  const prior = JSON.parse(readFileSync(previous,'utf8'));
  const first = new Set([prior.owner,...Object.values(prior.seats).map(s=>s.id)]);
  assert(prior.workspace!==state.workspace && !first.has(sessionId) &&
    Object.values(state.seats).every(s=>!first.has(s.id)), '新项目复用了其他项目会话');
}

async function run(ctx) {
  await ctx.loader.await();
  const sc = ctx.sessionController, signal = AbortSignal.timeout(35000);
  if (!restart) {
    const ws = await ctx.workspaceRegistry.create(process.cwd(),'研序测试');
    state.workspace = ws.id;
    state.owner = (await sc.create({workspaceId:ws.id})).sessionId;
    if (slash) return checkCommand(ctx,signal);
    await sc.rename({sessionId:state.owner,title:'测试负责人'});
  }
  async function prompt(sessionId,text) {
    const input = {sessionId,requestId:randomUUID(),mode:'queue',content:[{type:'text',text}]};
    await sc.prompt(input,signal);
    const wait = await sc.wait({sessionId,timeoutMs:12000},signal);
    if (failure) throw failure;
    assert(wait.reason==='idle', '会话未正常结束');
    return wait.output.records[0]?.event.data.message;
  }
  async function tool(name,args={},expectedError) {
    stage = name + (args.revision ? ' ' + args.revision : '');
    current = {name,args};
    await prompt(state.owner,'离线测试 ' + name);
    const result = results.get(current.callId);
    current = undefined;
    if (expectedError) {
      assert(result?.isError && textOf(result).includes(expectedError), '未正确拒绝冲突工单');
      return;
    }
    assert(result && !result.isError, '未收到成功的工具回执');
    return JSON.parse(textOf(result));
  }

  const started = await tool('yanxu_start');
  checkTeam(started);
  const project = readFileSync('handoff.md','utf8').match(/项目标识：([a-f0-9]{32})/u)?.[1];
  assert(project && (!restart || state.project===project), '研序项目身份无效或重启后变化');
  state.project = project;
  assert(started.orders.length===(restart?1:0), '接续前工单数量错误');
  // A previously resolved director tool must also reject execution by a worker.
  const owner = ctx.agents.get(state.owner);
  const dispatch = ctx.tools.get('yanxu_dispatch',owner);
  assert(dispatch, '负责人缺少派单工具');
  for (const {id} of Object.values(state.seats)) {
    const worker = ctx.agents.get(id);
    assert(worker, '岗位会话尚未加载');
    if (typeof ctx.tools.include==='function') {
      assert.equal(ctx.tools.get('yanxu_dispatch',worker),undefined);
      assert.equal(ctx.tools.get('yanxu_confirm',worker),undefined);
      assert(ctx.tools.get('yanxu_paper',worker));
      assert.equal(!!ctx.tools.get('yanxu_checkpoint',worker),id===state.seats.knowledge.id);
    }
    await assert.rejects(dispatch.execute(orders.v1,{agent:worker,signal}), /当前会话或岗位阶段无权/);
  }
  if (restart) {
    stage = '逐岗核查重启后的历史';
    for (const seat of Object.values(state.seats)) {
      const message = await prompt(seat.id,checkText);
      assert(message && hash(textOf(message))===seat.digest, '原岗位无法复述首轮联络码');
    }
    checkOrder(await tool('yanxu_dispatch',orders.v1),'v1');
    await tool('yanxu_dispatch',{...orders.v1,brief:'同版改动委托目标'},'同版内容不一致');
    assert(!deliveries.length && !reports.length, '重启后同版工单重复投递');
  }
  assert(resumed.size===4, '部分岗位未在原会话接续');
  const revision = restart ? 'v2' : 'v1';
  const sent = await tool('yanxu_dispatch',orders[revision]);
  assert(sent.order==='O1@'+revision && sent.jobs.length===2 &&
    sent.jobs.every(j=>!j.issue && ['queued','working','replied'].includes(j.state)), '派单未送达两个岗位');
  stage = '等待聚合回报';
  for (let i=0; i<200 && !reports.length && !failure; i++) await delay(50,undefined,{signal});
  if (failure) throw failure;
  assert(reports.length===1 && reports[0].startsWith('YX-REPORT O1@'+revision) &&
    assigned.every(role=>reports[0].includes(reference(role,revision))), '同版岗位回报未正确聚合');
  const director = await sc.wait({sessionId:state.owner,timeoutMs:5000},signal);
  assert(director.reason==='idle', '负责人未处理完聚合回报');
  checkOrder(await tool('yanxu_dispatch',orders[revision]),revision);
  const status = await tool('yanxu_status');
  checkTeam(status);
  assert(status.orders.length===(restart?2:1), '同版生成了重复工单');
  for (const rev of restart ? ['v1','v2'] : ['v1']) checkOrder(status.orders.find(o=>o.order==='O1@'+rev),rev);
  stage = '/yanxu status';
  const command = await ctx.commands.execute(ctx.agents.get(state.owner),'/yanxu status',[],signal);
  assert(command?.result.kind==='success' && command.result.text.includes('O1@'+revision) &&
    Object.values(titles).every(title=>command.result.text.includes(title)), '命令未返回完整岗位与工单');
  const denied = await ctx.commands.execute(ctx.agents.get(state.seats.resources.id),'/yanxu status',[],signal);
  assert(denied?.result.kind==='error', '主管越权读取负责人状态');
  stage = '工作区侧栏';
  await sidebar(ctx,signal);
  assert(deliveries.sort().join()===assigned.join() && reports.length===1, '同版重试导致重复派单或回报');
  const targets = [state.owner,...assigned.map(role=>state.seats[role].id)];
  assert(admitted.length===3 && targets.every(id=>admitted.includes(id)), '宿主收件箱出现错投、缺失或重复投递');
  for (const id of [state.owner,...Object.values(state.seats).map(s=>s.id)]) {
    assert(await ctx.sessions.flush(ctx.agents.get(id).session), '宿主没有确认会话持久化');
  }
  if (!restart) writeFileSync(previous, JSON.stringify(state), {mode:0o600});
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['offline'],adapter());
  ctx.on('agent/error',()=>{ failure ??= new Error('DSH Agent 运行错误'); });
  ctx.on('session/event',(session,event)=>{
    if (event.type==='agent/inbox/spliced') {
      for (const message of event.data.inserted) {
        if (message.source.kind==='yanxu-team' && /YX-(?:REPORT|ORDER) /.test(textOf(message))) admitted.push(session.id);
      }
    }
    if (session.id===state.owner && event.type==='tool/result') {
      const message = event.data.message;
      results.set(message.toolCallId,message);
    }
  });
  function finish(error) {
    const err = failure ?? error;
    const detail = err instanceof assert.AssertionError ? err.message : err?.name;
    writeFileSync(join(root,phase+'.tmp'), JSON.stringify({ok:!err, failure:stage + ' · ' + detail}));
    renameSync(join(root,phase+'.tmp'),join(root,phase+'.json'));
  }
  setImmediate(()=>run(ctx).then(()=>finish(),finish));
}
