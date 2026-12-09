import {planDecisionContext,directorDispatchDecision,directionAmendment} from './workflow/plan-dispatch.mjs';
import {directorHandoffDecision,handoffReference} from './workflow/handoff.mjs';
import {recordResearchDirection} from './workflow/research-direction.mjs';
import {matchUnits} from './workflow/question-units.mjs';
import {researchGraph} from './research-graph.js';
import {searchPapers,openPaper} from './literature.js';
import {createWorkflow} from './workflow/engine.mjs';
import {completeReaderNotes} from './workflow/reader-article.mjs';
import {callRole} from './workflow/model.mjs';
import {discussResearch} from './workflow/discuss.mjs';
import {collectLibrary,hasRegisteredPaper} from './workflow/library-intake.mjs';

export function libraryRuns(projects){
 return projects.flatMap(p=>[p.cp,...(p.cp.readingRuns||[])]);
}

// The project owns its evidence. A different conversation can reuse an accepted edition.
export async function runResearchTurn({project,projects,question,model,saveReading,note,dispatch,designExperiment,resumeWork,operation,attachments=[]}){
 let cp=project.cp;
 const runs=libraryRuns(projects);
 const known=new Map(),localIds=new Set();
 for(const run of runs){
  const order=run.database.orders.find(o=>o.id==='K1'&&o.status==='accepted');
  if(!order)continue;
  for(const paper of order.sourceRefs)known.set(paper.id,paper);
 }
 for(const run of [cp,...(cp.readingRuns||[])]){
  for(const node of run.database.knowledge){if(node.kind!=='observation')localIds.add(node.id);}
 }
 for(const paper of project.papers)known.set(paper.id,paper);
 const recent=(cp.discussionLog||[]).slice(-2).map(t=>({actor:t.actor||'researcher',question:t.question.slice(0,450),answer:t.answer.slice(0,650)}));
 const tokens=question.toLowerCase().match(/[a-z0-9]{2,}|[\p{Script=Han}]{1,2}/gu)||[];
 const matches=matchUnits(question,runs.flatMap(run=>run.database.knowledge.filter(n=>n.questionUnits?.length)
  .map(n=>({ref:n.id,title:n.title,units:n.questionUnits,scopes:n.scopes}))));
 const directory=[...known.values()].map(p=>{
  const title=p.title.toLowerCase();
  const questions=matches.filter(m=>m.edition===p.id).map(m=>m.question);
  return {id:p.id,title:p.title,...(questions.length?{questions}:{}),score:questions.length*20+tokens.reduce((n,t)=>n+(title.includes(t)?3:0),localIds.has(p.id)?2:0)};
 }).sort((a,b)=>b.score-a.score).slice(0,80).map(({score,...paper})=>paper);
 const experimentDecision=dispatch?planDecisionContext(cp,question):null;
 let decision;
 const graph=researchGraph({question,recent,known:directory,note,experimentDecision,researchDirection:cp.researchDirection,
  recordDirection:async choice=>{
   const next={...cp};
   const record=recordResearchDirection(next,choice,{question,operation});
   await saveReading(next,[]);cp=next;
   return record;
  },
  handoff:cp.handoff?{ref:handoffReference(cp),reason:cp.handoff.reason,nextOwner:cp.handoff.nextOwner,nextAction:cp.handoff.nextAction,evidence:cp.handoff.evidence}:null,
  resolveHandoff:resumeWork?async choice=>{
   const directorResolution=directorHandoffDecision(cp,choice,{question,operation});
   cp=await resumeWork({directorResolution});
  }:undefined,
  designExperiment:designExperiment&&['intake','catalog','propose'].includes(cp.phase)&&project.papers.length?async()=>{
   cp=await designExperiment(question);
   return planDecisionContext(cp,question);
  }:undefined,
  reviseDirection:async ({planRef,better})=>{
   const action=directionAmendment(cp,planRef,better);
   const flow=createWorkflow({checkpoint:cp,model});
   await flow.step(action);
   cp=flow.snapshot();
   await saveReading(cp,[]);
   return planDecisionContext(cp,question);
  },
  dispatch:dispatch&& (async choice=>{
   decision=directorDispatchDecision(planDecisionContext(cp,question),cp,choice,{operation});
   cp=await dispatch(decision.planRef,decision.scope,decision);
   return decision;
  }),
  ask:async(task,input)=>{
   const {data}=await callRole({role:'director',task,input:attachments.length?{...input,userAttachments:attachments}:input},model);
   if(['blocked','decision'].includes(data?.outcome))throw Error([data.reason,data.nextAction].filter(Boolean).join(' '));
   return data;
  },
  search:async query=>{
   if(model.token && query.includes(model.token))throw Error('检索词包含模型密钥。');
   return searchPapers(query,undefined,model.signal,source=>note('正在通过 '+source+' 检索「'+query+'」'));
  },
  read:async(id,hits)=>{
   const saved=known.get(id),paper=saved||hits.find(p=>p.id===id);
   note((saved?'正在回读':'正在获取')+'《'+paper.title+'》的阅读材料');
   return saved||openPaper(paper,undefined,model.signal);
  },
  register:async papers=>{
   const own=[cp,...(cp.readingRuns||[])];
   const fresh=papers.filter(p=>!own.some(run=>hasRegisteredPaper(run,p)));
   const local=papers.filter(p=>!fresh.includes(p)).map(p=>p.id);
   if(local.length){
    const next=structuredClone(cp),library=collectLibrary(runs);let changed=false;
    for(const run of [next,...(next.readingRuns||[])])if(await completeReaderNotes(run,local,task=>callRole(task,model),library))changed=true;
    if(changed){await saveReading(next,[]);cp=next;}
   }
   if(!fresh.length)return;
   const reading=createWorkflow({model,experiment:null});
   await reading.step({papers:fresh,library:collectLibrary(runs),goal:question});
   if(reading.phase==='catalog')await reading.step();
   const receipt=reading.snapshot();
   if(!receipt.database.orders.some(o=>o.id==='K1'&&o.status==='accepted'))throw Error(receipt.hold?.reason||'本次材料尚未通过知识主管登记。');
   cp={...cp,readingRuns:[...(cp.readingRuns||[]),receipt]};
   await saveReading(cp,fresh);
  },
  answer:s=>discussResearch(cp,{question,model,attachments,widgets:true,focus:s.papers?.map(p=>p.id)||[],toolLog:s.trace})
 });
 const result=(await graph.invoke({})).result;
 if(decision)Object.assign(result.discussionLog.at(-1),{dispatchDecision:decision,dispatchScope:decision.scope});
 return result;
}
