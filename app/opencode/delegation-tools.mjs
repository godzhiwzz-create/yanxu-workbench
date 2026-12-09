import {createHash, randomUUID} from 'node:crypto';
import {z} from 'zod';
import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
import {keepEvidence} from './evidence-cache.mjs';
import {activeTaskOrigin} from './execution-task.mjs';
import {citedReferences} from './role-messages.mjs';

const roles = ['experiment', 'resources'];
const unconfirmedReceipt = '原单已登记，岗位交付尚无可确认的回执。可沿原单核对。';
const question = {
  goal: z.string().trim().min(1).max(4000),
  attemptKey: z.string().trim().min(1).max(128).optional().describe('同一轮确需重新办理相同目标时，给新尝试一个不同的标记。连接重试沿用原值。'),
  evidenceRefs: z.array(z.string().trim().min(1).max(512)).max(12).optional()
};

// A role owns one serial conversation. Refuse only the edge that closes a real wait cycle.
export function guardPeerCalls(invoke) {
  const waiting = new Map();
  return async request => {
    const {from, role} = request;
    if (!roles.includes(from) || !roles.includes(role)) return invoke(request);
    for (let next = role; next; next = waiting.get(next)) {
      if (next === from) throw Error('对方正在等你的回复。先交回你已确认的内容和还需对方决定的条件，对方收到后可继续。');
    }
    waiting.set(from, role);
    try { return await invoke(request); }
    finally { waiting.delete(from); }
  };
}

export function delegationReply(answer, reads) {
  const cited = citedReferences(answer, reads);
  const evidenceRefs = cited.filter(key => reads.has(key));
  const unverifiedRefs = cited.filter(key => !reads.has(key));
  const summary = unverifiedRefs.length
    ? answer.replace(/\[([^\]\n]{1,512})\]/g,(text,key)=>unverifiedRefs.includes(key)?'（该岗未核对来源 '+key+'）':text)
    : answer;
  return {summary,evidenceRefs,unverifiedRefs};
}

// Bind the destination to the executing assignment. A specialist can update only its own work.
export function registerWorkerStatus(server,report,linkJob=false){
 server.sharedTool('report_work_status','原工单真正受阻时立即报给科研负责人，写清原因和下一步。若随后自行解决，用 resumed 解除当前阻塞。正常工具调用和短暂等待无需汇报。',{
  state:z.enum(['blocked','resumed']),reason:z.string().trim().min(1).max(500),nextAction:z.string().trim().min(1).max(400).optional(),
  ...(linkJob?{waitingForJob:z.string().uuid().optional().describe('若只在等待本轮已提交的诊断作业放行或回执，填该作业编号。其他障碍省略。')}:{})
 },report);
}
export function reportedBlocker(previous,{state,reason,nextAction},token){
 if(state==='resumed')return null;
 reason=activityExcerpt(reason,token,300);
 nextAction=activityExcerpt(nextAction,token,220);
 if(previous&&previous.reason===reason&&previous.nextAction===nextAction)return previous;
 return {reason,nextAction,at:new Date().toISOString()};
}

