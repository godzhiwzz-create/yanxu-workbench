// Only this boundary knows the Harness API. Event attribution uses the relay's
// exact message id and turn, never the newest reply in the conversation.
import {realpathSync} from 'node:fs';
import {requireThat} from './project.mjs';

export function receipt(events, id) {
  let slot, target, turn, claimed, consumed, reply, mixed;
  for (const {type, data} of events) {
    if (type === 'agent/inbox/spliced') {
      const {start,removedCount=0,inserted} = data;
      const at = inserted.findIndex(m=>m.id===id && m.source?.kind==='yanxu-team');
      // Track the position, not the whole inbox. The window may start mid-history.
      if (at>=0) {
        target = data.target;
        slot = start+at;
      } else if (slot!==undefined && data.target===target && start<=slot) {
        if (slot<start+removedCount) {
          if (data.outcome==='canceled') return {state:'interrupted'};
          consumed = turn;
          slot = undefined;
        } else slot += inserted.length-removedCount;
      }
    }
    if (type === 'turn/start') { turn = data.turn; mixed = false; }
    if (type === 'user/message' && data.id!==id &&
        ['user','yanxu-team'].includes(data.source?.kind)) mixed = true;
    if (type === 'user/message' && data.id === id && data.source?.kind === 'yanxu-team') {
      requireThat(turn !== undefined, '无法确定回报所在轮次');
      claimed = turn;
    }
    if (type==='turn/end') {
      turn = undefined;
      if (claimed===undefined && data.turn===consumed && data.reason.kind!=='completed') return {state:'interrupted'};
    }
    if (claimed === undefined) continue;
    if (type === 'assistant/message' && data.turn === claimed) {
      reply = data.interrupted ? '' : data.message.content.filter(p=>p.type==='text').map(p=>p.text).join('\n').trim();
    }
    if (type === 'turn/end' && data.turn === claimed) {
      if (mixed) return {state:'mixed'};
      return data.reason.kind === 'completed' && reply ? {state:'replied', reply} : {state:'interrupted'};
    }
  }
  return {state:claimed !== undefined ? 'working' : slot !== undefined ? 'queued' : 'unknown'};
}

export class Harness {
  constructor(ctx) {
    this.ctx = ctx;
    this.sessions = ctx.sessionController;
    this.registry = ctx.workspaceRegistry;
  }
  workspace(agent) {
    requireThat(agent && this.ctx.agents.get(agent.id) === agent &&
      !agent.session.header.origin && !agent.session.header.parentSession, '请在项目的普通会话中操作');
    const w = this.registry.list().find(item=>item.sessionIds.includes(agent.id));
    requireThat(w && !this.registry.archivedSessionIds.includes(agent.id) &&
      realpathSync(agent.session.header.cwd)===w.path, '请先在本地项目中打开会话');
    return w;
  }
  writable(agent) {
    const policy = this.ctx.sandboxPolicy.resolve({session:agent.session});
    requireThat(['workspace-write','danger-full-access'].includes(policy.mode), '当前项目只读，未写入或派单');
    return policy.mode;
  }
  member(team, sid) {
    const w = this.registry.get(team.workspace);
    return w?.path === team.root && w.sessionIds.includes(sid) && !this.registry.archivedSessionIds.includes(sid);
  }
  async resolve(team, sid) {
    requireThat(this.member(team, sid), '会话不在当前项目或已归档');
    const {agent} = await this.sessions.resolveAgent(sid);
    requireThat(agent?.id===sid && this.workspace(agent).id===team.workspace, '原会话不可用');
    return agent;
  }
  async open(team, seat, title) {
    if (!this.member(team, seat.id)) {
      requireThat(!seat.attached && !this.registry.archivedSessionIds.includes(seat.id), '原会话已脱离项目');
      const result = await this.sessions.create({workspaceId:team.workspace, sessionId:seat.id});
      requireThat(result.sessionId===seat.id, '宿主返回的会话身份不匹配');
    }
    await this.sessions.rename({sessionId:seat.id,title});
  }
  async authorize(team) {
    const owner = await this.resolve(team,team.owner);
    return this.writable(owner);
  }
  async welcome(team, claim) {
    const owner = await this.resolve(team,team.owner);
    const boundary = this.ctx.agents.turnBoundaryOf(owner.session);
    if (boundary.lastTurn!==0 || boundary.openTurnStartSeq!==null) return;
    await this.sessions.rename({sessionId:team.owner,title:'科研负责人'});
    await this.send(team,team.owner,team.welcome,'研究者已在当前空白会话执行 /yanxu。你是科研负责人。简短问候并询问研究问题，等待研究者提出方向。',claim);
  }
  async send(team, target, messageId, text, claim) {
    const agent = await this.resolve(team, target);
    const owner = await this.resolve(team, team.owner);
    const mode = this.writable(owner);
    requireThat(mode==='danger-full-access' || this.writable(agent)==='workspace-write', '接手会话权限高于负责人');
    // A relay must never acquire human approval or goal-setting authority.
    const message = {id:messageId,role:'user',source:{kind:'yanxu-team',requestId:messageId},
      content:[{type:'text',text}]};
    claim();
    agent.followup(message);
    requireThat(await this.ctx.sessions.flush(agent.session), '宿主尚未确认持久化');
  }
  async observe(team, sessionId, id, signal, wait = false) {
    requireThat(this.member(team,sessionId), '原会话已归档或移出项目');
    await this.resolve(team,sessionId);
    const state = wait ? (await this.sessions.wait({sessionId,timeoutMs:5000,maxMessages:1}, signal)).state
      : await this.sessions.state({sessionId},signal);
    const records = [];
    let beforeSeq;
    for (;;) {
      const page = await this.sessions.events({address:{kind:'session',sessionId},
        throughSeq:state.cursor, beforeSeq, maxMessages:40},signal);
      const items = page.records.map(r=>r.event);
      records.unshift(...items);
      const target = records.find(e=>e.type==='user/message' && e.data.id===id);
      const enqueued = items.some(e=>e.type==='agent/inbox/spliced' && e.data.inserted.some(m=>m.id===id));
      if (!page.hasMore || enqueued || (target && records.some(e=>e.type==='turn/start' && e.seq<target.seq))) break;
      if (records.length>10000 || !items.length || items[0].seq===beforeSeq) break;
      beforeSeq = items[0].seq;
    }
    const seen = receipt(records,id);
    if (state.pendingInput?.length && seen.state==='working') return {state:'needs_input'};
    if (seen.state==='queued' && !state.queue?.some(item=>item.id===id)) return {state:'unknown'};
    return seen;
  }
}
