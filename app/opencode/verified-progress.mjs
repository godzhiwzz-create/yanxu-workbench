import {readResearchDetail} from '../workflow/discuss.mjs';
import {matchesIndexAbstract} from './evidence-cache.mjs';
import {hostJobEvidence} from './workbench-jobs.mjs';
import {activeTaskOrigin,executionTask} from './execution-task.mjs';
import {registeredInProject} from './paper-queue.mjs';

const stateNames={awaiting_approval:'等待安排',waiting_dependency:'等待前置作业',queued:'已排队',running:'执行中',
 stopping:'正在停止',stopped:'已停止',interrupted:'已中断',failed:'未完成',succeeded:'已完成'};
const envNames={planning:'已受理，资源主管正在拟案',awaiting_approval:'规格已登记，等待安排',running:'正在准备',ready:'自检通过',blocked:'办理受阻',interrupted:'已中断'};

export function environmentBaseline(project) {
  return new Map((project.environmentOrders||[]).map(o=>[o.id,JSON.stringify([o.status,o.hostJobId,o.attempt,o.fingerprint])]));
}

export function verifiedPaperProgress(project,rows){
  const registered=[];
  for(const row of rows){
    const paper=project.papers.find(p=>p.id===row.key);
    if(registeredInProject(project,paper,row.draftRunId))registered.push(paper);
  }
  const full=registered.filter(p=>p.original).length;
  return ['本批论文的答复引用待核。','按知识库登记回执，'+full+' 篇已有原件，'+(registered.length-full)+' 篇已有摘要。尚待登记 '+(rows.length-registered.length)+' 篇。',
    registered.length?'已登记题名包括'+registered.slice(0,4).map(p=>'《'+p.title+'》').join('、')+'。':''].filter(Boolean).join('\n\n');
}

// The rejected prose is deliberately not an input. Only persisted facts from this operation enter the answer.
export function verifiedProgress({project,op,hostJobs,supplied,before,paperCount=0}) {
  const lines=[],refs=new Set(),archived={};
  const decisions=hostJobs?.decisionsForOperation(project.id,op)||[];
  const attempts=new Map();
  for(const d of decisions)attempts.set(d.id+'/'+d.attempt,d);
  const coveredEnvironments=new Set(),coveredJobs=new Set();
  for(const {id,attempt} of [...attempts.values()].slice(-8)){
    const job=hostJobs.get(project.id,id);
    const env=project.environmentOrders?.find(order=>order.hostJobId===id);
    const name=env?'环境单 '+env.id:(job.title||'作业')+'（'+id+'）';
    let saved;
    try{saved=hostJobs.readReceipt(project.id,id,attempt);}catch(e){if(e.code!=='not_found' && !(attempt===0&&e.code==='invalid_request'))throw e;}
    if(saved){
      const fact=hostJobEvidence(project.id,{...saved,title:job.title},env);
      refs.add(fact.ref);archived[fact.ref]=fact;
      lines.push(name+' · 第 '+saved.attempt+' 次'+(stateNames[saved.status]||saved.status)+'。['+fact.ref+']');
    }else if(job.attempt===attempt || job.attempt===0){
      lines.push(name+' · '+(stateNames[job.status]||job.status)+'。');
    }
    if(env)coveredEnvironments.add(env.id);
    coveredJobs.add(id);
  }
  if(activeTaskOrigin(project)?.operation===op){
    const task=executionTask(project,hostJobs,'current');
    for(const job of task.jobs.filter(j=>j.requestedHere&&!coveredJobs.has(j.id)).slice(-5)){
      lines.push('已登记'+job.title+'（'+job.id+'）。这张单的当前状态为'+(stateNames[job.current.status]||job.current.status)+'。');
    }
    for(const item of task.delegations.slice(-4)){
      const role=item.to==='experiment'?'实验主管':'资源主管';
      const status=item.stageLabel||{returned:'已交回岗位意见',unconfirmed:'岗位回执未确认',issued:'已派单',queued:'已排队',running:'正在调查',stopping:'正在停止',stopped:'已停止',failed:'未交付',interrupted:'办理中断'}[item.status]||item.status;
      lines.push(role+' · '+status+'（'+item.goal+'）。');
    }
  }
  for(const o of project.environmentOrders||[]){
    if(coveredEnvironments.has(o.id)||before.get(o.id)===JSON.stringify([o.status,o.hostJobId,o.attempt,o.fingerprint]))continue;
    lines.push('环境单 '+o.id+' · '+(envNames[o.status]||o.status)+'。');
  }
  const sources=[];
  for(const ref of supplied){
    if(refs.size>=12)break;
    if(refs.has(ref)||ref.startsWith('X:delegation/'))continue;
    try{
      const detail=readResearchDetail(project.cp,ref);
      if(ref.startsWith('X:read/index-')&&!matchesIndexAbstract(ref,detail))continue;
    }catch{continue;}
    refs.add(ref);
    sources.push('['+ref+']');
  }
  return {answer:[
    paperCount?'已把 '+paperCount+' 篇论文列入精读清单。':'',
    '这次回答的引用还没核实，暂时无法给出可靠结论。',
    lines.length?lines.map(s=>'- '+s).join('\n'):'',
    sources.length?'已核对的材料 '+sources.join(' '):''
  ].filter(Boolean).join('\n\n'),cited:[...refs],archived};
}
