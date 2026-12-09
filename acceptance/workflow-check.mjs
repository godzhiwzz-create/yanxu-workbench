// 交接不变量回归：node acceptance/workflow-check.mjs
// 覆盖岗位限制、回报归属、验收归属、归档前置与恢复后的按版本取证；不读运行文件，不调模型。
import assert from 'node:assert/strict';
import {createStore} from '../app/workflow/store.mjs';
import {openDesk} from '../app/workflow/desks.mjs';
import {roles as prompts, requirements} from '../app/workflow/roles.mjs';

const FLOW = ['director', 'knowledge', 'experiment', 'resources'];
const goal = '雾天小目标的定位与排序解释';
const result = {
  items: requirements.map(x => ({key: x.key, finding: '只换框找回5个，再换分数找回4个', interpretation: '分数排序影响报告对象'})),
  limit: '合成六对象与两个背景候选，不外推真实数据',
};

function handedOff(extra = {}) {
  const db = createStore();
  db.issue({id: 'W1', from: 'director', to: 'experiment', goal, requirements, ...extra});
  db.take('W1', 'experiment');
  db.deliver('W1', 'experiment', result);
  return db;
}

const cases = [];
const test = (name, run) => cases.push({name, run});

test('四岗位角色限制', () => {
  assert.deepEqual(Object.keys(prompts).sort(), [...FLOW].sort(), 'roles.mjs 岗位与工单岗位不一致');
  FLOW.forEach((from, i) => {
    const db = createStore();
    const order = db.issue({id: `A${i}`, from, to: FLOW[(i + 1) % FLOW.length], goal, requirements});
    assert.equal(order.status, 'issued', `${from} 无法派单`);
  });
  const db = createStore();
  db.issue({id: 'C1', from: 'director', to: 'experiment', goal, requirements});
  assert.throws(() => db.issue({id: 'B1', from: 'director', to: 'observer', goal, requirements}), /未知岗位 observer/, '未知岗位可接手');
  assert.throws(() => db.issue({id: 'B2', from: 'observer', to: 'director', goal, requirements}), /未知岗位 observer/, '未知岗位可派单');
  assert.throws(() => db.issue({id: 'B3', from: 'director', to: 'director', goal, requirements}), /不同岗位负责/, '同一岗位既派又接');
  assert.throws(() => db.take('C1', 'observer'), /无权处理此工单步骤/);
});

test('只有接手者能回报', () => {
  const db = createStore();
  db.issue({id: 'W1', from: 'director', to: 'experiment', goal, requirements});
  assert.throws(() => db.deliver('W1', 'director', result), /无权处理此工单步骤/, '发单方可以自行回报');
  assert.throws(() => db.deliver('W1', 'resources', result), /无权处理此工单步骤/, '旁观岗位可以代为回报');
  assert.throws(() => db.deliver('W1', 'experiment', result), /无法从 issued 直接进入 delivered/, '未接手也能交付');
  assert.throws(() => db.take('W1', 'director'), /无权处理此工单步骤/, '发单方可以替接手者接单');
  assert.equal(db.take('W1', 'experiment').status, 'taken');
  assert.throws(() => db.deliver('W1', 'experiment'), /交付需要提交回报/, '空回报可以通过');
  assert.deepEqual(db.deliver('W1', 'experiment', result).report, result);
  assert.throws(() => db.deliver('W1', 'experiment', {...result, limit: '改写过的结论'}), /已交付的回报不可更改/, '交付后回报可被改写');
  assert.equal(db.deliver('W1', 'experiment', result).status, 'delivered', '同内容重复交付应保持状态');
  assert.deepEqual(db.getOrder('W1').report, result);
});

test('发单方验收', () => {
  const db = handedOff();
  assert.throws(() => db.accept('W1', 'experiment'), /无权处理此工单步骤/, '接手者可以自我验收');
  assert.throws(() => db.accept('W1', 'knowledge'), /无权处理此工单步骤/, '其他岗位可以验收');
  const pending = createStore();
  pending.issue({id: 'W2', from: 'director', to: 'experiment', goal, requirements});
  assert.throws(() => pending.accept('W2', 'director'), /无法从 issued 直接进入 accepted/, '未回报也能验收');
  assert.equal(db.accept('W1', 'director').status, 'accepted');
  assert.deepEqual(db.getOrder('W1').report, result, '验收后回报丢失');
});

