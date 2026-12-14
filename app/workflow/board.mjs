import {directionScope} from './research-direction.mjs';
// Read-only views over formal workflow checkpoints. Never sends a model request or writes a store.
import {resourcePreparationSummary} from './preparation-order.mjs';
import {hardwareView,memoryFacts} from './memory-facts.mjs';
import {storedPassages,validPassage} from './text-readings.mjs';
import {boardError,resolveBoardHistory} from './board-history.mjs';
import {numericReview,reviewedHistoricalNote,reviewedReading,scopedComparisons} from './numeric-evidence.mjs';
import {discussionReceipts} from './discussion-receipts.mjs';

const array = x=>Array.isArray(x) ? x : [];
const roles = {director:'科研负责人',knowledge:'知识主管',experiment:'实验主管',resources:'资源主管',maintenance:'项目维护主管'};
const usageFields=['prompt_tokens','completion_tokens','total_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens'];
const count = x=>Number.isSafeInteger(x) && x>=0;
const number = x=>typeof x==='number' && Number.isFinite(x);
const text = value=>typeof value==='string' ? value.replace(/\bBearer\s+[\w.+/=-]+|\bsk-[a-z\d_-]{12,}/gi,'[redacted]') : null;
const strings = values=>array(values).filter(x=>typeof x==='string').map(text);
const source = value=>{
  const s=text(value);
  if (s && /^https?:/i.test(s)) {
    try {const u=new URL(s);return u.origin+u.pathname;} catch {return null;}
  }
  if (s && /^(?:[a-z][a-z0-9+.-]*:|\/|~\/|[A-Z]:\\)/i.test(s)) return null;
  return s;
};
function fields(obj, keys) {
  const result={};
  for (const k of keys) {
    const v=obj?.[k];
    if (typeof v==='string') result[k]=text(v);
    else if (number(v) || typeof v==='boolean') result[k]=v;
  }
  return result;
}
function publicUsage(u) {
  return Object.fromEntries(usageFields.filter(k=>count(u?.[k])).map(k=>[k,u[k]]));
}
function stats(calls) {
  const totals={}, reported={};
  for (const k of usageFields) {
    const covered=calls.filter(c=>count(c.usage[k]));
    reported[k]={calls:covered.length,sum:covered.reduce((acc,c)=>acc+c.usage[k],0)};
    totals[k]=covered.length===calls.length ? reported[k].sum : null;
  }
  return {calls:calls.length,totals,reported};
}
function refs(list) {
  return array(list).flatMap(item=>{
    if (typeof item==='string') return [text(item)];
    if (typeof item?.id!=='string') return [];
    const id=text(item.id)+(Number.isSafeInteger(item.revision)?'@'+item.revision:'');
    return item.scopes?.length ? strings(item.scopes).map(s=>id+'/'+s) : [id];
  });
}
function reqs(list) {
  return array(list).map(row=>typeof row==='string'?{key:null,question:text(row)}:fields(row,['key','question','expect']));
}
function publicPlan(p,round,fallback,evidence) {
  const id=text(p.id) || 'P'+round, revision=p.revision || null;
  const archive=p.prior?.archive?.experimentId, note=p.prior?.observation;
  return {...fields(p,['question','rationale','support','oppose','uncertain']),
    id,round,revision,...(p.protocol?{protocol:protocol(p.protocol)}:{}),...(p.localHardware?{localHardware:hardwareView(p.localHardware)}:{}),ref:id+(revision?'@'+revision:''),requirements:reqs(p.requirements || fallback),
    previousArchive:text(archive), observationRef:note?.id && count(note.revision)?text(note.id)+'@'+note.revision:null,
    expectations:array(p.expectations).map(x=>fields(x,['key','expect'])),evidenceRefs:refs(p.evidenceRefs || p.sourceRefs || p.evidence || evidence)};
}
function roleAssessment(row,role,keys){
  const present=keys.filter(key=>typeof row?.[key]==='string'&&row[key].trim());
  return present.length?{assessmentSource:{label:'岗位解读 · 未核实',role:roles[role],fields:present}}:{};
}
function reportItem(row) {
  return {...fields(row,['key','question','finding','interpretation','reason']),status:text(row.status) || 'unknown',
    ...roleAssessment(row,'experiment',['interpretation']),evidenceRefs:refs(row.evidenceRefs),
    ...(row.artifactRequest?{artifactRequest:structuredClone(row.artifactRequest)}:{}),...(row.artifacts?{artifacts:structuredClone(row.artifacts)}:{}),
    ...(row.measure?{measure:structuredClone(row.measure)}:{}),
    ...(row.expected?{expected:structuredClone(row.expected)}:{}),...(row.attempted?{attempted:{
     measure:structuredClone(row.attempted.measure),finding:text(row.attempted.finding),evidenceRefs:refs(row.attempted.evidenceRefs),
     ...(row.attempted.artifacts?{artifacts:structuredClone(row.attempted.artifacts)}:{})}}:{})};
}
function planList(ctx) {
  const cp=ctx.snapshot, plans=new Map(), orders=cp.database.orders.filter(o=>o.from==='director' && o.to==='experiment');
  // Frozen orders also retain a plan when earlier proposal revisions were never saved in legacy files.
  for (const o of orders) {
    if (!o.plan) continue;
    const p=publicPlan(o.plan,o.round || Number(o.id.slice(1)) || 1,o.requirements,o.evidence);
    plans.set(p.ref,p);
  }
  for (const row of [...ctx.planLog,cp.outputs.plan].filter(Boolean)) {
    const round=row.round || 1, o=orders.find(o=>o.id==='W'+round);
    const p=publicPlan(row,round,o?.requirements,o?.evidence || cp.outputs.paperRefs);
    plans.set(p.ref,p);
  }
  return [...plans.values()].sort((a,b)=>a.round-b.round || (a.revision||0)-(b.revision||0));
}
function nodeInfo(n) {
  const ref=n.id+'@'+n.revision;
  const scopes=Object.keys(n.scopes || {}).map(name=>({name,ref:ref+'/'+name}));
  return {...fields(n,['id','title','revision','kind','coverage']),ref,source:source(n.source),tags:strings(n.tags),scopes,
    reusedFrom:n.reusedFrom?fields(n.reusedFrom,['run','id','revision']):null,
    correction:n.correction ? {...fields(n.correction,['previousRevision','source']),evidenceRefs:refs(n.correction.evidenceRefs),ref} : null};
}
function orderInfo(o) {
  return {...fields(o,['id','from','to','goal','status','planRef']),parentId:text(o.parentId),round:o.round||null,
    executor:text(o.protocol?.executor),
    ...(o.report?.observation?{observationRef:o.id+'/observation'}:{}),
    ...(o.report?.executionReceipt?{deviceRef:o.id+'/executionReceipt'}:{}),
    archiveId:text(o.experimentId),priorRefs:o.priorRefs ? fields(o.priorRefs,['archiveId','observationId','revision']) : null,
    evidenceRefs:refs(o.evidence),requirements:reqs(o.requirements),hasReport:o.report!=null};
}
function archiveInfo(e) {
  const items=array(e.items);
  return {...fields(e,['id','round','orderId','rawRef','planRef','kind','source','summary','interpretation','assessmentLimit','limit','nextQuestion']),
    ...roleAssessment(e,'director',['interpretation','assessmentLimit','nextQuestion']),
    ...(e.rawRef?{measurementRef:text(e.rawRef)+'/observation'}:{}),
    priorRefs:e.priorRefs ? fields(e.priorRefs,['archiveId','observationId','revision']) : null,
    evidenceRefs:refs(e.evidenceRefs || e.evidence),items:items.map(reportItem),...(e.deliverables?{deliverables:e.deliverables.map(reportItem)}:{})};
}
function groups(rows) {
  return {base:strings(rows?.base),box:strings(rows?.box),both:strings(rows?.both)};
}
function publicMetrics(m={}) {
  if (Object.hasOwn(m,'baselineMean')) {
    return fields(m,['n','baselineMean','candidateMean','meanDelta','improved','unchanged','worsened','metric','unit','better']);
  }
  const changes={};
  for (const name of ['boxChange','scoreChange','netChange']) if (m[name]) {
    changes[name]={...fields(m[name],['delta']),gained:strings(m[name].gained),lost:strings(m[name].lost)};
  }
  return {...fields(m,['light','dense','iouMin','falsePositiveBudget']),counts:fields(m.counts,['base','box','both']),
    ...changes,backgroundCandidates:array(m.backgroundCandidates).map(b=>fields(b,['id','score']))};
}
const rowFields=['id','fog','bBox','eBox','bScore','eScore','base','box','both'];
function observation(o) {
  if (o.type==='paired-values') {
    return {...fields(o,['type','batch','source']),metrics:publicMetrics(o.metrics),
      rows:array(o.rows).map(r=>fields(r,['id','baseline','candidate','delta','outcome']))};
  }
  return {...fields(o,['batch','source']),arms:groups(o.arms),metrics:publicMetrics(o.metrics),rows:array(o.rows).map(r=>fields(r,rowFields))};
}
function receipt(r) {
  return {...fields(r,['executor','batch','startedAt','finishedAt','durationMs','timingScope','deviceScope']),
    ...(r.preflightTarget?{preflightTarget:fields(r.preflightTarget,['backend','target','source'])}:{}),
    device:{...fields(r.device,['backend','source','runtimeVersion','platform','architecture','cpuModel']),...memoryFacts(r.device)}};
}
function protocol(p) {
  return p ? {...fields(p,['executor','batch','batchId','metric','unit','better','rowCount','dataSha256','source','iouMin','falsePositiveBudget','boundary']),comparisons:strings(p.comparisons)} : null;
}
export {protocol as boardProtocol};
function orderDetail(o) {
  const info=orderInfo(o), report=o.report;
  if(o.authorization)info.authorization=fields(o.authorization,['source','actor','scope','planRef','sourceTurn','quote','reason','informedByTurn','reviewSession']);
  if (o.protocol) info.protocol=protocol(o.protocol);
  if (o.plan) info.plan=publicPlan(o.plan,o.round || Number(o.id.slice(1)) || 1,o.requirements,o.evidence);
  info.checks=strings(o.checks);
  info.delegatedRequirements=reqs(o.reportRequirements);
  if (report) {
    info.report={...fields(report,['ref','revision','rawRef','source','limit','assessmentLimit','planRef','summary']),items:array(report.items).map(reportItem),...(report.deliverables?{deliverables:report.deliverables.map(reportItem)}:{}),
      registered:strings(report.indexed), materials:array(report.materials).map(m=>({...fields(m,['id','revision','coverage']),scopes:strings(m.scopes)}))};
    if(o.to==='experiment')Object.assign(info.report,roleAssessment(report,'experiment',['assessmentLimit']),report.rawRef?{measurementRef:text(report.rawRef)+'/observation'}:{});
    if(report.resumedFrom){
      const h=report.resumedFrom,c=h.consultation;
      info.report.resumedFrom={...fields(h,['outcome','role','reason','nextOwner','nextAction']),evidence:refs(h.evidence),
        ...(c?{consultation:{...fields(c,['role','summary','resolved']),cited:refs(c.cited)}}:{})};
    }
    if(o.to==='resources' && o.id.startsWith('RP') && report.device) info.report.summary=resourcePreparationSummary(report.device);
    if(o.to==='maintenance')Object.assign(info.report,fields(report,['checkedAt','sessionID','issueCount','unverifiedCount','openCount','priority']),{...(report.commission?{commission:structuredClone(report.commission)}:{}),totals:fields(report.totals,['originals','orders'])});
    if (report.measurement) info.report.measurement={...(report.measurement.arms?{arms:groups(report.measurement.arms)}:{}),metrics:publicMetrics(report.measurement.metrics)};
    if (report.observation) info.report.observationRef=o.id+'/observation';
    if (report.executionReceipt) info.report.deviceRef=o.id+'/executionReceipt';
  }
  return info;
}
function intakeScopes(order,id){
  const index=order?.sourceRefs?.findIndex(p=>p.id===id)??-1;
  const paper=order?.sourceRefs?.[index];
  if(typeof paper?.abstract!=='string'||!paper.abstract.trim())return;
  const receipt=order.readingCoverage?.find(entry=>entry.id===id);
  return receipt?storedPassages(paper,receipt,index):{abstract_paraphrase:{body:paper.abstract}};
}
function readPaperNode(node,order){
  const entry=order?.report?.materials?.find(e=>e.id===node.id&&e.revision===node.revision);
  const scopes=entry?{...intakeScopes(order,node.id),...node.scopes}:node.scopes;
  return reviewedReading(node,null,[],scopes).node;
}
// Read the inputs recorded on this order, or its explicitly registered edition.
function orderReading(order,note,knowledge){
  const scopes=intakeScopes(order,note.id)||knowledge.find(n=>n.id===note.id&&
    order.report?.materials?.some(e=>e.id===n.id&&e.revision===n.revision))?.scopes;
  const draft=fields(note,['id','claim','limit']);
  if(note.numericReview&&Object.entries(scopes||{}).some(([key,s])=>key!=='reading_note'&&typeof s?.body==='string'&&s.body.trim()))draft.numericReview=note.numericReview;
  return reviewedHistoricalNote(draft,scopedComparisons(scopes));
}
function nodeDetail(n,order) {
  if(n.scopes?.reading_note||order?.report?.materials?.some(e=>e.id===n.id&&e.revision===n.revision))n=readPaperNode(n,order);
  const row={...nodeInfo(n),...fields(n,['claim','limit','interpretation','assessmentLimit']),...(n.numericReview?{numericReview:n.numericReview}:{})};
  if(n.kind==='项目观测'){
    Object.assign(row,roleAssessment(n,'knowledge',['interpretation','assessmentLimit']));
    if(typeof n.source==='string')row.measurementRef=text(n.source);
  }
  if (row.correction) Object.assign(row.correction,fields(n.correction,['text']));
  if (Array.isArray(n.items)) row.items=n.items.map(reportItem);
  if (Array.isArray(n.deliverables)) row.deliverables=n.deliverables.map(reportItem);
  return row;
}
function scopeDetail(n,name,order) {
  if(name==='reading_note')n=readPaperNode(n,order);
  const s=n.scopes[name],fieldsOut=fields(s,['sourceKind','anchor','coverage','limit','gap','versionLabel']);
  return {...fieldsOut,sourceRef:source(s.sourceRef),body:typeof s.body==='string'?text(s.body):{...fields(s.body,['claim','limit']),...(name==='reading_note'?{numericReview:s.body?.numericReview||numericReview()}:{})}};
}
function experimentDetail(e) {
  return {...archiveInfo(e),metrics:publicMetrics(e.metrics)};
}
function directorView(cp) {
  const {read,review}=cp.outputs;
  return {
    goal:text(cp.goal),
    reading:read ? {synthesis:text(read.synthesis),noteCount:array(read.notes).length,select:strings(read.select),
      scopeRequests:array(read.scopeRequests).map(r=>({id:text(r.id),scopes:strings(r.scopes)}))} : null,
    review:review ? {...fields(review,['accept','conclusion','interpretation','assessmentLimit','limit','nextQuestion','reason']),
      ...roleAssessment(review,'director',['interpretation','assessmentLimit','reason','nextQuestion'])} : null
  };
}
function requirementTrace(plans,cp) {
  const trace=[];
  for (const round of new Set(plans.map(p=>p.round))) {
    const current=plans.filter(p=>p.round===round), last=current.at(-1);
    const work=cp.database.orders.find(o=>o.id==='W'+round);
    const resource=work && cp.database.orders.find(o=>o.parentId===work.id);
    const exp=cp.database.experiments.find(e=>e.orderId===work?.id);
    for (const req of last.requirements) {
      const result=work?.report?.items?.find(i=>i.key===req.key);
      const archived=exp?.items?.find(i=>i.key===req.key);
      const versions=current.flatMap(p=>{
        const item=p.requirements.find(r=>r.key===req.key);
        return item ? [{planRef:p.ref,question:item.question,expectation:p.expectations.find(e=>e.key===req.key)?.expect || null}] : [];
      });
      trace.push({round,...req,versions,proposals:versions.map(v=>v.planRef),
        workOrder:work?.requirements?.some(r=>r.key===req.key)?work.id:null,
        resourceOrder:resource?.reportRequirements?.some(r=>r.key===req.key)?resource.id:null,
        report:result ? reportItem(result) : null,archive:exp?.id || null,archivedResult:archived ? reportItem(archived) : null,
        nextPlan:plans.find(p=>p.round===round+1 && p.requirements.some(r=>r.key===req.key))?.ref || null});
    }
  }
  return trace;
}
function mainBoard(ctx) {
  const cp=ctx.snapshot, db=cp.database, plans=planList(ctx);
  const cursorFor=(i,key)=>{
    const owner=ctx.commits.find(c=>c[key]>i);
    return owner && owner.action!=='baseline' ? owner.id : null;
  };
  const calls=cp.audit.map((c,i)=>({
    ...fields(c,['role','round','model','task','at']),id:'call-'+(i+1),usage:publicUsage(c.usage),contextFields:strings(c.contextFields),inputRefs:refs(c.inputRefs),
    evidenceRead:c.evidenceRead ? {...fields(c.evidenceRead,['ref','batch']),ids:strings(c.evidenceRead.ids),missing:strings(c.evidenceRead.missing)}:null,
    cursor:cursorFor(i,'auditCount')}));
  const orderRows=db.orders.map(orderInfo), knowledge=db.knowledge.map(nodeInfo), experiments=db.experiments.map(archiveInfo);
  const events=db.events.map((e,i)=>({...fields(e,['eventId','type','entityRef','actor','recipient','time','round','revision','orderId']),
    cursor:cursorFor(i,'eventCount')}));
  const summary={paperCount:new Set(knowledge.filter(n=>n.kind!=='项目观测').map(n=>n.id)).size,
    orderCount:orderRows.length,experimentCount:experiments.length,roleCalls:calls.length};
  return {format:'research-board/1',runId:text(cp.runId || cp.audit?.[0]?.at),cursor:ctx.cursor,phase:cp.phase,round:cp.round||1,history:ctx.history,summary,
    project:{goal:text(cp.goal),...(cp.researchDirection?{researchDirection:directionScope(cp)}:{}),experiment:cp.experiment ? {...fields(cp.experiment,['type','metric','unit','better']),
      batchCount:cp.experiment.batchCount ?? cp.experiment.batches?.length ?? null} : null},
    roles:Object.entries(roles).map(([id,name])=>({id,name,sent:orderRows.filter(o=>o.from===id).map(o=>o.id),received:orderRows.filter(o=>o.to===id).map(o=>o.id),usage:stats(calls.filter(c=>c.role===id))})),
    director:directorView(cp),knowledge,plans,orders:orderRows,experiments,requirements:requirementTrace(plans,cp),events,calls,usage:stats(calls),
    resourceReview:cp.outputs.resourceReview ? {...fields(cp.outputs.resourceReview,['ready','reason']),retain:strings(cp.outputs.resourceReview.retain)} : null,
    hold:cp.handoff ? {...fields(cp.handoff,['outcome','reason','nextOwner','nextAction','role','task','resumePhase']),evidenceRefs:refs(cp.handoff.evidence),...(cp.handoff.consultation?{consultation:cp.handoff.consultation}:{})}:null,
    next:cp.outputs.next ? fields(cp.outputs.next,['question','priorEvidence','prediction','stop','experimentId','observationRef']):null};
}

