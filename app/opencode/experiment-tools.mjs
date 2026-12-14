import {goalAuthority} from './goal-authority.mjs';
import {pairedQuery,registerProjectState} from './paired-evidence.mjs';
import {canConsult,handoffReference,handoffScope,directorHandoffDecision} from '../workflow/handoff.mjs';
import {assertDirectionAllowsWork} from '../workflow/research-direction.mjs';
import {directionBrief} from './director-context.mjs';
import { z } from 'zod';
import { shortText } from './tool-server.mjs';
import {executionTask} from './execution-task.mjs';
import { hardwareDescription, inspectLocalHardware, inspectPlanResources } from './local-hardware.mjs';
import { checkPythonSyntax } from './python-syntax.mjs';
import { createWorkflow, needsResolution,runUntilDecision } from '../workflow/engine.mjs';
import {
  preparePlan,
  continuingExecution,
  directionAmendment,
  dispatchView,
  validateDispatch,
  directorDispatchDecision,
  planDecisionContext
} from '../workflow/plan-dispatch.mjs';
import { projectBoard } from '../workflow/board.mjs';
import {projectWorkProgress} from '../workflow/work-progress.mjs';
import {decorateProjectJobs} from './workbench-jobs.mjs';
import {projectExecutionFacts} from '../workflow/discussion-facts.mjs';
import { matchingEditions, publishKnowledge } from '../storage/shared-knowledge.mjs';

