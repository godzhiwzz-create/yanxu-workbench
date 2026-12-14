import {directionScope,evidenceContract} from '../workflow/research-direction.mjs';

// A cache hit is cheaper to bill but still occupies the same context window.
// This is the last model step's footprint, not the sum billed across tool calls.
const windowBudget=32*1024;
const unmeteredTurnLimit=8;
function footprint(usage){
 const count=value=>Number.isFinite(value)&&value>0?value:0;
 return Math.max(count(usage?.total),count(usage?.input)+count(usage?.cache?.read)+
  count(usage?.cache?.write)+count(usage?.output)+count(usage?.reasoning));
}

function needsRenewal(project,session){
 const last=project.lastRun;
 if(last?.action==='talk'&&!last.goalSource&&last.state!=='completed')return true;
 const history=project.cp.discussionLog||[];
 let turns=0;
 for(let i=history.length-1;i>=0;i--){
  const turn=history[i];
  const call=turn.calls?.findLast(c=>c.role==='director'&&c.session===session);
  if(!call)continue;
  // Dispatch can close the provider stream before a final assistant message.
  if(turn.delivery==='background_dispatch')return true;
  const tokens=footprint(call.usage);
  if(tokens>=windowBudget)return true;
  if(tokens)return false;
  if(++turns>=unmeteredTurnLimit)return true;
 }
 return false;
}

// The runtime owns session IDs only. Permissions, tools and durable state always
// use the original project. A goal wake cannot replace the researcher's thread.
export function directorRuntimeProject(project,{automatic=false,conversation=true}={}){
 if(automatic)return {id:project.id};
 const session=project.hostSessions?.director;
 if(conversation&&session&&needsRenewal(project,session))delete project.hostSessions.director;
 return project;
}

export function directionBrief({id,cp}){
 const researchDirection=directionScope(cp);
 if(!researchDirection)return {};
 const reviews=new Map();
 for(const row of cp.requirementReviews||[]){
  if(row.projectId===id&&row.revision===researchDirection.revision)reviews.set(row.item,row);
 }
 const progress=(researchDirection.requirements||[]).map(({item})=>{
  const row=reviews.get(item);
  return row?{item,status:row.status,turn:row.sourceTurn,...(row.gap?{gap:row.gap.slice(0,180)}:{}),
   ...(row.refs?.length?{refs:row.refs.slice(0,2)}:{})}:{item,status:'pending'};
 });
 return {researchDirection,...(progress.length?{requirementProgress:progress}:{}),
  evidenceContract:evidenceContract(researchDirection)};
}
