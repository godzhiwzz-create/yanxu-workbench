import {z} from 'zod';
import {applyWidgetChange,readWidget,widgetDirectory,widgetIdPattern,widgetLimits as max,widgetSections,widgetStages,widgetStates} from '../workflow/widgets.mjs';

export function registerWidgetTools(tool,{project,save,supplied}){
 const id=z.string().regex(widgetIdPattern);
 const text=n=>z.string().trim().min(1).max(n);
 function commit(change){
  const previous=project.cp.agentWidgets;
  const cards=previous||[],next=applyWidgetChange(cards,change,[...supplied],project.cp);
  if(next!==cards){
   project.cp.agentWidgets=next;
   try{save();}catch(error){
    if(previous)project.cp.agentWidgets=previous;else delete project.cp.agentWidgets;
    throw error;
   }
  }
  return {id:change.id,status:change.op==='remove'?'removed':'saved'};
 }
 tool('list_widgets','查看本会话负责人维护的挂件。省略 id 返回简短目录，指定 id 读取完整内容。',{id:id.optional()},async({id})=>{
  const cards=project.cp.agentWidgets||[];
  if(!id)return widgetDirectory(cards);
  const card=cards.find(card=>card.id===id);
  return card?readWidget(card,project.cp):null;
 });
 tool('put_widget',`新建或完整更新一个可复用的会话挂件。同一主题沿用 id。笔记保留写入时的判断；工单进度从工作台读取。body 为简注，fields 最多 ${max.fields} 行，用于具名比较项，可用 stage 指明探索、实验、写作或项目通用；state:done 将已结束但值得回查的条目移入记录。个人可固定或隐藏。placement 指定默认位置。section 可打开研究手记，ref 可打开已回读证据。`,{
  id,title:text(max.title),body:text(max.body).optional(),fields:z.array(z.object({label:text(max.label),value:text(max.value)})).max(max.fields).optional(),
  stage:z.enum(widgetStages).optional(),state:z.enum(widgetStates).optional(),placement:z.enum(['chat','side']).optional(),section:z.enum(widgetSections).optional(),ref:text(512).optional()
 },async args=>commit({...args,op:'put'}));
 tool('remove_widget','内容过期或研究者要求撤下时按 id 移除负责人挂件。重复撤下可安全重试。',{id},async args=>commit({...args,op:'remove'}));
}