export function registerExperimentTools(
  server,
  { project, home, save, signal, invoke, question, reportOnly, hostJobs, refreshBackground },
  workers
) {
  const {directorTool}=server;
  const decisionContext = !reportOnly && question ? {current:{turn:'current',question}} : null;
  function refreshPlanContext() {
    const context = decisionContext && planDecisionContext(project.cp, question);
    if (context) Object.assign(decisionContext,context,{current:decisionContext.current});
    return context;
  }
  refreshPlanContext();
  const state = ({turn}={}) => {
    refreshBackground?.();
    if(turn)return executionTask(project,hostJobs,turn);
    const board = projectBoard(project.cp),latest=decorateProjectJobs(project,hostJobs,{evidence:false});
    return {
      dispatch: dispatchView(project.cp),
      readingsAwaitingRegistration: (project.cp.pendingReadings || []).map(({ paper }) => ({
        id: paper.id,
        title: paper.title
      })),
      paperQueue: project.cp.paperQueue || [],
      phase: project.cp.phase,
      execution: projectExecutionFacts(project.cp,latest.hostJobs),
      workAlerts:projectWorkProgress(latest).alerts,
      round: project.cp.round,
      handoff: board.hold ? {...board.hold,ref:handoffReference(project.cp)} : null,
      goal: project.goal,
      experimentInput: board.project.experiment,
      ...directionBrief(project),
      papers: project.papers.map(({ id, title }) => ({ id, title })),
      orders: project.cp.database.orders.map(({ id, to, status, goal }) => ({ id, to, status, goal })),
      plan: board.plans.at(-1),
      experiments: board.experiments
    };
  };
  const inspectHardware = () => inspectLocalHardware(home, signal);
  directorTool(
    'inspect_local_hardware',
    hardwareDescription,
    {},
    inspectHardware
  );
  const stateDescription = reportOnly?'查询本项目的方案、工单和论文登记目录。':'不传参数查项目概况，experimentInput 列出已导入数据的指标、单位、改善方向与批次数。传 turn（如 Q2 或 current）可按研究者原话追查主管委托、环境单、实际作业、各次回执与答复状态。工单的当前状态可以来自另一次尝试，按 receipts 核对这次委托实际获准的结果。';
  const stateSchema=reportOnly?{}:{turn:z.string().regex(/^(current|Q[1-9]\d*)$/).optional(),paired:pairedQuery};
  for(const target of [server,...(workers&&!reportOnly?[workers.experimentServer,workers.resourceServer]:[])])
    registerProjectState(target,stateDescription,stateSchema,state,{project,save});
  async function advance(first = {}) {
    if (!project.papers.length && project.cp.phase==='intake') throw Error('形成实验提案需要先入库支撑材料。');
    const flow = createWorkflow({
      checkpoint: project.cp,
      invoke,
      inspectHardware,
      onCheckpoint: async (cp) => {
        signal.throwIfAborted();
        // Role tools own both fields; the engine can be several worker reads behind.
        if (project.cp.archivedEvidence) cp.archivedEvidence = project.cp.archivedEvidence;
        if (project.cp.paperCandidates) cp.paperCandidates = project.cp.paperCandidates;
        project.cp = cp;
        save();
        publishKnowledge(cp, project.id);
      }
    });
    const intake = { papers: project.papers, goal: project.goal, library: matchingEditions(project.papers) };
    await runUntilDecision(flow,flow.phase==='intake'?intake:first,signal);
    refreshPlanContext();
    return state();
  }
  directorTool('consult_handoff','把当前交接转给指定的接手岗位核对原件。收到有依据的补件后可用 resume:true 让原岗位沿同一工单复核。', {resume:z.boolean().optional()},async({resume})=>{
    const hold=project.cp.handoff;
    if(!needsResolution(project.cp.phase)||!canConsult(hold))throw Error('当前没有可转交其他岗位的补件。');
    if(resume&&!hold.consultation?.resolved)throw Error('先转交并取得有依据的补件，再接续原单。');
    assertDirectionAllowsWork(project.cp,handoffScope(hold));
    goalAuthority(project,handoffScope(hold));
    return advance(resume?{}:{consult:true});
  });
  directorTool('resolve_handoff','科研负责人对当前补件给出办理决定并沿原单交原岗位复核。blocked 需提供实际可回读的依据。对方请求转给人的日常技术选择仍可由负责人办理。改变目标或科学判断标准时用 kind:direction 并先记录本轮方向决定。',{
    handoffRef:shortText,kind:z.enum(['operational','direction']).optional(),resolution:z.string().trim().min(1).max(1200),refs:z.array(shortText).max(8).optional()
  },args=>{
    const authority=goalAuthority(project,handoffScope(project.cp.handoff));
    const decision=directorHandoffDecision(project.cp,args,{question,operation:project.lastRun?.op});
    return advance({directorResolution:authority?{...decision,decidedInTurn:decision.sourceTurn,...authority}:decision});
  });
  async function confirmPlan(ref, scope, authorization={source:'plan_control',scope,planRef:ref}) {
    if(authorization.source==='director_decision'&&scope==='execute'&&continuingExecution(project.cp,ref)){
      project.cp.planAuthorization=authorization;
      save();
      await advance();
      return dispatchView(project.cp);
    }
    validateDispatch(project.cp, ref, scope);
    await preparePlan({
      project, authorization,
      ref,
      invoke,
      checkPythonSyntax,
      inspect: (plan) => inspectPlanResources(home, signal, plan),
      save,
      signal
    });
    signal.throwIfAborted();
    if (scope === 'execute')
      await advance({ approve: true, expectedRevision: project.cp.outputs.plan.revision || 1 });
    return dispatchView(project.cp);
  }
  directorTool(
    'dispatch_plan',
    '负责人根据本轮对话和已定方向安排本版工单。prepare 并行准备实验实现和核对资源，execute 包含准备、执行、验收与归档。可在同轮拟案后派单。已有执行单中断时用 execute 接续。只讨论或暂停时保持讨论。reason 可说明派单依据。',
    { planRef: shortText, scope: z.enum(['prepare','execute']).optional(), reason: z.string().max(600).optional(), approvalTurn: shortText.optional() },
    async (args) => {
      const decision = directorDispatchDecision(refreshPlanContext(), project.cp, args, {operation:project.lastRun?.op});
      const authority=goalAuthority(project,decision.scope);
      if(authority)Object.assign(decision,{decidedInTurn:decision.sourceTurn,...authority});
      decisionContext.current.dispatchDecision = decision;
      return confirmPlan(decision.planRef, decision.scope, decision);
    }
  );
  directorTool(
    'revise_metric_direction',
    '根据对话修订配对指标的改善方向。返回新版本与事前预期，按已定研究方向决定后续工单。',
    {planRef: shortText, better: z.enum(['higher','lower'])},
    async ({planRef,better}) => {
      if (planRef!==refreshPlanContext()?.ref) throw Error('请先核对当前方案版本。');
      return advance(directionAmendment(project.cp,planRef,better));
    }
  );
  directorTool(
    'design_experiment',
    '依据当前研究问题拟定提案并列出事前预期。负责人按对话决定是否在本轮派单，以及准备或执行的范围。',
    {},
    async () => {
      if (!['intake', 'catalog', 'propose'].includes(project.cp.phase)) return state();
      if (question && !project.cp.pendingPlanRequest) {
        project.cp.pendingPlanRequest = question;
        save();
      }
      return advance();
    }
  );
  return { advance, confirmPlan, decisionContext };
}
