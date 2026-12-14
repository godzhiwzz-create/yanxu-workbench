// Discoverability depends on the current workspace. Authority depends only on
// the definitions registered for this connection. Unknown extensions stay discoverable.
const common=[
 'project_state','read_evidence','search_discussion','lookup','search_papers','read_paper',
 'read_paper_figure','queue_papers','record_direction','record_research_note','delegate_research',
 'request_scientific_job','manage_research_goal','update_research_goal'
];
export function directorTools({project,hostJobs,goalCycle}){
 const {cp}=project;
 const active=new Set(common);
 const include=(...tools)=>tools.forEach(tool=>active.add(tool));
 if(cp.handoff)include('resolve_handoff','consult_handoff');
 if(cp.outputs?.plan||cp.experiment)include('dispatch_plan','design_experiment','revise_metric_direction');
 if(cp.researchDirection?.requirements?.length)include('review_direction_requirement');
 if(project.environmentOrders?.length)include('read_environment');
 if(goalCycle||hostJobs?.list(project.id).length)include('run_host_job','read_host_job','read_mandate_report','review_scientific_mandate');
 if(cp.agentWidgets?.length)include('put_widget','remove_widget','list_widgets');
 return active;
}

export function toolCatalog(definitions,active){
 const immediate=[],deferred=[];
 for(const {definition} of definitions.values()){
  if(!active||active.has(definition.name))immediate.push(definition);
  else deferred.push(definition.name);
 }
 if(!deferred.length)return {tools:immediate};
 const name={type:'string',enum:deferred};
 const tools=[...immediate,{
  name:'describe_tool',description:'查询一个扩展工具的完整用途和参数。使用不带前缀的工具名。查询不会执行。',
  inputSchema:{type:'object',properties:{name},required:['name'],additionalProperties:false}
 },{
  name:'use_tool',description:'执行已查明参数的扩展工具。name 使用原名，args 按 describe_tool 返回的 inputSchema 传对象。',
  inputSchema:{type:'object',properties:{name:{type:'string'},args:{type:'object',additionalProperties:true}},required:['name','args'],additionalProperties:false}
 }];
 return {tools,deferred:new Set(deferred)};
}