export function registerDelegationTools(server, {experimentServer, resourceServer}, {project, hostJobs, invoke, save, signal, submitBackground, stopBackground}) {
  const workers = {experiment: experimentServer, resources: resourceServer};
  const active = new Map();
  const localScope = randomUUID();
  const inFlight = new Map();

  async function assign(sender, {role, goal, evidenceRefs = [], attemptKey}) {
    signal.throwIfAborted();
    const from = sender.role, parentId = active.get(from);
    const task = activeTaskOrigin(project);
    // Specialized worker tasks do not always have an open-delegation parent.
    // Identical wording in two such tasks does not establish identical intent.
    const scope = from === 'director' || parentId || attemptKey ? (task?.operation || localScope) : randomUUID();
    const identity = [project.id, scope, task?.turn, parentId, from, role, goal, evidenceRefs, attemptKey];
    const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const ref = 'X:delegation/' + id;
    const origin = {from, role, projectId:project.id,directionRevision:project.cp.researchDirection?.revision??null,orderId:id, requestedRefs:evidenceRefs, ...(task ? {task} : {}), ...(parentId ? {parentId} : {}), at:new Date().toISOString()};

    function record(status, summary, refs, unverifiedRefs = []) {
      const workBlocker=project.cp.archivedEvidence?.[ref]?.data.workBlocker;
      if(workBlocker&&status==='returned')status='blocked';
      const data = {title:goal, summary, evidenceRefs:refs, status,...(workBlocker&&{workBlocker})};
      if (unverifiedRefs.length) data.unverifiedRefs = unverifiedRefs;
      if (status !== 'issued') data.finishedAt = new Date().toISOString();
      keepEvidence(project, save, {[ref]:{ref, kind:'delegation', origin:{...origin}, data}});
    }

    async function execute() {
      record('issued', '', []);
      let status, summary, refs = [], unverifiedRefs = [];
      try {
        const result = await invoke({
          role, from, task:'办理这项科研委托', format:'text',
          input:{from, orderId:id, goal, evidenceRefs, ...(parentId ? {parentId} : {}), ...(attemptKey ? {attemptKey} : {})},
          onStart() {
            active.set(role,id);
            return () => active.delete(role);
          }
        });
        ({summary, evidenceRefs:refs, unverifiedRefs} = delegationReply(result.data,workers[role].supplied));
        origin.sessionId = result.policy.sessionID;
        status = 'returned';
      } catch (error) {
        status = signal.aborted ? 'interrupted' : 'failed';
        summary = signal.aborted ? '本次委托已中断，尚未收到岗位回报。' : String(error?.message || error);
      }
      // A storage retry writes the same receipt, without calling the worker again.
      for (let attempt = 0; attempt < 2; attempt++) {
        try { record(status, summary, refs, unverifiedRefs); return; }
        catch (error) { if (signal.aborted) throw error; }
      }
      record('unconfirmed', unconfirmedReceipt, []);
    }

    if (!project.cp.archivedEvidence?.[ref] && !inFlight.has(ref)) {
      const work = execute().finally(() => inFlight.delete(ref));
      inFlight.set(ref, work);
    }
    let writeFailed = false;
    try { await inFlight.get(ref); } catch { writeFailed = true; }
    signal.throwIfAborted();
    const saved = project.cp.archivedEvidence?.[ref];
    if (writeFailed || saved?.data.status === 'issued' || saved?.data.status === 'unconfirmed') {
      if (saved) sender.supplied.add(ref);
      return {role, status:'unconfirmed', code:'delegation_receipt_unconfirmed', ...(saved ? {ref} : {}),
        summary:saved ? unconfirmedReceipt : '未能保存委托，岗位尚未开始办理。'};
    }
    const {status, summary, evidenceRefs:refs} = saved.data;
    // Only the returned assessment belongs to the sender's context.
    sender.supplied.add(ref);
    return {role, status, ref, summary:summary.slice(0,1800), ...(summary.length>1800?{abbreviated:true}:{}), evidenceRefs:refs};
  }
  if (stopBackground) server.directorTool('stop_research_delegation','停止本项目指定的一项后台调查，保留工单与已有回报。', {
    ref:z.string().regex(/^X:delegation\/[a-f0-9]{64}$/)
  }, ({ref})=>stopBackground(ref));
  server.directorTool('delegate_research','把选定的独立调查交给另一岗，以目标和证据引用交接，回收结论。每项委托可按原单回查；不同岗位并行，同一岗位按序办理。相同委托在本轮重送会取回原单，重新办理可指定新的 attemptKey。只需查资料、读证据、评估设备的独立调查可用 background 随即受理，内容随后沿原问题回查；需要当场取得具体判断时可用 sync。要实验主管编写并运行研究程序时，使用 request_scientific_job，完成拟单和审阅后按工单推进。', {
    ...(submitBackground ? {mode:z.enum(['sync','background']).optional()} : {}),
    assignments:z.array(z.object({role:z.enum(roles), ...question})).min(1).max(16)
  }, async ({assignments,mode}) => {
    if (mode === 'background') {
      signal.throwIfAborted();
      const receipts = submitBackground(assignments);
      for (const receipt of receipts) server.supplied.add(receipt.ref);
      return receipts;
    }
    const results = await Promise.allSettled(assignments.map(assignment=>assign(server,assignment)));
    signal.throwIfAborted();
    return results.map((result,i)=>result.status === 'fulfilled' ? result.value : {
      role:assignments[i].role, status:'unconfirmed', code:'delegation_receipt_unconfirmed', summary:'此项交接回执未能确认，先核对已保存的委托。'
    });
  });
  for (const [role, worker] of Object.entries(workers)) {
    registerWorkerStatus(worker,args=>{
      signal.throwIfAborted();
      const id=active.get(role),ref='X:delegation/'+id;
      const entry=project.cp.archivedEvidence?.[ref];
      if(!entry||entry.data.status!=='issued')throw Error('当前没有正在办理的开放委托。请按本岗位当前工单的交付格式回报。');
      const old=entry.data.workBlocker;
      let blocker=reportedBlocker(old,args);
      if(args.waitingForJob&&blocker){
        const task=activeTaskOrigin(project);
        const issued=task&&hostJobs.taskJobs(project.id,{...task,sourceHash:null}).find(j=>j.id===args.waitingForJob&&j.requestedHere&&j.owner===role&&j.capability==='python.diagnostic');
        if(!issued)throw Error('请引用本岗位本轮提交的诊断作业。');
        blocker={...blocker,waitingForJob:issued.id,attempt:issued.current.attempt||1};
      }else if(blocker?.waitingForJob)blocker={reason:blocker.reason,nextAction:blocker.nextAction,at:new Date().toISOString()};
      if(blocker!==(old||null)){
        const data={...entry.data};
        if(blocker)data.workBlocker=blocker;else delete data.workBlocker;
        keepEvidence(project,save,{[ref]:{...entry,data}});
      }
      return {ref,state:args.state};
    },role==='resources'&&!!hostJobs);
    const colleague = role === 'experiment' ? 'resources' : 'experiment';
    worker.sharedTool('consult_colleague','把一个需要另一位主管核查的问题直接交给对方。对方可以回读自己的会话、查资料或办理其职责内的事，再把判断和引用返回本会话。', question,
      args=>assign(worker,{...args,role:colleague}));
  }
}
