import {requirements} from './roles.mjs';

export function planRequirements(plan) {
  return plan?.requirements ?? requirements;
}

function checkedText(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 2000) throw Error('请填写 1 至 2000 字的完整要求或修订。');
  return value.trim();
}

export function checkRevision(request, revision) {
  if (request.expectedRevision !== undefined && request.expectedRevision !== revision) throw Error('版本已变化，请重新核对。');
}

export function amendRequirements(plan, request) {
  const items = planRequirements(plan);
  checkRevision(request, plan.revision ?? 1);
  const question = checkedText(request.text);
  const adding = request.key === undefined;
  if (!adding && !items.some(item=>item.key===request.key)) throw Error('要修改的要求不存在。');
  if (items.some(item=>item.question===question)) throw Error('这项回报要求已存在。');
  let key = request.key;
  if (adding) {
    let serial = 1;
    while (items.some(item=>item.key==='U'+serial)) serial++;
    key = 'U'+serial;
  }
  const revised = {key,question};
  return adding ? [...items,revised] : items.map(item=>item.key===key ? revised : item);
}

export function correctedObservation(previous, request, archive, resource, observation) {
  checkRevision(request,previous.revision);
  const text = checkedText(request.text);
  if (previous.correction?.text === text) throw Error('该修订已经保存。');
  const allowed = new Set([archive.id, archive.orderId, resource, resource+'/observation', archive.orderId+'/report',
    previous.id+'@'+previous.revision, ...Object.keys(observation || {}).map(k=>resource+'/observation/'+k),
    ...['metrics','arms'].flatMap(part=>Object.keys(observation?.[part] || {}).map(k=>resource+'/observation/'+part+'/'+k)),
    ...(observation?.rows || []).map(r=>resource+'/observation/rows/'+r.id)]);
  const refs = request.evidenceRefs ?? [archive.id,resource+'/observation'];
  if (!Array.isArray(refs) || !refs.length || refs.some(ref=>!allowed.has(ref))) throw Error('修订须引用本轮已交付的原件。');
  return {...previous,revision:previous.revision+1,
    correction:{text,source:'researcher',evidenceRefs:[...new Set(refs)],previousRevision:previous.revision}};
}
