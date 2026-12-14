// A public record of actions the workbench actually started or finished.
// Only selected labels enter this feed. Tool payloads, model output and role prompts stay out.
import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
import {roles} from '../workflow/roles.mjs';
import {toolDiagnostic,describeDiagnostic,hasToolDiagnostic} from '../workflow/tool-diagnostics.mjs';

const labels = {
  record_direction:'负责人正在记录研究方向与本轮约定',run_host_job:'科研负责人正在安排本机作业',stop_host_job:'科研负责人正在停止作业',
  delegate_research:'负责人正在委派科研问题',consult_colleague:'正在向另一位主管核实问题',submit_environment:'资源主管正在登记依赖与设备要求',submit_python_diagnostic:'资源主管正在提交本机诊断程序',
  request_scientific_job:'科研负责人正在交付阶段答复，并把实验交给后台拟单',list_host_jobs:'正在核对本项目的作业目录',read_host_job:'正在回读作业的状态与回执',
  request_environment:'正在将项目环境需求交给资源主管',read_environment:'正在回读本机环境工单与自检回执',
  inspect_python_host:'资源主管正在探测本机 Python 和虚拟环境组件',start_environment:'资源主管正在接手已授权的环境工单',
  startup:'正在连接本机科研工作台', project_state:'正在核对课题进度、现有方案和工单',
  record_research_note:'负责人正在整理当前判断、反证和接续安排',
  inspect_local_hardware:'资源核对：正在查询本机处理器、显卡和可用资源',
  design_experiment:'负责人正在设计实验并确定事前预期', dispatch_plan:'负责人正在向实验和资源主管派单',
  confirm_plan:'正在办理已确认的实验方案', revise_metric_direction:'正在修订方案中的指标方向',
  resolve_handoff:'负责人正在提交办理依据，交原岗位复核', consult_handoff:'正在将待补的材料交给相应岗位', inspect_project_records:'项目维护主管正在核查登记与工单',
  inspect_experiment_attempt:'正在查找已有观测和尚待验收的工单', read_archived_experiment:'正在回查实验库的归档结果',
  list_widgets:'正在查看课题里的会话挂件', put_widget:'正在更新研究记录挂件', remove_widget:'正在撤下会话挂件',
  experiment:'实验主管正在处理本轮工单', resources:'资源主管正在核对本轮执行条件',
  read_job_material:'正在查看实验素材',submit_preflight:'正在登记可由两岗共用的准备检查',review_direction_requirement:'负责人正在对照当前方向的验收依据',
  maintenance:'项目维护主管正在核查项目记录', verify_citations:'正在复核回答中引用的证据',
  plan_review:'科研负责人正在对照事前预期核查实验结果', next_direction:'科研负责人正在结合本轮观测讨论下一步方向',
  experiment_report:'实验主管正在按工单核对观测并整理回执', experiment_prepare:'实验主管正在细化实验实现和验收条件',
  knowledge_maintain:'知识主管正在维护论文证据与实验记录的关联', retry_paper_source:'论文来源暂时不可用，正在等待重试'
};
const taskStages = new Map([
  [roles.director.read, 'reader'], [roles.director.closeRead, 'close_read'],
  [roles.director.propose, 'design_experiment'], [roles.director.review, 'plan_review'], [roles.director.continue, 'next_direction'],
  [roles.experiment.prepare, 'experiment_prepare'], [roles.experiment.report, 'experiment_report'],
  [roles.knowledge.maintain, 'knowledge_maintain'], [roles.knowledge.extract, 'extract'], [roles.knowledge.fillArticle, 'write_note'],
  [roles.knowledge.fillUnits, 'knowledge_units'], [roles.knowledge.catalogHandoff, 'knowledge'], [roles.knowledge.index, 'knowledge']
]);

export function roleActivity({role, task, input}) {
  if(input?.goal&&input.orderId&&['experiment','resources'].includes(role))return ['delegated_goal',{query:input.goal,role}];
  const rows = input?.materials || input?.notes;
  const title = input?.title || (rows?.length === 1 ? rows[0]?.title : undefined);
  return [taskStages.get(task) || role, {title, order:input?.order?.id}];
}

