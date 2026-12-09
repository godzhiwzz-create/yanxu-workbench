// A cursor denotes a saved workflow commit. A store event can fall inside a commit.
export function boardError(code, message) {
  return Object.assign(new Error(message), {code});
}
const invalid = message => { throw boardError('INVALID_INPUT', message); };
const check = cp => {
  if (cp?.format !== 'research-flow/1' || typeof cp.phase !== 'string' || !cp.outputs || !Array.isArray(cp.audit) ||
    !['events','orders','experiments','knowledge'].every(key=>Array.isArray(cp.database?.[key]))) {
    invalid('需要有效的正式科研运行记录。');
  }
  return cp;
};
function restoredDatabase(database, eventCount) {
  const events = database.events.slice(0,eventCount);
  const status = new Map(), nodes = new Set(), experiments = new Set();
  for (const e of events) {
    if (e.type.startsWith('order.')) status.set(e.entityRef,e.type.slice(6));
    if (e.type === 'knowledge.revised') nodes.add(e.entityRef+'@'+e.revision);
    if (e.type === 'experiment.archived') experiments.add(e.entityRef);
  }
  const previousReports=new Map();
  for(const e of database.events.slice(eventCount)){
    if(e.previousReport&&!previousReports.has(e.entityRef))previousReports.set(e.entityRef,e.previousReport);
  }
  return {events,knowledge:database.knowledge.filter(n=>nodes.has(n.id+'@'+n.revision)),
    experiments:database.experiments.filter(e=>experiments.has(e.id)),
    orders:database.orders.filter(o=>status.has(o.id)).map(o=>{
      const {report,...immutable} = o, at = status.get(o.id);
      return at==='delivered'||at==='accepted'?{...immutable,status:at,report:previousReports.get(o.id)??report}:{...immutable,status:at};
    })};
}
export function resolveBoardHistory(input,at='latest') {
  const snapshots = input?.format === 'yanxu-research/2' && Array.isArray(input.actions)
    ? input.actions.filter(a=>a?.type==='run').map(a=>check(a.checkpoint)) : [check(input)];
  if (!snapshots.length) throw boardError('NO_CHECKPOINT','这份会话导出缺少正式科研运行记录。');
  const last = snapshots.at(-1);
  const legacy = snapshots.filter(cp=>!cp.commits?.length);
  const commits = last.commits || [];
  if (!Array.isArray(commits)) invalid('保存的提交清单无效。');
  let auditEnd=0, eventEnd=0;
  for (const [i,c] of commits.entries()) {
    if (!c || c.id !== 'C'+(i+1) || !Number.isInteger(c.auditCount) || !Number.isInteger(c.eventCount) ||
      c.auditCount<auditEnd || c.auditCount>last.audit.length || c.eventCount<eventEnd || c.eventCount>last.database.events.length) {
      invalid('提交边界与岗位或交接记录不一致。');
    }
    auditEnd=c.auditCount; eventEnd=c.eventCount;
  }
  if (commits.length && (auditEnd!==last.audit.length || eventEnd!==last.database.events.length)) invalid('当前运行含未提交的数据。');
  const cursors = legacy.map((cp,i)=>({id:'S'+(i+1),phase:cp.phase,round:cp.round||1,at:null,action:'saved_snapshot'}));
  for (const c of commits) cursors.push({id:c.id,phase:c.phase,round:c.round,at:c.at,action:c.action});
  const idx = at == null || at==='latest' ? cursors.length-1 : cursors.findIndex(c=>c.id===at);
  if (idx<0) {
    if ((!commits.length && /^C\d+$/.test(at)) || /^evt-\d+$/.test(at)) {
      throw boardError('HISTORY_UNAVAILABLE','该位置没有单独保存的提交视图。');
    }
    throw boardError('CURSOR_NOT_FOUND','找不到该提交游标。');
  }
  const history = {mode: idx<legacy.length ? 'saved_snapshots' : commits[0]?.action==='baseline'?'from_baseline':'commits',
    cursors:cursors.slice(0,idx+1)};
  const cursor = cursors[idx].id;
  if (idx<legacy.length) {
    const snapshot=legacy[idx];
    return {snapshot,cursor,history,commits:[],planLog:legacy.slice(0,idx+1).map(cp=>cp.outputs.plan).filter(Boolean)};
  }
  const visible = commits.slice(0,idx-legacy.length+1), until=visible.at(-1), outputs={}, planLog=[];
  let experiment;
  for (const c of visible) {
    if (Object.hasOwn(c,'experiment')) experiment=c.experiment;
    for (const key of c.removedOutputs || []) delete outputs[key];
    for (const [key,value] of Object.entries(c.outputs || {})) {
      if (key==='__proto__'||key==='constructor'||key==='prototype') invalid('提交字段无效。');
      outputs[key]=value;
    }
    if (c.outputs?.plan) planLog.push(c.outputs.plan);
  }
  const snapshot={runId:last.runId,phase:until.phase,round:until.round,goal:until.goal,experiment,audit:last.audit.slice(0,until.auditCount),outputs,
    database:restoredDatabase(last.database,until.eventCount),handoff:until.handoff || null};
  return {snapshot,cursor,history,commits:visible,planLog};
}