test('验收前不能归档', () => {
  const db = handedOff();
  const entry = {id: 'E1', orderId: 'W1', kind: 'project-observation', rawRef: 'R1', summary: result.items[0].finding, limit: result.limit};
  assert.throws(() => db.archive(entry), /实验归档前须由派发方验收工单/, '未验收也能归档');
  assert.equal(db.getExperiment('E1'), null, '被拒的归档留下了记录');
  db.accept('W1', 'director');
  assert.deepEqual(db.archive(entry), entry);
  assert.deepEqual(db.getExperiment('E1'), entry);
  assert.deepEqual(db.archive(entry), entry, '同内容重复归档应幂等');
  assert.throws(() => db.archive({...entry, summary: '改写'}), /已用于其他记录/, '归档编号可被改写');
  assert.throws(() => db.archive({...entry, id: 'E2', orderId: 'W9'}), /找不到工单 W9/, '可归档到不存在的工单');
  const accepted = db.snapshot().events.filter(e => e.type === 'order.accepted');
  assert.deepEqual(accepted.map(e => [e.actor, e.recipient]), [['director', 'experiment']], '验收事件方向不符');
  const archived = db.snapshot().events.filter(e => e.type === 'experiment.archived');
  assert.deepEqual(archived.map(e => [e.actor, e.recipient, e.orderId]), [['director', null, 'W1']], '归档应记录负责人的一次库内操作');
});

test('恢复后仍按版本取证', () => {
  const db = handedOff({evidence: [{id: 'P1', revision: 1}], protocol: {executor: 'local-paired-v1', comparisons: ['基线', '只换框', '再换分数']}});
  const v1 = db.putKnowledge({id: 'P1', title: '雾天小目标定位', kind: '命题', tags: ['雾天', '排序'], claim: '作者主张一', limit: '公开摘要范围'});
  assert.equal(v1.revision, 1);
  assert.equal(db.getKnowledge('P1', 1).claim, '作者主张一', '写入后回读不一致');
  assert.throws(() => db.putKnowledge({...v1, claim: '改写主张'}), /已有版本不可改写/, '旧版本可被改写');
  assert.deepEqual(db.putKnowledge(v1), v1, '同内容重复入库应返回旧版');
  db.putKnowledge({...v1, revision: 2, claim: '作者主张二'});
  db.accept('W1', 'director');
  db.archive({id: 'E1', orderId: 'W1', evidence: [{id: 'P1', revision: 1}], summary: result.items[0].finding, limit: result.limit});

  const snap = db.snapshot();
  const before = {one: db.getKnowledge('P1', 1), two: db.getKnowledge('P1', 2), order: db.getOrder('W1'), experiment: db.getExperiment('E1')};
  const restored = createStore(snap);
  assert.deepEqual(restored.getKnowledge('P1', 1), before.one, '恢复后 1 版取证被改写');
  assert.deepEqual(restored.getKnowledge('P1', 2), before.two, '恢复后新版取证被改写');
  assert.deepEqual(restored.getKnowledge('P1'), before.two, '缺省版本未回到最新');
  assert.equal(restored.getKnowledge('P1', 3), null);
  assert.equal(restored.getKnowledge('missing'), null);
  assert.deepEqual(restored.getOrder('W1'), before.order, '恢复后工单交接不一致');
  assert.deepEqual(restored.getOrder('W1').requirements, requirements, '恢复后旧工单判据不可读');
  assert.deepEqual(restored.getOrder('W1').evidence, [{id: 'P1', revision: 1}], '恢复后取证引用版本丢失');
  assert.deepEqual(restored.getExperiment('E1'), before.experiment, '恢复后归档丢失');
  assert.deepEqual(restored.snapshot().events.map(e => e.eventId), snap.events.map((_, i) => `evt-${i + 1}`), '恢复后事件序号不连续');
  assert.throws(() => restored.putKnowledge({...before.one, claim: '改写主张'}), /已有版本不可改写/, '恢复后旧版可被改写');
  assert.equal(restored.putKnowledge({...before.one, revision: 3, claim: '作者主张三'}).revision, 3, '恢复后无法追加新版');
  assert.deepEqual(restored.getKnowledge('P1', 1), before.one, '追加新版改写了旧版取证');

  const gap = JSON.parse(JSON.stringify(snap));
  gap.knowledge = gap.knowledge.filter(n => n.revision !== 1);
  assert.throws(() => createStore(gap), /知识版本必须从 1 开始连续追加/, '版本缺口快照可通过');
  const stripped = JSON.parse(JSON.stringify(snap));
  delete stripped.orders.find(o => o.id === 'W1').report;
  assert.throws(() => createStore(stripped), /工单状态与回报不一致/, '缺回报的快照可通过');
  const missingOrder = JSON.parse(JSON.stringify(snap));
  missingOrder.orders = missingOrder.orders.filter(o => o.id !== 'W1');
  assert.throws(() => createStore(missingOrder), /找不到工单 W1/, '归档可指向已丢失的工单');
  const brokenEvent = JSON.parse(JSON.stringify(snap));
  brokenEvent.events = brokenEvent.events.slice(1);
  assert.throws(() => createStore(brokenEvent), /事件序号无效/, '事件序号被重排后仍可通过');
  assert.throws(() => createStore({...snap, version: 2}), /快照格式或版本无效/, '未知快照版本可通过');
});

