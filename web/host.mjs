export const hosted=document.documentElement.dataset.host==='opencode';
export async function request(path,body){
 let response;try{response=await fetch('/api/'+path,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}catch(cause){throw new Error('工作台连接暂时中断。重新连接后可从当前会话查看进度。',{cause});}
 const result=await response.json();
 if(!response.ok){
  const error=Error(result.error||'工作台服务未就绪。');error.code=result.code;throw error;
 }
 return result;
}
const labels={record_direction:'记录研究方向与限制',run_host_job:'科研负责人安排作业',stop_host_job:'科研负责人停止作业',delegate_research:'委派科研问题',consult_colleague:'跨岗咨询',delegated_goal:'办理科研委托',submit_environment:'登记环境',submit_python_diagnostic:'提交资源诊断',read_job_artifact:'核对产物原始记录',request_environment:'委派资源主管配置环境',read_environment:'回读环境工单与自检回执',provision_environment:'资源主管配置并核验项目环境',inspect_python_host:'资源主管实查 Python 环境',start_environment:'资源主管接手环境工单',inspect_project_records:'委派项目维护主管核查',search_discussion:'查找项目历史讨论',dispatch_plan:'科研负责人正在派单',confirm_plan:'确认方案并派发工单',inspect_local_hardware:'查询本机计算资源',list_widgets:'查看会话挂件',put_widget:'更新会话挂件',remove_widget:'撤下会话挂件',director:'科研负责人',reader:'负责人阅读工作区',knowledge:'知识主管',experiment:'实验主管',resources:'资源主管',maintenance:'项目维护主管',queue_papers:'登记论文清单',read_paper:'回读论文',read_paper_figure:'核对论文原页图表',lookup:'查共享库',search_papers:'检索论文',import_paper:'读取并登记论文',read_evidence:'回读证据',list_saved_evidence:'查找已保存的引用',read_archived_experiment:'回查已归档实验',inspect_experiment_attempt:'核查待验实验原件',design_experiment:'设计实验',revise_metric_direction:'修订指标方向',project_state:'核对工单'};
labels.record_research_note='保存研究判断与反证';
export function pretty(stage){return labels[stage]||stage;}

export function runFailure(run){
 if(run.message==='fetch failed')return '上次与本机 OpenCode 的连接中断。可以继续当前对话，或在下方方案卡派单。';
 return run.message;
}

// Older projects only have toolLog. Newer runs carry short, user-facing event text.
export function progressEntries(events){
 if(!Array.isArray(events))return [];
 return events.filter(event=>typeof event?.text==='string'&&event.text.trim());
}

export function toolLabel(step){
 const [name,...notes]=String(step).split(' · ');
 return [pretty(name),...notes].join(' · ');
}

export function elapsedLabel(start,end){
 const ms=Date.parse(end)-Date.parse(start);
 if(!Number.isFinite(ms)||ms<0)return '';
 const seconds=Math.floor(ms/1000);
 if(!seconds)return '不到 1 秒';
 if(seconds<60)return seconds+' 秒';
 const minutes=Math.floor(seconds/60),remaining=seconds%60;
 return minutes+' 分钟'+(remaining?' '+remaining+' 秒':'');
}