export function projectBoard(input,{at}={}) {
  const ctx=resolveBoardHistory(input,at);
  return {...mainBoard(ctx),discussions:discussionReceipts(input,ctx,{at})};
}

export function readBoardDetail(input,ref,{at}={}) {
  if (typeof ref!=='string' || !ref || ref.length>512) throw boardError('INVALID_INPUT','需要有效的证据身份。');
  const ctx=resolveBoardHistory(input,at), db=ctx.snapshot.database;
  const [id,...rest]=ref.split('/'), part=rest.join('/');
  const order=db.orders.find(o=>o.id===id);
  const intake=db.orders.find(o=>o.id==='K1');
  const node=db.knowledge.find(n=>n.id+'@'+n.revision===id);
  const experiment=db.experiments.find(e=>e.id===id);
  const plan=planList(ctx).find(p=>p.ref===id);
  let data,kind;
  if (id==='localFacts' && rest.length===2 && rest[0]==='batch' && /^[1-9]\d*$/.test(rest[1])) {
    const call=ctx.snapshot.audit.findLast(c=>c.task==='preflight' && c.role==='resources' && c.round===Number(rest[1]));
    if(call && !call.localFacts)throw boardError('HISTORY_UNAVAILABLE','旧记录保留了引用，未保存该次核对的输入原值。');
    if(call?.localFacts){
      const f=call.localFacts,v=f.verified;
      kind='preflight_input';
      data={...(f.localHardware?{localHardware:hardwareView(f.localHardware)}:{}),...fields(f,['executor','allowedBatch','backend','saveTarget','networkOrGpuNeeded']),
        verified:{...fields(v,['ready','batch','objectCount','metric','unit','better','dataSha256','backgroundCount','iouMin','falsePositiveBudget']),
          ...(Array.isArray(v?.candidateIds)?{candidateIds:strings(v.candidateIds)}:{}),...(Array.isArray(v?.errors)?{errors:strings(v.errors)}:{})}};
    }
  } else if (id==='intake' && rest.length===2 && intake) {
    const paper=intake.sourceRefs?.find(p=>p.id===rest[0]);
    if (paper && ['abstract','abstract_paraphrase'].includes(rest[1]) && typeof paper.abstract==='string') {
      kind='material';data={...fields(paper,['id','title','coverage']),source:source(paper.url),body:text(paper.abstract)};
    } else if(paper && ['method','evaluation'].includes(rest[1]) && paper.paperReading?.scopes?.[rest[1]]){
      kind='material';data=fields(paper.paperReading.scopes[rest[1]],['body','anchor','limit']);
    } else if(paper && rest[1].startsWith('passage_')){
      const coverage=intake.readingCoverage?.find(c=>c.id===paper.id);
      if(validPassage(rest[1],coverage?.scopeCount)){
        const scope=storedPassages(paper,coverage,intake.sourceRefs.indexOf(paper))[rest[1]];
        kind='material';data=fields(scope,['body','heading','anchor','coverage']);
      }
    } else if (rest[1]==='registeredNote') {
      const reused=intake.reused?.find(p=>p.id===rest[0]);
      if (reused?.note) {kind='reading_note';data=orderReading(intake,reused.note,db.knowledge);}
    }
  } else if (id==='K1#' && intake && /^(0|[1-9]\d*)$/.test(rest[1])) {
    const i=Number(rest[1]);
    if (rest.length===2 && rest[0]==='notes' && intake.notes?.[i]) {kind='reading_note';data=orderReading(intake,intake.notes[i],db.knowledge);}
    if (rest.length===3 && rest[0]==='sourceRefs' && rest[2]==='abstract' && typeof intake.sourceRefs?.[i]?.abstract==='string') {
      kind='material';data=text(intake.sourceRefs[i].abstract);
    }
  } else if (order) {
    const raw=order.report?.observation;
    if (!part) {kind='order';data=orderDetail(order);}
    else if (part==='protocol' && order.protocol) {kind='protocol';data=protocol(order.protocol);}
    else if (part==='plan' && order.plan) {kind='plan';data=orderDetail(order).plan;}
    else if (part==='requirements') {kind='requirements';data=reqs(order.requirements);}
    else if(part==='device'&&order.to==='resources'&&order.report?.device){
      const device=order.report.device;
      kind='resource_facts';data={...fields(device,['capturedAt','target','platform','osRelease','architecture','cpuModel','logicalCpus','parallelism','workspaceDiskFreeBytes','executionBoundary','limit']),...memoryFacts(device)};
      if(device.graphics)data.graphics={source:text(device.graphics.source),
        devices:Array.isArray(device.graphics.devices)?device.graphics.devices.map(gpu=>fields(gpu,['model','cores','memory','memoryType','totalMiB','freeMiB','driverVersion'])):null};
      if(device.implementation)data.implementation=fields(device.implementation,['executor','available','file','sha256']);
    }
    else if (part==='report' && order.report) {kind='report';data=orderDetail(order).report;}
    else if (id==='K1' && rest.length===2 && rest[0]==='notes') {
      const note=order.notes?.find(n=>n.id===rest[1]);
      if (note) {kind='reading_note';data=orderReading(order,note,db.knowledge);}
    }
    else if (part==='executionReceipt' && order.report?.executionReceipt) {kind='receipt';data=receipt(order.report.executionReceipt);}
    else if (raw && rest[0]==='observation') {
      // Only explicitly allowed paths rooted at the public measurement fields.
      const root=observation(raw),path=rest.slice(1);
      if (!path.length) {kind='observation';data=root;}
      else if (path.length===1 && ['type','batch','source'].includes(path[0])) {kind='measurement';data=root[path[0]];}
      else if (path[0]==='rows' && path.length===2) {kind='object';data=root.rows.find(r=>r.id===path[1]);}
      else if (['rows','arms','metrics'].includes(path[0]) && Object.hasOwn(root,path[0]) && path.length<=2 &&
        (path.length===1 || path[0]!=='rows' && Object.hasOwn(root[path[0]],path[1]))) {
        kind='measurement';data=path.length===1 ? root[path[0]] : root[path[0]][path[1]];
      }
    }
  } else if (node) {
    if (!part) {kind='knowledge';data=nodeDetail(node,intake);}
    else if (Object.hasOwn(node.scopes || {},part)) {kind='scope';data=scopeDetail(node,part,intake);}
  } else if (experiment && !part) {kind='experiment';data=experimentDetail(experiment);}
  else if (plan && !part) {kind='plan';data=plan;}
  if (data===undefined) throw boardError('REF_NOT_FOUND','所选时间点没有这份已交付的原件。');
  return {format:'research-board-detail/1',cursor:ctx.cursor,ref,kind,data};
}
