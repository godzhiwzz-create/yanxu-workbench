// Only the scheduler is bundled. Domain tools and role credentials are scoped to one invocation.
import {Annotation,StateGraph,START,END} from '@langchain/langgraph/web';

const Turn=Annotation.Root(Object.fromEntries(['choice','query','hits','ids','round','papers','trace','result'].map(k=>[k,Annotation()])));
export function researchGraph({question,known,recent,researchDirection,recordDirection,experimentDecision,handoff,resolveHandoff,dispatch,designExperiment,reviseDirection,ask,search,read,register,answer,note}){
 const event=(s,message)=>{note(message);return [...(s.trace||[]),message];};
 // Preserve verbatim publication titles when a question also mentions metrics or a table.
 const quoted=question.match(/[《“"]([^》”"]{8,220})[》”"]/u)?.[1];
 const english=question.match(/([A-Z][a-zA-Z0-9-]*(?:[ :,–—-]+[a-zA-Z0-9-]+){5,})\s*(?:这篇|一文|这项研究)/u)?.[1]?.trim();
 const namedTitle=quoted||english;
 const normalize=t=>t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 const dispatchOptions='按当前对话和已定研究方向自主分配工作。已有研究方向内的实现、环境核对和验收由负责人安排。只讨论、暂停或改换目标尚未商定时保持讨论。派单返回 {"action":"dispatch","planRef":"当前版本","scope":"prepare 或 execute","reason":"安排依据"}。prepare 并行准备代码与设备，execute 包括准备、执行和归档，也可接续已发的执行单。';
 const dispatchChoice=async(choice)=>{
  note(choice.scope==='execute'?'负责人正在安排本版实验与资源工单':'负责人正在安排代码准备与资源核对');
  await dispatch(choice);
  return '科研负责人已安排'+(choice.scope==='execute'?'实验执行':'实验准备')+'，岗位回执已登记';
 };
 const plan=async()=>{
  note('负责人正在查共享目录');
  const options=['先看共享目录和本次研究问题。需要文献时优先复用已有材料；缺少证据或要求搜索时生成公开的学术英文检索词，仅包含主题词。普通交谈选 discuss。返回 {"action":"reuse","ids":["目录ID"]} 或 {"action":"search","query":"检索词"} 或 {"action":"discuss"}。'];
  if(recordDirection)options.push('研究者确定或调整研究目标、范围、暂停或恢复时，附上 researchDirection:{direction,mode:"proceed 或 prepare 或 discuss 或 paused",limits:"当前限制"}，保留仍适用的约束。普通问题无需更新研究方向记录。');
  if(designExperiment)options.push('需要形成可执行的实验方案与事前预期时选 {"action":"design_experiment"}。');
  if(experimentDecision)options.push(dispatchOptions);
  if(handoff&&resolveHandoff)options.push('当前有待接续的交接。能够用项目证据或已定方向作决定时选 {"action":"resolve_handoff","handoffRef":"当前交接 ref","kind":"operational 或 direction","resolution":"办理意见","refs":["可核对的证据 ref"]}。由负责人判断是否真的涉及研究方向；原岗位负责复核。');
  if(experimentDecision?.better&&experimentDecision.phase==='awaiting_approval')options.push('需要修订配对指标的改善方向时选 {"action":"revise_direction","planRef":"当前版本","better":"higher 或 lower"}。');
  let direction=researchDirection;
  const choice=await ask(options.join(' '),{question,known,recent,...(direction?{researchDirection:direction}:{}),...(handoff?{handoff}:{}),...(experimentDecision?{experimentDecision}:{})});
  if(choice.researchDirection&&recordDirection)direction=await recordDirection(choice.researchDirection);
  if(choice.action==='resolve_handoff'&&handoff&&resolveHandoff){
   note('科研负责人正在沿原工单提交办理意见');
   await resolveHandoff(choice);
   return {choice:'discuss',trace:['负责人已提交办理意见，原岗位已复核，进展见当前回执']};
  }
  if(choice.action==='dispatch'&&experimentDecision&&dispatch)return {choice:'discuss',trace:[await dispatchChoice(choice)]};
  const revise=choice.action==='revise_direction'&&reviseDirection&&experimentDecision?.phase==='awaiting_approval'&&experimentDecision.better;
  if(revise||choice.action==='design_experiment'&&designExperiment){
   note(revise?'科研负责人正在修订指标方向':'科研负责人正在拟定实验方案与事前预期');
   const updated=revise?await reviseDirection(choice):await designExperiment();
   if(!updated?.ref)return {choice:'discuss',trace:['已保存本轮研究进展，尚无可派单的版本']};
   const trace=['已形成 '+updated.ref+' '+updated.proposal];
   if(dispatch){
    const next=await ask(dispatchOptions+' 已读新版方案，现选择 dispatch 或 discuss。',{question,recent,...(direction?{researchDirection:direction}:{}),experimentDecision:updated});
    if(next.action==='dispatch')trace.push(await dispatchChoice(next));
    else if(next.action!=='discuss')throw Error('负责人未返回有效的后续行动。');
   }
   return {choice:'discuss',trace};
  }
  if(!['search','reuse','discuss'].includes(choice.action))throw Error('负责人未返回有效工具选择，请重试。');
  if(choice.action==='reuse')validateIds(choice.ids,known);
  return {choice:choice.action,ids:choice.ids||[],query:(choice.action==='search'&&namedTitle)||choice.query||'',round:0,trace:['查询共享目录']};
 };
 function validateIds(ids,rows){
  if(!Array.isArray(ids)||!ids.length||ids.length>10||new Set(ids).size!==ids.length||ids.some(id=>!rows.some(r=>r.id===id)))throw Error('选择的论文不在本次目录内。');
 }
 const graph=new StateGraph(Turn)
 .addNode('plan',plan)
 .addNode('search',async s=>{
  const query=s.query.trim();if(!query||query.length>250)throw Error('检索词无效，请重新搜索。');
  const trace=event(s,'检索论文 · '+query);
  return {hits:await search(query),round:s.round+1,trace};
 })
 .addNode('choose',async s=>{
  const exact=namedTitle && s.hits.find(p=>normalize(p.title)===normalize(namedTitle));
  if(exact)return {choice:'read',ids:[exact.id]};
  const result=await ask('根据真实返回的题名和摘要选取与问题相关的论文。返回 {"ids":["候选ID"]}，最多十篇。无合适结果时返回 {"query":"更具体的英文检索词"} 重新搜索。',{question,query:s.query,results:s.hits.map(p=>({id:p.id,title:p.title,year:p.year,pdf:!!p.pdf,abstract:p.abstract.slice(0,240)}))});
  if(result.query && !result.ids?.length){
   if(s.round>=2)throw Error('两次检索仍未找到合适的论文，请缩小研究范围。');
   return {choice:'search',query:result.query};
  }
  validateIds(result.ids,s.hits);return {choice:'read',ids:result.ids};
 })
 .addNode('read',async s=>{
  const trace=event(s,'取回选定的论文 · '+s.ids.length+' 篇'),papers=[],gaps=[];
  for(const id of s.ids){
   try{papers.push(await read(id,s.hits));}catch(e){gaps.push(e.message);}
  }
  if(!papers.length)throw Error('所选论文均未能取得。'+gaps.join('；'));
  return {papers,trace:[...trace,...gaps]};
 })
 .addNode('register',async s=>{
  const trace=event(s,'交知识主管登记并回读');
  await register(s.papers);
  return {trace};
 })
 .addNode('respond',async s=>{note('科研负责人正在梳理「'+question+'」');return {result:await answer(s)};})
 .addEdge(START,'plan')
 .addConditionalEdges('plan',s=>({search:'search',reuse:'read',discuss:'respond'})[s.choice],['search','read','respond'])
 .addEdge('search','choose')
 .addConditionalEdges('choose',s=>s.choice,['search','read'])
 .addEdge('read','register').addEdge('register','respond').addEdge('respond',END);
 return graph.compile();
}
