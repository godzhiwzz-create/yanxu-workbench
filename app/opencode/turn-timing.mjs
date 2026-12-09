// Measure occupied wall time at actual invocation boundaries. Nested and parallel calls
// can overlap within or across categories; the total has its own union clock.
const groups=new Map();
for(const [group,names] of Object.entries({
 materials:['lookup','search_papers','read_paper','import_paper','queue_papers','read_evidence','read_job_artifact','read_job_material','measure_artifact_pair','list_saved_evidence','read_archived_experiment','paper_batch'],
 experiment:['request_scientific_job','submit_python_job','design_experiment','inspect_experiment_attempt','dispatch_plan','revise_metric_direction'],
 resources:['request_environment','submit_environment','inspect_local_hardware','inspect_python_host','submit_preflight','submit_python_diagnostic','start_environment','read_environment']
})){
 for(const name of names)groups.set(name,group);
}

export function createTurnTiming(clock=()=>performance.now()){
 const counters=new Map();
 function enter(key,at){
  const row=counters.get(key)||{count:0,elapsed:0,start:at};
  if(!row.count)row.start=at;
  row.count++;counters.set(key,row);
  return row;
 }
 function start(group){
  if(!group)return;
  const at=clock(),rows=[enter(group,at),enter('covered',at)];
  let ended=false;
  return ()=>{
   if(ended)return;
   ended=true;
   const end=clock();
   for(const row of rows)if(!--row.count)row.elapsed+=end-row.start;
  };
 }
 return {
  tool(name){return start(groups.get(name));},
  role(role){return start({reader:'materials',knowledge:'materials',experiment:'experiment',resources:'resources'}[role]);},
  snapshot(){
   const at=clock(),result={};
   for(const [key,row] of counters)result[key+'Ms']=Math.round(row.elapsed+(row.count?at-row.start:0));
   return result;
  }
 };
}
