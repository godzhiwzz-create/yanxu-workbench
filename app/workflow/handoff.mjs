// A named colleague supplies evidence. The original owner keeps its order and acceptance authority.
import {readResearchDetail} from './discuss.mjs';
import {assertDirectionAllowsWork} from './research-direction.mjs';

const workerRoles = new Set(['director', 'knowledge', 'experiment', 'resources', 'maintenance']);
const isText = value => typeof value === 'string' && !!value.trim();
export const canConsult = hold => !!hold && workerRoles.has(hold.nextOwner) && hold.nextOwner !== hold.role;

export function handoffNote(data, role) {
  const refs = Array.isArray(data.evidence) ? data.evidence.filter(isText) : [];
  return {outcome:data.outcome, role, requestedAt:new Date().toISOString(),reason:data.reason, nextOwner:data.nextOwner || role,
    nextAction:data.nextAction, evidence:[...new Set(refs)]};
}

export function handoffSources(cp,refs) {
  const evidence = [], missing = [];
  for (const ref of (refs || []).slice(0, 8)) {
    try {
      const detail = readResearchDetail(cp, ref);
      const text = JSON.stringify(detail.data);
      evidence.push(text.length > 3500 ? {ref, excerpt:text.slice(0, 3500), truncated:true} : {ref, data:detail.data});
    } catch { missing.push(ref); }
  }
  return {evidence,missing};
}

// Use the checkpoint cursor so an answer for an earlier hold cannot release its successor.
export function handoffReference(cp){
 return cp.handoff && (cp.commits?.at(-1)?.id || [cp.phase,cp.round||1,cp.handoff.resumePhase,cp.handoff.task].join('/'));
}

// These paths stop at a proposal, or finish reporting measurements already taken.
// Delegate and preflight can proceed directly into a new measurement in the same run.
const nonExecutionPhases=new Set(['intake','catalog','propose','configure','amendment','nextRound','report','review','maintain','continue','correction']);
export function handoffScope(hold){
 return nonExecutionPhases.has(hold?.resumePhase)?'prepare':'execute';
}

export function directorHandoffDecision(cp,{handoffRef,resolution,refs=[],kind='operational'},{question,operation}){
 const hold=cp.handoff;
 if(!hold||handoffRef!==handoffReference(cp))throw Error('请核对当前尚待办理的交接。');
 if(!isText(question)||!isText(resolution)||resolution.length>1200)throw Error('负责人接续须有本次研究对话和具体办理意见。');
 const scope=handoffScope(hold);
 assertDirectionAllowsWork(cp,scope);
 if(!Array.isArray(refs)||refs.length>8||refs.some(ref=>!isText(ref))||new Set(refs).size!==refs.length||handoffSources(cp,refs).missing.length)
  throw Error('补件引用须指向当前可回读的原件。');
 const sourceTurn='Q'+((cp.discussionLog||[]).length+1);
 const direction=cp.researchDirection;
 if(!['operational','direction'].includes(kind))throw Error('请区分方向选择和方向内的办理决定。');
 if(kind==='direction'&&
    !((direction?.mode==='proceed'||scope==='prepare'&&direction?.mode==='prepare')&&direction.sourceTurn===sourceTurn&&direction.operation===(operation||sourceTurn)))
  throw Error('改变既定目标或判断标准时，请先在当前对话记录研究者的方向选择。');
 if(hold.outcome==='blocked'&&!refs.length)throw Error('请先取得可回读的回执或实验依据，再让原岗位复核缺口。');
 return {actor:'director',kind,handoffRef,summary:resolution.trim(),cited:[...refs],sourceTurn,
  ...(operation?{operation}:{}),...(direction?{directionTurn:direction.sourceTurn}:{})};
}

export async function consultHandoff(cp, hold, invoke, model) {
  if (!canConsult(hold)) throw Error('这项补件由原岗位或研究者直接办理。');
  if (hold.consultation?.resolved) return hold.consultation;
  const {evidence,missing}=handoffSources(cp,hold.evidence);
  const offered = new Set(evidence.map(item => item.ref));
  const check = data => {
    if (!isText(data?.summary) || data.summary.length > 3000 || !Array.isArray(data.cited) ||
        data.cited.some(ref => !offered.has(ref)) || typeof data.resolved !== 'boolean' ||
        (data.resolved && !data.cited.length)) throw Error('补件须交付核对说明、是否解决和实际取回的引用。');
  };
  const label = '核对原工单的补件';
  const result = await invoke({role:hold.nextOwner, task:'根据交接和所附证据核对这一项问题。引用限实际收到的 evidence.ref。沿用冻结方案、数据、预算与执行目标。需要改变授权边界或证据不足时答 resolved:false，说明还缺什么。返回 JSON {summary,cited,resolved}。',
    input:{from:hold.role,...(hold.orderId?{orderId:hold.orderId}:{}),...(hold.planRef?{planRef:hold.planRef}:{}),reason:hold.reason, nextAction:hold.nextAction, evidence, missing},
    receipt:{label,expect:{summary:'本次核对',cited:['实际回读的 ref'],resolved:'布尔值'},check}}, model);
  check(result.data);
  return {role:hold.nextOwner,completedAt:new Date().toISOString(),summary:result.data.summary.trim(), cited:[...new Set(result.data.cited)],
    resolved:result.data.resolved, ...(result.model?{model:result.model}:{}), ...(result.policy?.sessionID?{sessionID:result.policy.sessionID}:{})};
}
