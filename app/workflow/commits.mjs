// Output changes are immutable step-scoped values; order/node history uses the existing event log.
function entry(before, after, action, seq) {
  const outputs = {};
  for (const [key, value] of Object.entries(after.outputs)) {
    if (JSON.stringify(value) !== JSON.stringify(before?.outputs[key])) outputs[key] = structuredClone(value);
  }
  const experimentChanged = before?.experiment === null && after.experiment !== null ||
    before?.experiment?.batches?.length !== after.experiment?.batches?.length;
  return {
    id:'C'+seq, seq, action, round:after.round ?? 1, fromPhase:before?.phase ?? null, phase:after.phase,
    ...(Object.hasOwn(after,'experiment') && (seq===1 || experimentChanged)?
      {experiment:after.experiment===null?null:{type:after.experiment.type,metric:after.experiment.metric,unit:after.experiment.unit,
       better:after.experiment.better,batchCount:after.experiment.batches?.length}}:{}),
    ...(after.goal?{goal:after.goal}:{}), at:new Date().toISOString(),
    auditCount:after.audit.length, eventCount:after.database.events.length,
    outputs, removedOutputs:Object.keys(before?.outputs || {}).filter(key=>!Object.hasOwn(after.outputs,key)),
    handoff:structuredClone(after.handoff ?? null)
  };
}
export function appendCommit(before, after, action) {
  const commits = after.commits ??= [];
  if (!commits.length && (before.phase !== 'intake' || before.audit.length || before.database.events.length)) {
    commits.push(entry(null,before,'baseline',1));
  }
  commits.push(entry(before,after,action,commits.length+1));
}

export function inputReferences(task,input,round) {
  const work='W'+round, resource='R'+round;
  const refs=[];
  for(const source of [...(input.preparationReceipts||[]),...(input.handoffEvidence||[])])refs.push(source.ref);
  for(const paper of input.materials || []) refs.push('intake/'+paper.id+(paper.registeredNote?'/registeredNote':Object.hasOwn(paper,'preview')?'/preview':'/abstract'));
  for(const note of input.notes || []) refs.push('K1/notes/'+note.id);
  if(['extract','closeRead','fillUnits','fillArticle'].includes(task))
    return [...new Set(input.evidence.map(range=>'intake/'+input.id+'/'+range.key))];
  if(task==='index')for(const note of input.notes||[])for(const range of note.evidence||[])refs.push('intake/'+note.id+'/'+range.key);
  for(const node of input.evidence || []) {
    const id=node.id+'@'+node.revision;
    if(node.scopes)refs.push(...Object.keys(node.scopes).map(scope=>id+'/'+scope));
    else refs.push(node.scope ? id+'/'+node.scope : id);
  }
  if(input.previousPlan)refs.push('P'+round+'@'+(input.previousPlan.revision || 1));
  if(input.prior?.experimentId)refs.push(input.prior.experimentId);
  if(input.prior?.archive)refs.push(input.prior.archive.experimentId,input.prior.observation.id+'@'+input.prior.observation.revision);
  if(task==='prepare')refs.push(work+'/requirements',work+'/protocol');
  if(task==='preflight')refs.push(resource+'/protocol',resource+'/requirements','localFacts/batch/'+round);
  if(task==='report')refs.push(work+'/requirements',resource+'/observation');
  if(task==='review')refs.push(work+'/plan',work+'/report');
  if(input.objectEvidence)refs.push(...input.objectEvidence.rows.map(row=>resource+'/observation/rows/'+row.id));
  if(input.experimentId)refs.push(input.experimentId);
  return [...new Set(refs)];
}
