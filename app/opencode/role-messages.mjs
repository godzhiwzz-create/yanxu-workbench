import {handoffReference} from '../workflow/handoff.mjs';
import {projectWorkProgress,currentWorkAlerts} from '../workflow/work-progress.mjs';
import {projectExecutionFacts} from '../workflow/discussion-facts.mjs';
// Foreground conversations get a preview. The director can fetch the complete index
// via project_state when the research question actually needs it.
const previewSize = 8;
const paperIdentity = ({id, title}) => ({id, title});

export function directorMessage(project, question, decision) {
  const {cp, papers} = project;
  const queue = cp.paperQueue || [];
  const readings = cp.pendingReadings || [];
  const investigations=Object.values(cp.archivedEvidence||{}).filter(entry=>entry?.origin?.execution==='background');
  const alerts=currentWorkAlerts(projectWorkProgress(project));
  const recent = (cp.discussionLog || []).slice(-2);
  // A dispatch answer was published in the tool call rather than a native assistant text message.
  const history = project.hostSessions?.director ? recent.filter(t=>t.delivery==='background_dispatch') : recent;
  return {
    question, goal: project.goal, phase: cp.phase, execution:projectExecutionFacts(cp,project.hostJobs),
    ...(alerts.length?{workAlerts:{total:alerts.length,items:alerts.slice(0,3).map(({role,ref,state,reason,nextAction})=>({role,ref,state,reason,nextAction}))}}:{}),
    ...(investigations.length?{backgroundInvestigations:investigations.slice(-previewSize).map(({origin,data,ref})=>({
      turn:origin.task?.turn,directionRevision:origin.directionRevision,role:origin.role,goal:data.title?.slice(0,140),status:data.status,...(origin.workType?{workType:origin.workType,stage:data.stage,jobId:data.jobId,mandateRef:origin.mandateRef||ref,deliverable:origin.mandate?.deliverable?.slice(0,200),outcome:data.outcome?.state}:{}),ref
    }))}:{}),
    ...(cp.handoff ? {handoff: {
      ref:handoffReference(cp),outcome:cp.handoff.outcome, reason:cp.handoff.reason?.slice(0,400),
      nextOwner:cp.handoff.nextOwner, nextAction:cp.handoff.nextAction?.slice(0,400),
      ...(cp.handoff.consultation?{consulted:cp.handoff.consultation.role,resolved:cp.handoff.consultation.resolved}:{})
    }} : {}),
    ...(project.hostJobs?.length?{hostJobs:project.hostJobs.slice(0,previewSize).map(({id,capability,status,receiptRef})=>({id,capability,status,receiptRef}))}:{}),
    ...(decision?.ref ? {experimentDecision: decision} : {}),
    ...(cp.researchDirection?{researchDirection:cp.researchDirection}:{}),
    ...(project.environmentOrders?.length?{environments:project.environmentOrders.slice(-3).map(({id,status,receiptRef})=>({id,status,receiptRef}))}:{}),
    recent: history.map(turn => ({actor: turn.actor || 'researcher', question: turn.question, answer: turn.answer.slice(0, 600)})),
    paperQueue: queue.slice(-previewSize).map(({key, title, status}) => ({key, title, status})),
    readingsAwaitingRegistration: readings.slice(-previewSize).map(({paper}) => paperIdentity(paper)),
    materials: papers.slice(-previewSize).map(paperIdentity),
    directoryTotals: {paperQueue: queue.length, readingsAwaitingRegistration: readings.length, materials: papers.length},
    instruction: '普通对话可直接回答。随附目录各列最近八项，完整项目目录可用 project_state 查询。你决定本轮怎么核实证据。workAlerts 是主管从原工单交回的当前阻碍。你可自行核查原因、调整办理路径；在汇报受影响的工作时说明由谁接续。普通讨论可并行继续。已委派的调查从原单接回。依据手头已有材料解释可以先讨论的判断，标出待核部分。初筛陌生论文可用 read_paper 的 overview 浏览题录与摘要，复核关键数字或论点时再按页或段取原文。只需后台归档的材料可用 queue_papers 排入已有清单。独立试跑按自己的作业回执汇报，正式方案缺少的执行器或输入要指明方案版本。回读原文后用 [完整ref] 引用。',
  };
}

// Both the foreground turn and the batch reporter may cite only a reference
// returned by successful evidence reads in that run.
export function citedReferences(answer, supplied = new Set()) {
  const references = [...answer.matchAll(/\[([^\]\n]{1,512})\]/g)].map(match => match[1]);
  return [...new Set(references.filter(ref => supplied.has(ref) || /^(?:X:|L\d+:|(?:intake|localFacts)\/|[^@\[\]\r\n]+@[1-9]\d*(?=\/|$)|[A-Z]+\d+(?:#?\/|$))/.test(ref)))];
}

export function citationProblem(answer,cited,supplied,{requireEvidence=true}={}) {
  // Ordinary Markdown links and inline examples can use "ref" as a label.
  const prose=answer.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g,'');
  if(/\[(?:[^\]\n]{0,32}\s+)?ref\](?![(:\[])/iu.test(prose))return 'missing_reference';
  if(cited.some(ref=>!supplied.has(ref)))return 'unread_reference';
  if(requireEvidence&&!cited.length&&[...supplied].some(ref=>!ref.startsWith('X:delegation/')))return 'missing_reference';
  return null;
}
