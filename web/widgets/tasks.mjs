// Workflow state owns the work. Display preferences belong to this browser and project.
function pendingTasks({project,hosted,openSection,resolveHold,panelReview}){
 if(!project)return [];
 const cp=project.cp,items=[],queue=cp.paperQueue||[];
 const remaining=queue.filter(row=>row.status!=='full').length;
 if(hosted&&project.paperBatch?.state==='running')items.push({id:'papers-'+queue.length,title:'后台入库 · '+(queue.length-remaining)+' / '+queue.length+' 篇已有全文',section:'library'});
 else if(hosted&&remaining)items.push({id:'papers-'+queue.length,title:'论文待补齐 · '+remaining+' 篇',section:'library'});
 if(panelReview&&queue.length&&!remaining&&project.paperBatch?.state!=='running')items.push({id:'papers-'+queue.length,title:'论文已登记 · '+queue.length+' 篇',section:'library'});
 if(!cp.outputs?.plan&&['role_hold','resource_hold','science_hold'].includes(cp.phase))items.push({id:'hold-'+cp.phase,title:'工单待补件',open:resolveHold});
 return items.map(({section,...item})=>({...item,panel:section==='library'?{id:'papers',stage:'explore',kind:'papers',state:remaining||project.paperBatch?.state==='running'?'active':'done',label:'知识主管'}:{stage:'experiment',kind:'work',label:'待接续'},open:item.open||((trigger)=>openSection(section,trigger))}));
}

export const taskWidgets={
 id:'tasks',
 select:pendingTasks,
 closeLabel:'关闭提醒',
 legacyPlacementKey:(projectId,id)=>'yanxu-task-view:'+projectId+':'+id
};
