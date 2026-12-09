import {createHash} from 'node:crypto';
import {assertDirectionAllowsWork} from '../workflow/research-direction.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const human=turn=>turn&&(!turn.actor||turn.actor==='researcher');

function humanDirection(project){
 const dir=project.cp.researchDirection;
 if(!dir||dir.projectId!==project.id)return null;
 return project.cp.discussionLog?.find(t=>human(t)&&t.id===dir.sourceTurn&&t.operation===dir.operation&&
  typeof t.question==='string'&&dir.sourceHash===hash(t.question))||null;
}

export function goalExecutionScope(project){
 const dir=project.cp.researchDirection;
 if(!humanDirection(project))return null;
 return {direction:dir.direction,revision:dir.revision||1,mode:dir.mode,limits:dir.limits||'',sourceTurn:dir.sourceTurn,operation:dir.operation};
}

// Only a direction recorded against an actual researcher turn may grant execution.
// The goal switch itself records a follow-up mandate; its system turns cannot grant permissions.
export function goalAuthority(project,scope,{goalSource=project.lastRun?.goalSource,requiresRun=false}={}){
 if(!goalSource)return null;
 const cp=project.cp,dir=cp.researchDirection,history=cp.discussionLog||[];
 assertDirectionAllowsWork(cp,scope);
 const source=humanDirection(project);
 const needsDirection=scope==='execute'||requiresRun;
 if(needsDirection&&goalSource.directionOperation&&goalSource.directionOperation!==dir?.operation)
  throw Error('当前执行授权的来源已变化，请按新方向核对后接续。');
 if(needsDirection&&(!source||!(dir.mode==='proceed'||scope==='prepare'&&dir.mode==='prepare')))
  throw Error('目标模式需要真实研究者发言中已记录的执行范围。可先讨论、查证或拟案，并汇报仍缺的方向决定。');
 const mandate=source||history.find(t=>human(t)&&t.id===goalSource.turn);
 return {sourceTurn:mandate?.id??null,sourceHash:mandate?hash(mandate.question):null,quote:mandate?.question?.slice(0,700)||'研究者启动目标模式，授权准备工作。',
  ...(mandate?.startedAt?{sourceStartedAt:mandate.startedAt}:{}),goalSource};
}
