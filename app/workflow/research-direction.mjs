// The director interprets real researcher turns. Scientific revisions and permission changes have distinct lifetimes.
export const jobRequirementOwners={experiment:'experiment',resource:'resources'};
const directionRequirementKinds=[...Object.keys(jobRequirementOwners),'literature'];
export const directionModes=['discuss','prepare','proceed','paused'];

// Recovery is returned to the director. Only the stable code belongs in the diagnostic log.
export function reviewError(code,message,next,details={}){
 return Object.assign(new Error(message),{code,recovery:{retry:'after_correction',next,...details}});
}

function sourceOf(cp,{question,operation,sourceTurn}){
 if(typeof question!=='string'||!question.trim())throw Error('记录决定需要当前研究者发言。');
 const turn=sourceTurn||'Q'+((cp.discussionLog||[]).length+1);
 return {sourceTurn:turn,operation:operation||turn};
}

function normalizeRequirements(items){
 if(!Array.isArray(items)||items.length>12)throw Error('一次方向最多记录 12 项验收要求。');
 return items.map((value,index)=>{
  const text=typeof value==='string'?value.trim():value?.text?.trim();
  const kind=typeof value==='string'?'experiment':value?.kind||'experiment';
  if(!text||text.length>320||!directionRequirementKinds.includes(kind))throw Error('每项要求需要具体的交付内容和对应类别。');
  if(kind==='literature'){
   if(value.coverage)throw Error('文献阅读要求按论文计数；实测行覆盖仅用于作业要求。');
   const minimum=value.minimumPapers;
   if(minimum!==undefined&&(!Number.isSafeInteger(minimum)||minimum<1))throw Error('最低论文篇数应为正整数。');
   return {item:index+1,text,kind,...(minimum!==undefined?{minimumPapers:minimum}:{})};
  }
  if(value?.minimumPapers!==undefined)throw Error('按论文计数仅用于文献阅读要求。');
  if(!value?.coverage)return {item:index+1,text,kind};
  const {field,observation,values}=value.coverage;
  const validField=k=>typeof k==='string'&&!!k.trim()&&k.length<=100;
  if(!validField(field)||!validField(observation)||field===observation||!Array.isArray(values)||!values.length||
     values.length>32||new Set(values).size!==values.length||
     values.some(v=>!(Number.isFinite(v)||(typeof v==='string'&&v.trim()&&v.length<=100))))
   throw Error('覆盖条件须声明两个不同字段、1 至 32 个不重复的数值或文字键。');
  return {item:index+1,text,kind,coverage:{field,observation,values}};
 });
}

function records(cp){
 return [...(cp.directionHistory||[]),...(cp.researchDirection?[cp.researchDirection]:[])];
}

export function recordResearchDirection(cp,{direction,mode,limits,requirements},source){
 const previous=cp.researchDirection;
 if([direction,mode,limits,requirements].every(value=>value===undefined))throw Error('请说明本轮改变了目标、状态、约束或验收项中的哪一项。');
 if(direction===undefined){
  if(!previous)throw Error('请先记录研究方向，再变更执行状态。');
  direction=previous.direction;
 }
 const sameGoal=typeof direction==='string'&&direction.trim()===previous?.direction;
 if(sameGoal&&mode===undefined)mode=source.projectId&&previous.projectId!==source.projectId?'discuss':previous.mode;
 if(limits===undefined)limits=sameGoal?previous.limits||'':'';
 if(typeof direction!=='string'||!direction.trim()||direction.length>1000||!directionModes.includes(mode)||
    typeof limits!=='string'||limits.length>1000)throw Error('请记录研究方向、当前意图和适用约束。');
 const {sourceTurn,operation}=sourceOf(cp,source);
 direction=direction.trim();limits=limits.trim();
 const sameScope=sameGoal&&limits===(previous.limits||'');
 const criteria=requirements===undefined?(sameGoal?previous.requirements||[]:[]):normalizeRequirements(requirements);
 const sameRevision=sameScope&&JSON.stringify(criteria)===JSON.stringify(previous.requirements||[]);
 if(previous?.operation===operation&&(!sameRevision||previous.mode!==mode))throw Error('本轮方向决定已记录。变更需要另一轮研究者发言。');
 if(cp.directionHistory?.some(d=>d.operation===operation))throw Error('该发言已有历史决定，请按原版本回查。');
 if(sameRevision&&previous.mode===mode&&(!source.projectId||previous.projectId===source.projectId))return previous;
 const priorRevision=previous?(previous.revision||1):0;
 const next={revision:sameRevision?priorRevision:priorRevision+1,direction,mode,limits,requirements:criteria,sourceTurn,operation,
  ...(source.projectId?{projectId:source.projectId}:{}),
  sourceExcerpt:source.question.trim().slice(0,600),at:new Date().toISOString()};
 if(previous)cp.directionHistory=[...(cp.directionHistory||[]),{...previous,revision:priorRevision}];
 cp.researchDirection=next;
 return next;
}

export function directionRequirement(cp,revision,item){
 const direction=records(cp).findLast(d=>(d.revision||1)===revision);
 const criterion=direction?.requirements?.find(r=>r.item===item);
 if(!criterion){
  const identifiers=d=>d?{revision:d.revision||1,items:(d.requirements||[]).map(r=>({item:r.item,kind:r.kind}))}:null;
  const current=identifiers(cp.researchDirection), requested=identifiers(direction);
  const hasTargets=Boolean(requested?.items.length||current?.items.length);
  throw reviewError('review_target_missing',direction?'此方向版本没有该验收项。':'找不到指定的方向版本。',
   hasTargets?'从已登记的方向和条目里选取与本次结论相符的一项，再更正 revision 和 item。':
    '当前没有可登记的验收项。可直接讨论已有结果，只有研究者确立具体验收要求时才记录方向。',
   {retry:hasTargets?'after_correction':'after_state_change',current,requested,
    nextCall:{tool:'project_state',arguments:{}}});
 }
 return criterion;
}

