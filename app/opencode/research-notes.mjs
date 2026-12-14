import {createHash} from 'node:crypto';
import {z} from 'zod';
import {keepEvidence} from './evidence-cache.mjs';
import {shortText} from './tool-server.mjs';

export function registerResearchNotes(server,{project,save,question}){
 if(!question)return;
 server.directorTool('record_research_note','判断改变或阶段交接时，写一份取代上一份的短摘要，保留仍有效的约束。证据只填本轮回读的 ref。不会授权实验。',{
  judgement:shortText,counterevidence:shortText,next:shortText,
  evidence:z.array(shortText).max(4).optional()
 },input=>{
  if(input.evidence?.some(ref=>!server.supplied.has(ref)))throw Error('先回读要保留的证据，再记录判断。');
  const {cp}=project,turn=project.lastRun?.pendingTurn?.id||'Q'+((cp.discussionLog||[]).length+1);
  const digest=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const ref='X:research-note/'+turn+'/'+digest;
  const old=cp.researchNotes;
  if(old?.at(-1)!==ref){
   cp.researchNotes=[...(old||[]),ref];
   try{
    keepEvidence(project,save,{[ref]:{ref,kind:'research-note',origin:{turn,operation:project.lastRun?.op,phase:cp.phase},data:{title:'阶段判断 '+turn,...input}}});
   }catch(error){
    if(old)cp.researchNotes=old;else delete cp.researchNotes;
    throw error;
   }
  }
  return {ref,turn};
 });
}