export function createRunActivity({question, token, signal}) {
  const events = [];
  const history = [];
  const readingDisconnects = new Map();
  const topic = activityExcerpt(question, token, 46);
  let nextId = 1;
  function record(stage, info = {}) {
    if (signal.aborted) return;
    const title = activityExcerpt(info.title, token, 92);
    const paper = title ? '《' + title + '》' : '论文材料';
    const term = activityExcerpt(info.query, token, 76);
    const query = term ? '「' + term + '」' : '';
    const subject = topic ? '「' + topic + '」' : '本轮研究问题';
    const worker = {experiment:'实验主管',resources:'资源主管'}[info.role];
    let text;
    switch (stage) {
      case 'environment_progress': text = activityExcerpt(info.message, token, 160) || '资源主管正在配置项目环境'; break;
      case 'delegated_goal': text='正在处理'+(query||'科研委托');break;
      case 'director': text = '科研负责人正在分析' + subject; break;
      case 'synthesize': text = '科研负责人正在结合刚返回的信息，梳理' + subject; break;
      case 'tool_failed': text = '这次工具调用未能完成，'+(worker||'负责人')+'正在根据返回情况继续处理'; break;
      case 'tool_invalid_arguments': text='工具参数需要修正，本次尚未执行'; break;
      case 'tool_call_withdrawn': text='请求在排队时断开，本次尚未执行'; break;
      case 'tool_receipt_disconnected': text='工具已开始办理，回执连接中断，可从项目记录核对结果'; break;
      case 'tool_receipt_unconfirmed': text='工具已开始办理，连接未返回完整结果，须核对已经保存的进度'; break;
      case 'lookup': text = query ? '正在共享知识库中查找' + query : '正在查看共享知识库的论文与实验目录'; break;
      case 'lookup_result': text = '本次查库返回 ' + info.papers + ' 篇论文、' + info.units + ' 个问题单元和 ' + info.experiments + ' 项实验'; break;
      case 'search_papers':
        text = '正在' + (info.source ? '通过 ' + info.source + ' ' : '') + '检索' + (query ? '与' + query + '相关的论文' : '公开论文');
        break;
      case 'search_result': text = '本次检索返回 ' + info.count + ' 篇候选论文'; break;
      case 'open_paper': text = '正在从公开来源获取' + paper + '的可读材料'; break;
      case 'read_paper':
        text = title ? '正在读取' + paper : '正在定位选定的论文版本';
        if (info.pages?.length) text += ' · 第 ' + info.pages.join('、') + ' 页';
        else if (info.abstractOnly) text += ' · 当前可读范围为摘要';
        break;
      case 'reader': text = '正在解读' + paper + '中可用的研究证据'; break;
      case 'close_read': text = '正在精读' + paper + '已取得的原段并整理依据'; break;
      case 'import_paper': text = '正在核对' + paper + '的版本和入库材料'; break;
      case 'knowledge': text = '知识主管正在整理' + paper + '的归档记录'; break;
      case 'extract': text = '正在提取' + paper + '所读分段的证据'; break;
      case 'write_note': text = '正在编写' + paper + '的读者笔记'; break;
      case 'knowledge_units': text = '正在将' + paper + '的阅读成果整理成可检索的问题单元'; break;
      case 'paper_result': text = '已取回' + paper + '的阅读材料'; break;
      case 'registered': text = '已登记' + paper + '的阅读成果'; break;
      case 'read_job_artifact': text = '正在核对实验产物中的原始记录'; break;
      case 'read_evidence': text = '正在回读 ' + info.count + ' 处指定证据'; break;
      case 'search_discussion': text = '正在从课题历史讨论中查找' + (query || '之前的判断'); break;
      case 'list_saved_evidence': text = '正在从本课题已保存的证据中查找' + (query || '可用引用'); break;
      case 'queue_papers': text = info.count ? '正在登记 ' + info.count + ' 篇论文的后台阅读清单' : '正在接续已有论文清单'; break;
      case 'queue_check': text = '正在核对' + paper + '的现有登记'; break;
      case 'summarize_papers': text = '正在汇总这批论文的阅读结果'; break;
      default: text = labels[stage] || '正在处理课题工具请求';
    }
    const diagnostic=toolDiagnostic(stage,info);
    if(diagnostic){
      const d=describeDiagnostic({diagnostic});
      text=d.role+' · '+d.tool+' · '+d.reason+(d.fields.length?' · '+d.fields.join('、'):'');
    }else if (worker && !text.includes(worker)) text = worker + ' · ' + text;
    if (typeof info.order === 'string' && /^[A-Z]{1,5}\d+(?:-\d+)?$/.test(info.order)) text += ' · ' + info.order;
    // Update the original disconnect once its reading settles, so the UI counts one incident.
    const trackedRead = stage === 'tool_receipt_disconnected' && info.tool === 'read_paper' && info.receiptId;
    const earlier = trackedRead && readingDisconnects.get(info.receiptId);
    if (earlier && diagnostic) {
      Object.assign(earlier,{diagnostic,text});
      return earlier;
    }
    const last = events.at(-1);
    if (last?.stage === stage && last.text === text && !hasToolDiagnostic({stage})) return last;
    const event = {id:nextId++, stage, text, at:new Date().toISOString(),...(diagnostic?{diagnostic}:{})};
    if (trackedRead) readingDisconnects.set(info.receiptId,event);
    history.push(event);
    events.push(event);
    if (events.length > 32) events.shift();
    return event;
  }
  return {events, history, record};
}