test('四岗可按旧版和命名范围取回原值及缺项', () => {
  const db = createStore();
  const desk = openDesk('knowledge', db);
  const note = {
    body:{claim:'这是负责人解释。',limit:'仅限摘要。'}, sourceKind:'科研负责人阅读笔记',
    sourceRef:'K1/P1', coverage:'摘要笔记', limit:'未核全文',
  };
  const summary = {
    body:'收到的摘要转述\n保留换行及单位 2 mm。', sourceKind:'公开摘要转述',
    sourceRef:'https://example.org/paper', coverage:'摘要转述', limit:'原文方法、实验表未核',
  };
  const first = {
    id:'P1',title:'分块估计',kind:'论文',tags:['估计'],aliases:['ＡＢ-study'],source:summary.sourceRef,
    limit:summary.limit,coverage:summary.coverage,scopes:{abstract_paraphrase:summary,reading_note:note},
    humanAnnotations:[{title:'个人题签',body:'只在人类附注出现'}],
  };
  desk.register(first);
  desk.register({...first,scopes:{...first.scopes,reading_note:{...note,body:'新修订的解释'}}});
  const restored = createStore(db.snapshot());
  for (const role of FLOW) {
    const reader = openDesk(role, restored);
    const selected = reader.read('P1', 1, ['reading_note', 'method', 'reading_note', 'appendix']);
    assert.deepEqual(selected, {
      id:first.id,revision:1,title:first.title,kind:first.kind,source:first.source,coverage:first.coverage,
      limit:first.limit,scopes:{reading_note:note},gaps:['method','appendix'],
    });
    assert.deepEqual(reader.read('P1', 1, ['reading_note','abstract_paraphrase']).scopes, first.scopes);
    assert.deepEqual(reader.read('P1', 1, 'abstract_paraphrase').scopes, {abstract_paraphrase:summary});
    assert.equal(reader.read('P1', 2, 'reading_note').scopes.reading_note.body, '新修订的解释');
    assert.equal(reader.read('P1', 3, 'reading_note'), null);
    assert.deepEqual(reader.read('P1', 1, 'humanAnnotations').gaps, ['humanAnnotations']);
    assert.equal(Object.hasOwn(reader.read('P1'), 'humanAnnotations'), false);
    assert.deepEqual(reader.search('个人题签'), []);
    assert.deepEqual(reader.search('只在人类附注出现'), []);
    assert.deepEqual(reader.search('2 mm'), []);
    assert.equal(reader.search('ab-study')[0].id, first.id);
    const [entry] = reader.search('分块 reading_note');
    assert.equal(entry.revision, 2);
    assert.deepEqual(entry.scopeNames, ['abstract_paraphrase','reading_note']);
    assert.equal(Object.hasOwn(entry, 'scopes'), false);
  }
  assert.deepEqual(restored.snapshot().knowledge[0].humanAnnotations, first.humanAnnotations);
  assert.throws(() => desk.read('P1',1,[]), /至少指定一个/);
  assert.throws(() => desk.register({id:'Bad',scopes:{humanAnnotations:note}}), /人工附注/);
  assert.throws(() => desk.register({id:'Bad',scopes:{reading_note:{...note,sourceRef:''}}}), /sourceRef/);
  assert.equal(desk.read('Bad'), null);
});

test('旧节点按原样恢复，缺少的范围不从主张反推', () => {
  const legacy = {id:'P0',revision:1,title:'旧读本',claim:'历史登记的一条主张',limit:'当时已知的限制'};
  const snapshot = {version:1,knowledge:[legacy],orders:[],experiments:[],events:[]};
  const db = createStore(snapshot);
  assert.deepEqual(db.getKnowledge('P0',1), legacy);
  assert.equal(db.searchKnowledge('历史登记')[0].id, legacy.id);
  const selection = db.getKnowledge('P0',1,['abstract_paraphrase','reading_note']);
  assert.deepEqual(selection.scopes,{});
  assert.deepEqual(selection.gaps,['abstract_paraphrase','reading_note']);
  assert.equal(selection.limit, legacy.limit);
  assert.equal(Object.hasOwn(selection,'coverage'), false);
  assert.deepEqual(db.snapshot(),snapshot);
});

let failed = 0;
for (const {name, run} of cases) {
  try {
    run();
    console.log('通过 · ' + name);
  } catch (error) {
    failed += 1;
    console.error('失败 · ' + name + '：' + error.message);
  }
}
console.log(failed ? `${failed}/${cases.length} 项未通过` : `${cases.length} 项全部通过`);
process.exitCode = failed ? 1 : 0;
