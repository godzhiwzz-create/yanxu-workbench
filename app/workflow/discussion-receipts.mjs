// A discussion happens after its preceding commit. At an exact commit boundary,
// later questions must stay out of the response, even if they cite already known papers.
export function discussionReceipts(input,context,{at}={}) {
  const saved=input?.format==='research-flow/1' ? input :
    input?.format==='yanxu-research/2' ? input.actions.findLast(a=>a?.type==='run')?.checkpoint : null;
  const visible = new Set(context.history.cursors.map(item=>item.id));
  const currentOnly = at == null || at === 'latest';
  let commit = null, legacy = 0, index = 0;
  const safeRef=ref=>typeof ref==='string' && ref.length<=512 && !/[\r\n]/.test(ref);
  const rows = (saved?.discussionLog || []).filter(t=>visible.has(t.afterCursor) && (currentOnly || t.afterCursor!==context.cursor))
    .map(t=>({id:t.id,...(t.handoff?{handoff:t.handoff}:{}),actor:t.actor||'researcher',afterCursor:t.afterCursor,hasEvidenceReceipt:true,supplied:(t.supplied || []).filter(safeRef),
      cited:(t.cited || []).filter(safeRef),calls:(t.calls || []).map(c=>({role:c.role||'director',task:c.task,at:c.at,
        usage:Object.fromEntries(['prompt_tokens','completion_tokens','total_tokens'].filter(k=>Number.isSafeInteger(c.usage?.[k])).map(k=>[k,c.usage[k]]))}))}));
  if (input?.format !== 'yanxu-research/2') return rows;
  for (const action of input.actions) {
    if (action?.type === 'run') {
      commit = action.checkpoint.commits?.at(-1)?.id || 'S'+(++legacy);
      continue;
    }
    if (!commit || action?.type !== 'ask' || action.via !== 'model') continue;
    index++;
    if (!visible.has(commit) || (!currentOnly && context.cursor===commit)) continue;
    const receipt=action.evidenceReceipt;
    function rangeRefs(values) {
      if (!Array.isArray(values)) return [];
      return values.filter(v=>typeof v?.id==='string' && v.id.trim().length>0 && v.id.length<=128 && !/[/\\#?@[\]\u0000-\u001f]/u.test(v.id) &&
        Number.isInteger(v.revision) && v.revision>0 && /^[a-z][a-z0-9_]*$/.test(v.scope))
        .map(v=>v.id+'@'+v.revision+'/'+v.scope);
    }
    const projectRefs = Array.isArray(action.projectSources) ? action.projectSources.filter(id=>
      typeof id==='string' && /^(W[1-9]\d*\/(?:objects|protocol)|E[1-9]\d*@\d+|OBS-E[1-9]\d*@\d+)$/.test(id)) : [];
    const projectEvidence=projectRefs.map(selected=>{
      if(selected.endsWith('/objects')){
        const work=selected.split('/')[0], resource=context.snapshot.database.orders.find(o=>o.parentId===work && o.to==='resources');
        return {selected,ref:resource?.report?.observation?resource.id+'/observation':null};
      }
      return {selected,ref:/^E[1-9]\d*@1$/.test(selected)?selected.split('@')[0]:selected};
    });
    const paperOrigins=(Array.isArray(receipt?.supplied)?receipt.supplied:[]).flatMap(item=>{
      const source=item.sourceRun || action.paperSource;
      if(typeof source!=='string' || !/^(?:[0-9a-f-]{36}|\d{4}-\d\d-\d\dT[0-9:.]+Z)$/.test(source))return [];
      return rangeRefs([item]).map(ref=>({ref,run:source}));
    });
    rows.push({id:'D'+index,afterCursor:commit,hasEvidenceReceipt:receipt?.mode==='model',
      supplied:rangeRefs(receipt?.supplied),cited:rangeRefs(receipt?.cited),paperOrigins,projectRefs,projectEvidence});
  }
  return rows;
}
