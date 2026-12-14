// Make the assigned role and deliverable explicit to both the browser and OpenCode.
// Routing comes from the issued order. A model supplies only the work product.
import {handoffNote,handoffSources} from './handoff.mjs';
import {directionScope} from './research-direction.mjs';
import {recentDiscussion} from './research-memory.mjs';
import {pairedReplayScript} from './adapters/paired-values.mjs';
import {hardwareView,memoryFacts} from './memory-facts.mjs';

export function resourcePreparationSummary(device={}){
 const facts=[device.target,device.cpuModel,device.logicalCpus?device.logicalCpus+' 个逻辑核':null,
  memoryFacts(device).memorySummary,
  device.implementation?.available?'已找到 '+device.implementation.executor+' 执行器':null].filter(Boolean);
 return '资源准备核对'+(facts.length?'：'+facts.join('，'):'')+'。'+(device.limit?device.limit+'。':'')+'本单仅准备，未启动实验。';
}

export function preparationOrder(order, checkpoint, device, previousBlock, handoff) {
  const plan = checkpoint.outputs.plan;
  const experiment = order.to === 'experiment';
  const replay = experiment && checkpoint.experiment?.type === 'paired-values' &&
    plan.protocol?.executor === 'paired-values-v1';
  const needsCode = experiment && !replay;
  const input = {
    order: {id: order.id, from: order.from, to: order.to, scope: 'prepare'},
    mandate: {ref:order.planRef,owner:'experiment'},
    planRef: order.planRef,
    question: plan.question,
    protocol: plan.protocol,
    ...(checkpoint.researchDirection?{researchDirection:directionScope(checkpoint)}:{}),
    expectations: plan.expectations,
    requirements: plan.requirements,
    ...(previousBlock ? {previousBlock} : {}), ...(handoff ? {handoff} : {}),
    ...(plan.researcherRequest ? {researcherRequest: plan.researcherRequest} : {}),
  };
  if (!replay) {
    input.rationale = plan.rationale;
    input.recentDiscussion = recentDiscussion(checkpoint).map(turn => ({
      question: turn.question.slice(0, 400), answer: turn.answer.slice(0, 1400),
    }));
  }
  if (!experiment) input.device = hardwareView(device);
  if(handoff?.consultation?.resolved)input.handoffEvidence=handoffSources(checkpoint,handoff.consultation.cited).evidence;
  let task = '依据 device 实测、协议与实验目标核对可用资源、适用后端、需要补查的代码依赖与执行条件。只报告已核事实。返回 JSON {summary}。';
  if (replay) {
    task = '本版使用已注册的 CPU 配对执行器，工作台随回单提供按冻结输入复算的脚本。请核对指标方向、比较对象和验收项，用 JSON {summary} 简短交代逐项回报口径及本次准备的边界。';
  } else if (experiment) {
    task = '按本版实验问题和事前预期，交付可保存为 experiment.py 的 Python 实现或最小可运行预实验。对齐研究讨论中的比较臂、资源预算、输入参数和回报字段。缺少私有输入时保留明确参数和检查。返回 JSON {summary,code}，code 是纯 Python 源码，summary 说明实现范围、依赖和未运行项。';
  }
  const receipt = {
    label: experiment ? '实验准备' : '资源核对',
    expect: needsCode ? {summary: '简短交付说明', code: 'Python 源码'} : {summary: '本单核对结论'},
    check(data) {
      if (typeof data?.summary !== 'string' || !data.summary.trim() || data.summary.length > 5000) {
        throw Error('需要非空的交付说明 summary，最多 5000 字');
      }
      if (needsCode && (typeof data.code !== 'string' || !data.code.trim() || data.code.length > 250000)) {
        throw Error('需要可保存的 Python 源码 code');
      }
    },
  };
  return {
    request: {role: order.to, task, input, receipt},
    report({data, model}) {
      if (data?.outcome === 'blocked' || data?.outcome === 'decision') {
        const reason = [data.reason, data.nextAction].filter(value => typeof value === 'string' && value.trim());
        const error = Error([receipt.label + (data.outcome === 'decision' ? '待决定' : '受阻'), ...reason].join('。'));
        error.handoff = handoffNote(data, order.to);
        throw error;
      }
      receipt.check(data);
      const report = {summary: data.summary};
      if (model) report.model = model;
      if (!experiment) {
        report.device = device;
        report.summary = resourcePreparationSummary(device);
        report.assessment = data.summary;
      }
      else if (replay) {
        report.code = pairedReplayScript(plan.protocol);
        report.codeLanguage = 'javascript';
      } else {
        report.code = data.code;
        report.codeLanguage = 'python';
      }
      return report;
    },
  };
}