// Versions count accepted decisions for one project, direction revision and item.
// This also gives checkpoints written before reviewVersion a stable version.
function currentReview(prior){
 const latest=prior.at(-1);
 return latest&&latest.reviewVersion===undefined?{...latest,reviewVersion:prior.length}:latest;
}

export function recordRequirementReview(cp,projectId,assessment,source){
 const {revision,item,status,finding,gap,refs,requestId,expectedReviewVersion}=assessment;
 directionRequirement(cp,revision,item);
 const {sourceTurn,operation}=sourceOf(cp,source);
 const history=cp.requirementReviews||[];
 const prior=history.filter(r=>r.projectId===projectId&&r.revision===revision&&r.item===item);
 const same=r=>r.status===status&&r.finding===finding&&r.gap===gap&&JSON.stringify(r.refs)===JSON.stringify(refs)&&JSON.stringify(r.coverage)===JSON.stringify(assessment.coverage);
 const current=currentReview(prior);
 const stale=prior.some(r=>r.operation===operation)&&current.operation!==operation;
 function conflict(reason,message){
  throw reviewError('review_turn_conflict',message,stale?'读取较新发言中的判断，结束本次过期复核。':
   '保留当前判断。如确需更正，核对依据后使用新的 requestId，expectedReviewVersion 填 '+prior.length+'。',
   {conflict:reason,current:current||null,retry:stale?'none':'after_correction',
    nextCall:{tool:'project_state',arguments:{turn:current?.sourceTurn||'current'}}});
 }
 // Legacy calls are identified by their normalized content within the turn.
 // A named correction can intentionally restore an older decision.
 const named=requestId!==undefined;
 if(named!==(expectedReviewVersion!==undefined))conflict('missing_precondition','更正时请同时提供请求标识和期望复核版本。');
 const duplicate=prior.findLast(r=>named?r.requestId===requestId:r.operation===operation&&same(r));
 if(duplicate){
  if(named&&(!same(duplicate)||expectedReviewVersion!==duplicate.reviewVersion-1))
   conflict('request_reused','此请求标识已用于另一份复核或期望版本。');
  if(duplicate!==prior.at(-1))conflict('superseded','该复核已被后续判断取代，本次未写入。');
  return current;
 }
 if(stale)conflict('stale_turn','本项已经在后续发言中复核。');
 if(named&&expectedReviewVersion!==prior.length)conflict('version_mismatch','当前复核版本与期望版本不符，本次未写入。');
 const row={projectId,revision,item,reviewVersion:prior.length+1,...(named?{requestId}:{}),
  status,finding,gap,refs,...(assessment.coverage?{coverage:assessment.coverage}:{}),sourceTurn,operation,at:new Date().toISOString()};
 cp.requirementReviews=[...history,row];
 return row;
}

export function directionAtTurn(cp,projectId,turnId){
 const n=Number(turnId.slice(1));
 const current=records(cp).findLast(d=>/^Q[1-9]\d*$/.test(d.sourceTurn)&&Number(d.sourceTurn.slice(1))<=n);
 if(!current)return null;
 const revision=current.revision||1;
 const reviews=(cp.requirementReviews||[]).filter(r=>r.projectId===projectId&&r.revision===revision);
 return {revision,direction:current.direction,mode:current.mode,limits:current.limits||'',sourceTurn:current.sourceTurn,
  requirements:(current.requirements||[]).map(c=>{
   const review=currentReview(reviews.filter(r=>r.item===c.item));
   return review?{...c,review}:c;
  })};
}

export function directionAllowsWork(direction,scope='execute'){
 const mode=direction?.mode;
 return mode!=='discuss'&&mode!=='paused'&&(mode!=='prepare'||scope==='prepare');
}

export function assertDirectionAllowsWork(cp,scope='execute'){
 if(directionAllowsWork(cp?.researchDirection,scope))return;
 const mode=cp?.researchDirection?.mode;
 if(mode==='prepare')throw Error('当前方向仅做准备。研究者决定进入执行后，由负责人记录并接续。');
 if(mode==='paused')throw Error('本项目的研究方向已暂停。保留工单；研究者在新发言中恢复后再执行。');
 throw Error('本项目当前只讨论方向。研究者决定推进后，负责人可在对话中记录决定并安排执行。');
}

export function directionScope(cp){
 const record=cp?.researchDirection;
 if(!record)return null;
 const {direction,mode,limits}=record;
 return {direction,mode,limits,revision:record.revision||1,sourceTurn:record.sourceTurn,...(record.requirements?.length?{requirements:record.requirements}:{})};
}

// Sent alongside a direction, never added to stored requirements or authorization fingerprints.
export function evidenceContract(direction){
 if(!direction?.requirements?.some(item=>item.coverage))return;
 return {
  formats:{json:'UTF-8 JSON 对象行，row 为 JSON Pointer，如 /rows/0',csv:'UTF-8 .csv，首行唯一列名，row 为记录起始物理行，如 L2（表头计入）'},
  delivery:'逐项核对 requirements 中适用的 coverage。把含 field 和 observation 两列的原始观测列入 outputs，每个约定键至少一行，观测须为有限数值或布尔值。单条记录应能在一页内完整回读（6000 个 UTF-16 单元、50 物理行），缺测留作缺口。',
  review:'用 read_job_artifact 回读完整记录。复核时 rows 填 {ref,row}。原列名不同且含义相同可显式附 columns:{field:原键列名,observation:原观测列名}，同文件用相同映射。'
 };
}
