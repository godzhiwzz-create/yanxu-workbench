import {canConsult,consultHandoff,handoffSources,handoffReference} from './handoff.mjs';
import {directionScope} from './research-direction.mjs';
import {roles} from './roles.mjs';
import {memoryPreview,recentDiscussion} from './research-memory.mjs';
import {hardwareView} from './memory-facts.mjs';
import {returnQuestions,freezeReturnCriteria,resourceReturns,measuredRequirement,measuredSummary,measuredBoundary,pairedCountConflict} from './measurements.mjs';
import {experimentAdapter} from './adapters/index.mjs';
import {openDesk} from './desks.mjs';
import {createStore} from './store.mjs';
import {callRole} from './model.mjs';
import {paperScopes} from './paper-evidence.mjs';
import {storedPassages,validPassage,maxPassagesPerCall} from './text-readings.mjs';
import {validateUnits} from './question-units.mjs';
import {checkClassification,articleInput,readerArticle,prepareArticle,authorKnowledge} from './reader-article.mjs';
import {readWithLibrary} from './library-intake.mjs';
import {appendCommit,inputReferences} from './commits.mjs';
import {checkNumericClaims,numericReview,scopedComparisons} from './numeric-evidence.mjs';
import {planRequirements,amendRequirements,checkRevision,correctedObservation} from './revisions.mjs';
const clone=structuredClone;
// Imported direction stays in the dataset so historical protocols can still be replayed.
const revisedDirection=protocol=>protocol?.configuredBetter?{better:protocol.better}:undefined;
function newRunId(){
 if(typeof globalThis.crypto.randomUUID==='function')return globalThis.crypto.randomUUID();
 // Non-secure browser origins may expose getRandomValues but not randomUUID.
 const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
 bytes[6]=(bytes[6]&15)|64;
 bytes[8]=(bytes[8]&63)|128;
 const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
function check(condition,message){if(!condition)throw Error(message);}
function nonempty(value){return typeof value==="string"&&value.trim().length>0;}
function strings(obj,keys){for(const k of keys)check(nonempty(obj[k]),"岗位交付缺少字段 "+k);}
function texts(arr){return Array.isArray(arr)&&arr.length>0&&arr.every(nonempty);}
export function needsResolution(phase){return ['role_hold','resource_hold','science_hold'].includes(phase);}
// App drivers own the run; step() remains available for one-step hosts and recovery.
// Each role pair gets one attempt at the same handoff in this run. A human hold,
// a changed protocol, or an unresolved evidence request remains a real boundary.
export async function runUntilDecision(flow,first,signal){
 const attempted=new Set();
 function nextHandoff(retry=false){
  const hold=flow.snapshot().handoff;
  if(!hold)return null;
  if(hold.consultation?.resolved)return {};
  const key=JSON.stringify([hold.resumePhase,hold.role,hold.nextOwner,hold.task]);
  if(attempted.has(key)||(!retry&&hold.consultation))return null;
  attempted.add(key);
  if(canConsult(hold))return {consult:true};
  if(hold.recheckEvidence)return {resolution:hold.nextAction+' 核对本单记录 '+hold.evidence.join('、')};
  return null;
 }
 let action=first;
 if(needsResolution(flow.phase)&&!Object.keys(first||{}).length){
  action=nextHandoff(true);
  if(!action)throw Error('当前工单等待有依据的补件或决定');
 }
 for(;;){
  signal?.throwIfAborted();
  await flow.step(action);
  if(['awaiting_data','awaiting_approval','next_proposal'].includes(flow.phase))return;
  action=undefined;
  if(needsResolution(flow.phase)){
   action=nextHandoff();
   if(!action)return;
  }
 }
}
function refusalHandoff(phase,outputs,round){
 const resources=phase==='resource_hold', role=resources?'resources':'director', task=resources?'preflight':'review';
 const prior=resources?outputs.resourceReview:outputs.review;
 return {outcome:'blocked',role,task,resumePhase:task,reason:prior.reason,nextOwner:role,
  evidence:resources?['R'+round]:['W'+round+'/report','R'+round+'/observation'],
  nextAction:resources?'补充冻结条件可满足的依据，由资源主管复核原单。':'补充对原回报及封存原表的说明，由科研负责人复核原单。'};
}
function preflightIssues(review){
 const issues=[];
 if(typeof review?.ready!=="boolean")issues.push("ready 须为 JSON 布尔值 true 或 false，不能写成字符串");
 if(!nonempty(review?.reason))issues.push("reason 须为非空字符串，说明本机就绪或阻塞的依据");
 if(!Array.isArray(review?.retain))issues.push("retain 须为字符串数组，每项表示一个需要保全的产物");
 else if(!review.retain.every(nonempty))issues.push("retain 中的每一项都须为非空字符串");
 else if(review.ready===true&&!review.retain.length)issues.push("ready 为 true 时 retain 至少要列出一个产物");
 return issues;
}
function unavailableReview(verified,retain){
 const reasons=[verified.reason,...(Array.isArray(verified.errors)?verified.errors:[])].filter(nonempty);
 return {ready:false,reason:['执行器核查未就绪',...reasons].join('。'),retain,verified};
}
function matchRows(rows,ids,field){
  check(Array.isArray(rows)&&rows.length===ids.length,"岗位交付条数与工单不符");
  const map=new Map(rows.map(x=>[x[field],x]));
  check(ids.every(k=>map.has(k)),"岗位交付标识与工单不符");return ids.map(k=>map.get(k));
}
function cleanMaterials(items){
 check(Array.isArray(items)&&items.length>0,"缺少公开阅读材料");
 const clean=items.map(({id,title,url,abstract,coverage,paperReading,sourceKind,original})=>{
  strings({id,title,url,abstract,coverage},["id","title","url","abstract","coverage"]);
  if(paperReading)paperScopes(id,paperReading);
  return {id,title,url,abstract,coverage,...(/^[a-f0-9]{64}$/.test(original||'')?{original}:{}),...(nonempty(sourceKind)?{sourceKind:sourceKind.trim()}:{}),...(paperReading?{paperReading:clone(paperReading)}:{})};
 });check(new Set(clean.map(p=>p.id)).size===clean.length,"重复论文 ID");return clean;
}

export function checkReading(data, materials){
 const ids=materials.map(p=>p.id);
 const knownRefs=refs=>Array.isArray(refs)&&new Set(refs).size===refs.length&&refs.every(id=>ids.includes(id));
 if(data?.outcome==="blocked"){
  check(knownRefs(data.evidence)&&data.evidence.length>0,"初读受阻须引用实际材料 ID");
  return data;
 }
 if(data?.outcome==="decision")return data;
 const fresh=materials.filter(p=>!p.registeredNote).map(p=>p.id);
 const notes=data.notes===undefined && !fresh.length?[]:data.notes;
 check(Array.isArray(notes) && knownRefs(notes.map(note=>note?.id)),"岗位交付笔记标识与工单不符");
 const missing=fresh.filter(id=>!notes.some(note=>note.id===id));
 check(!missing.length,"初读笔记与工单不符，缺少 "+missing.join("、")+"，本单需要 "+fresh.length+" 篇新笔记");
 notes.filter(note=>fresh.includes(note.id)).forEach(n=>strings(n,["claim","limit"]));
 strings(data,["synthesis"]);
 check(knownRefs(data.select),"无效的取证引用");
 if(data.scopeRequests!==undefined){
  check(Array.isArray(data.scopeRequests),"取证范围应为清单");
  const seen=new Set();
  let selectedPassages=0;
  for(const request of data.scopeRequests){
   const paper=materials.find(p=>p.id===request?.id);
   check(data.select.includes(request?.id)&&!seen.has(request.id)&&texts(request.scopes)&&
    new Set(request.scopes).size===request.scopes.length&&request.scopes.every(name=>paper?.availableScopes?.includes(name)||validPassage(name,paper?.scopeCount)),"无效的正文取证范围");
   selectedPassages+=request.scopes.filter(name=>validPassage(name,paper?.scopeCount)).length;
   seen.add(request.id);
  }
  check(selectedPassages<=maxPassagesPerCall,'一次取回的原文分段超过上限 '+maxPassagesPerCall);
 }
 if(data.select.length)return data;
 return {outcome:"blocked",reason:data.synthesis,evidence:ids,nextOwner:"director",nextAction:"按本轮问题核对材料覆盖，补充可定位的证据或说明缺口。"};
}

export function createWorkflow({checkpoint=null,model,invoke=callRole,onCheckpoint,inspectHardware,experiment,adapters={}}={}){
 if(checkpoint && experiment!==undefined)throw Error('恢复使用记录中冻结的实验配置，待补数据时通过 step 提交。');
 let state=checkpoint?clone(checkpoint):{format:"research-flow/1",runId:newRunId(),phase:"intake",round:1,audit:[],outputs:{},database:createStore().snapshot()};
 check(state.format==="research-flow/1","无法识别的运行记录");
 let activeAdapter=experimentAdapter(checkpoint?state.experiment:experiment,adapters);
 if(!checkpoint && experiment!==undefined)state.experiment=clone(activeAdapter.config);
 let busy=false;
 async function step({papers,library,goal,approve=false,resolution,directorResolution,consult=false,amendment,correction,nextRound=false,nextBatch,expectedRevision,experiment:attachment}={}){
  check(!busy,"当前岗位尚未交付");busy=true;
  try{
   const draft=clone(state), db=createStore(draft.database), out=draft.outputs;
   const desks=Object.fromEntries(Object.keys(roles).map(role=>[role,openDesk(role,db)]));
   const n=draft.round ?? 1;
   let adapter=activeAdapter;
   if(attachment!==undefined){
    check(draft.phase==='awaiting_data' && (draft.experiment===null||draft.outputs.plan?.protocol?.executor==='unconfigured'),'实验输入只能在等待数据时补交，不能覆盖冻结配置。');
    adapter=experimentAdapter(attachment,adapters);
    check(adapter.batchCount>0,'请补交实际的实验输入。');
    draft.experiment=clone(adapter.config);
   }
   check(Number.isSafeInteger(n) && n>=1 && n<=Math.max(1,adapter.batchCount),'无法识别当前实验轮次');
   draft.round=n;
   const workId='W'+n, resourceId='R'+n, experimentId='E'+n, maintainId='K'+(n+1), obsId='OBS-'+experimentId;
   const decisions=[amendment!==undefined,correction!==undefined,nextRound,nextBatch!==undefined,approve,attachment!==undefined].filter(Boolean).length;
   check(decisions<=1,'一次只能处理一个决定');
   if(goal!==undefined)check(draft.phase==='intake' && nonempty(goal) && goal.trim().length<=2000,'北极星目标须在初读前确定。');
   if(amendment!==undefined)check(draft.phase==='awaiting_approval' && amendment && typeof amendment==='object','仅待确认的提案允许修订');
   if(approve)check(draft.phase==='awaiting_approval',draft.phase==='awaiting_data'?'请先补交本项目实验数据，按正式协议重做提案后确认。':'当前不能确认提案');
   if(correction!==undefined)check(draft.phase==='next_proposal' && correction && typeof correction==='object','仅归档后可以提交观测修订');
   if(nextBatch!==undefined){
    check(draft.phase==='next_proposal'&&draft.experiment?.type==='paired-values','请在配对实验归档后提交下一批数据。');
    check(n===adapter.batchCount,'已有后续批次，请先拟定下一批实验。');
    adapter=experimentAdapter(adapter.appendBatch(nextBatch),adapters);
    draft.experiment=clone(adapter.config);
    nextRound=true;
   }
   if(nextRound)check(draft.phase==='next_proposal' && n<adapter.batchCount,'当前没有可继续执行的后续批次');
   let activePhase=draft.phase;
   if(attachment!==undefined)activePhase='configure';
   if(amendment)activePhase='amendment';
   if(correction)activePhase='correction';
   if(nextRound)activePhase='nextRound';
   const resuming=needsResolution(draft.phase);
   let handoff;
   if(consult&&!resuming)throw Error('当前没有待转交的补件。');
   if(resuming){
    handoff=draft.handoff ?? refusalHandoff(draft.phase,out,n);
    if(consult){
     if(handoff.consultation?.resolved)return draft.phase;
     const report=await consultHandoff(draft,handoff,invoke,model);
     draft.handoff={...handoff,consultation:report};
     draft.audit.push({role:report.role,task:'consult',round:n,at:new Date().toISOString(),model:report.model,inputRefs:report.cited,contextFields:['from','reason','nextAction','evidence']});
     appendCommit(state,draft,'consult');
     if(onCheckpoint)await onCheckpoint(clone(draft));
     state=draft;return draft.phase;
    }
    if(directorResolution){
     check(directorResolution.actor==='director'&&directorResolution.handoffRef===handoffReference(draft),'负责人意见未绑定本次交接');
     resolution=directorResolution.summary;
    }
    resolution=resolution?.trim() || (handoff.consultation?.resolved?handoff.consultation.summary:null);
    check(nonempty(resolution),'当前工单等待有依据的补件或决定');
    activePhase=handoff.resumePhase;
    amendment=handoff.amendment;
    correction=handoff.correction;
   }
   const previousDecision=activePhase==='preflight' && out.resourceReview?.ready===false ? out.resourceReview :
    activePhase==='review' && out.review?.accept===false ? out.review : null;
   let deferred;
   async function ask(role,task,input,validate){
    // Old frozen plans and receipts keep their original bytes. Interpret them only for this role.
    if(input.localHardware)input={...input,localHardware:hardwareView(input.localHardware)};
    for(const field of ['previousPlan','preRegistered','localFacts']){
     const record=input[field];
     if(record?.localHardware)input={...input,[field]:{...record,localHardware:hardwareView(record.localHardware)}};
    }
    if(input.executionReceipt?.device)input={...input,executionReceipt:{...input.executionReceipt,device:hardwareView(input.executionReceipt.device)}};
    if(draft.researchDirection&&['director','experiment','resources'].includes(role))
     input={...input,researchDirection:directionScope(draft)};
    if(resuming){
     const refs=directorResolution?.cited||handoff.consultation?.cited||(handoff.recheckEvidence?handoff.evidence:null);
     input={...input,handoff,resolution:resolution.trim(),...(directorResolution?{directorResolution}:{}),...(refs?{handoffEvidence:handoffSources(state,refs).evidence}:{}),...(previousDecision?{previousDecision}:{})};
    }
    const result=await invoke({role,task:roles[role][task],input},model);
    const callRound=activePhase==='nextRound'?n+1:n;
    const receipt={role,task,round:callRound,at:new Date().toISOString(),model:result.model,usage:result.usage,
     ...(directorResolution?{directorResolution}:{}),inputRefs:inputReferences(task,input,callRound),contextFields:Object.keys(input),...(result.policy?{policy:result.policy}:{})};
    if(task==='read'){
     const readings=input.materials.filter(p=>Number.isInteger(p.scopeCount)).map(p=>({
      id:p.id,title:p.title,coverage:p.readingBoundary,sourceCoverage:p.coverage,scopeCount:p.scopeCount,
      directory:p.sectionDirectory,...(p.registeredNote?{registeredNote:p.registeredNote}:{preview:p.preview})
     }));
     if(readings.length)receipt.readings=clone(readings);
    }
    if(role==='resources' && task==='preflight')receipt.localFacts=clone(input.localFacts);
    if(resuming && previousDecision)receipt.reconsideration={orderId:activePhase==='preflight'?resourceId:workId,previousReason:previousDecision.reason};
    if(input.objectEvidence){
     const {ref,batch,rows,missing}=input.objectEvidence;
     receipt.evidenceRead={ref,batch,ids:rows.map(row=>row.id),missing};
    }
    draft.audit.push(receipt);
    const data=role==="director"&&task==="read"?checkReading(result.data,input.materials):result.data;
    if(["blocked","decision"].includes(data?.outcome)){
     const h=data;
     strings(h,["reason","nextOwner","nextAction"]);
     check(Array.isArray(h.evidence)&&h.evidence.every(nonempty),"待办缺少证据引用列表");
     if(activePhase==='amendment' && !resuming)throw Error([h.reason,h.nextAction].join(' '));
     deferred={...(amendment?{amendment:clone(amendment)}:{}),...(correction?{correction:clone(correction)}:{}),outcome:h.outcome,reason:h.reason,nextOwner:h.nextOwner,nextAction:h.nextAction,evidence:h.evidence,role,task,resumePhase:activePhase};
     receipt.handoff=clone(deferred);
     throw Error("role_handoff");
    }
    validate?.(data);
    return data;
   }
   function returnForReview(role,task,reason,evidence,nextAction){
    deferred={outcome:'blocked',reason,evidence,nextOwner:role,nextAction,role,task,resumePhase:activePhase,recheckEvidence:true};
    draft.audit.at(-1).handoff=clone(deferred);
    throw Error('role_handoff');
   }
   // Both reviewers can inspect selected original rows from this resource order.
   async function askWithRows(role,task,input,ref,observation){
    const rows=Array.isArray(observation?.rows)?observation.rows:[];
    const ids=rows.slice(0,64).map(row=>row.id);
    const objectDirectory={ref,batch:observation?.batch??null,ids,
     ...(rows.length>ids.length?{total:rows.length,listed:ids.length}:{}),
     ...(observation?.type==='paired-values'?{worsenedIds:rows.filter(row=>row.outcome==='worsened').slice(0,12).map(row=>row.id)}:{})};
    const request={...input,objectDirectory};
    const first=await ask(role,task,request);
    if(!Object.hasOwn(first,'requestObjects'))return first;
    check(texts(first.requestObjects),'逐对象回查须提供对象 ID');
    const requested=new Set(first.requestObjects);
    const selected=rows.filter(row=>requested.has(row.id)).map(row=>Object.fromEntries(adapter.rowFields.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]])));
    const found=new Set(selected.map(row=>row.id));
    const objectEvidence={ref,batch:objectDirectory.batch,rows:selected,missing:[...requested].filter(id=>!found.has(id)),fields:adapter.fields};
    return ask(role,task,{...request,objectEvidence});
   }
   const issue=(id,from,to,goal,needs,extra={})=>desks[from].issue({id,to,goal,round:n,requirements:needs,...extra});
   function archiveMeasurement(record){
    const work=record&&db.getOrder(record.orderId);
    const resource=record&&db.getOrder(record.rawRef);
    const raw=work&&resource?.parentId===work.id?resource.report?.observation:null;
    if(!Array.isArray(raw?.rows)||!raw.metrics)return {summary:'这份历史档案的原始观测可用性待核。',limit:'无法从当前记录核对实测范围。'};
    const deliverables=resourceReturns(resource,raw,adapter);
    return {summary:measuredSummary(raw),metrics:raw.metrics,
     limit:measuredBoundary(work.protocol,raw,[...(record.items||[]),...deliverables])};
   }
   const compactNode=(id,revision=1,isObservation=false)=>{
    const node=desks.director.read(id,revision,isObservation?undefined:["reading_note"]);
    check(node,"知识引用缺失 "+id);
    const ref={id,revision:node.revision,title:node.title,source:node.source,coverage:node.coverage};
    if(isObservation){
     const facts=archiveMeasurement(db.getExperiment(node.source));
     return {...ref,claim:facts.summary,limit:facts.limit,assessmentRef:id+'@'+node.revision,...(node.correction?{correction:node.correction}:{})};
    }
    const note=node.scopes.reading_note;
    if(note){
     check(nonempty(note.body?.claim)&&nonempty(note.body?.limit),"阅读笔记缺少主张或边界 "+id);
     return {...ref,scope:"reading_note",sourceRef:note.sourceRef,sourceKind:note.sourceKind,
      coverage:note.coverage,claim:note.body.claim,limit:note.body.limit,numericReview:note.body.numericReview||numericReview(),unread:[note.readingSourceKind?"供读范围以外的材料":"论文原文"]};
    }
    // Old catalog entries kept the reading note in the top-level claim and limit.
    const legacy=desks.director.read(id,revision);
    check(!legacy.scopes,"知识引用缺少 reading_note 范围 "+id);
    strings(legacy,["claim","limit"]);
    return {...ref,sourceKind:"旧版摘要级目录",claim:legacy.claim,limit:legacy.limit,unread:["论文原文"]};
   };
   const settle=(phase)=>{draft.phase=phase;draft.database=db.snapshot();};
   const paperPacket=ref=>{
    if(!ref.scopes)return compactNode(ref.id,ref.revision);
    const node=desks.director.read(ref.id,ref.revision,ref.scopes);
    check(node&&!node.gaps.length,"冻结的论文范围缺失 "+ref.id);
    return {id:node.id,revision:node.revision,title:node.title,scopes:node.scopes};
   };
   const makePlan=async(round, revision, needs, evidence, context, direction)=>{
    const protocol=await adapter.protocol(round,direction);
    const device=inspectHardware?{localHardware:await inspectHardware()}:{};
    const request=draft.pendingPlanRequest||context.previousPlan?.researcherRequest;
    const specified=request?{researcherRequest:request}:{};
    const answer=await ask('director','propose',{goal:draft.goal || out.read.synthesis,evidence,...specified,
     protocol,requirements:needs,...context,...device},v=>{
      strings(v,['question','rationale','support','oppose','uncertain']);
      matchRows(v.expectations,needs.map(x=>x.key),'key').forEach(x=>strings(x,['expect']));
     });
    // Field ownership stays with the host. A role cannot rename a requirement or supply a version.
    const {question,rationale,support,oppose,uncertain}=answer;
    const expectations=matchRows(answer.expectations,needs.map(x=>x.key),'key').map(({key,expect})=>({key,expect}));
    return {id:'P'+round,round,revision,protocol,...device,...specified,question,rationale,support,oppose,uncertain,expectations,requirements:clone(needs)};
   };
   const priorPacket=e=>({experimentId:e.id,...archiveMeasurement(e),nextQuestion:e.nextQuestion,assessmentRef:e.id,
    ...(e.priorRefs?{priorRefs:e.priorRefs}:{}),...(e.items?{items:e.items.map(({interpretation,...facts})=>facts)}:{})});
   const continuation=async(e,observation)=>{
    const next=await ask('director','continue',{prior:priorPacket(e),evidence:[observation,...e.evidence.map(paperPacket)],
     nextBatch:n<adapter.batchCount?n+1:null},v=>strings(v,['question','priorEvidence','prediction','stop']));
    return {...next,nextBatch:n<adapter.batchCount?n+1:null,experimentId:e.id,observationRef:observation.id+'@'+observation.revision};
   };
   try{switch(activePhase){
    case "intake":{
     // Older intake holds have no saved materials and can resume with the caller's original inputs.
     const materials=cleanMaterials(draft.intakeMaterials??papers);
     draft.intakeMaterials=materials;
     draft.goal=draft.goal || goal?.trim() || adapter.goal;
     if(library && !draft.intakeLibrary)draft.intakeLibrary=clone(library);
     const {read,reused,coverage,articles}=await readWithLibrary(materials,draft.intakeLibrary,input=>{
      const recent=recentDiscussion(draft).map(turn=>({question:turn.question.slice(0,450),answer:turn.answer.slice(0,650)}));
      const memory=memoryPreview(draft);
      return ask("director","read",{...input,...(recent.length?{recentDiscussion:recent}:{}),...(memory?{researchMemory:memory}:{})});
     },draft.goal,(task,input)=>ask("director",task,input));
     for(const note of read.notes){
      const index=materials.findIndex(p=>p.id===note.id),source=materials[index];
      const receipt=coverage.find(r=>r.id===source.id);
      const scopes=receipt?storedPassages(source,receipt,index):{abstract_paraphrase:{body:source.abstract}};
      const comparisons=scopedComparisons(scopes);
      checkNumericClaims([note.claim,note.limit],comparisons);
      note.numericReview=numericReview(comparisons);
     }
     delete draft.intakeMaterials;delete draft.intakeLibrary;
     if(articles?.length)draft.reusableArticles=articles;
     out.read=read;
     issue("K1","director","knowledge","登记这批已读材料",["保存实收阅读材料与阅读笔记，分别按范围回读，逐篇交付带原文定位的读者笔记"],{notes:read.notes,sourceRefs:materials,...(coverage.length?{readingCoverage:coverage}:{}),...(reused.length?{reused}:{})});
     settle("catalog");break;
    }
    case "catalog":{
     const order=desks.knowledge.take("K1"), ids=order.notes.map(n=>n.id);
     const catalog=order.notes.map((n,noteIndex)=>{
      const sourceIndex=order.sourceRefs.findIndex(source=>source.id===n.id);
      const source=order.sourceRefs[sourceIndex],prior=order.reused?.find(item=>item.id===n.id);
      check(source,"工单缺少材料出处 "+n.id);
      const receipt=order.readingCoverage?.find(r=>r.id===n.id);
      const scopes={
       reading_note:{body:{claim:n.claim,limit:n.limit},sourceKind:"科研负责人阅读笔记",sourceRef:`K1#/notes/${noteIndex}`,coverage:receipt?.noteCoverage||receipt?.coverage||source.coverage,limit:n.limit,...(source.sourceKind?{readingSourceKind:source.sourceKind}:{})}
      };
      // Early K1 receipts kept the citation but did not retain the supplied paraphrase.
      if(receipt)Object.assign(scopes,storedPassages(source,receipt,sourceIndex));
      else if(nonempty(source.abstract)){
       scopes.abstract_paraphrase={body:source.abstract,sourceKind:source.sourceKind||"公开摘要转述",sourceRef:`K1#/sourceRefs/${sourceIndex}/abstract`,coverage:source.coverage,limit:source.sourceKind?'仅覆盖本次提供的阅读材料：'+source.coverage:'仅覆盖本次收到的转述，论文正文、原表和附录未随单交付。'};
      }
      if(source.paperReading)Object.assign(scopes,paperScopes(n.id,source.paperReading));
      const coverage=source.paperReading?source.coverage+" 另附 "+source.paperReading.versionLabel+" 的方法与评测定向笔记。":source.coverage;
      const cached=draft.reusableArticles?.find(a=>a.id===n.id);
      const article=cached?.article,units=cached?.units;
      return {n,source,receipt,scopes,coverage,prior,article,units,correctionReview:cached?.correctionReview,handed:!!cached?.note};
     });
     // Keep long papers in separate assignments and bound the output of short batches.
     let batch=[],size=0;
     async function submit(){
      if(!batch.length)return;
      const notes=batch.map(r=>r.input);
      const answer=await ask('knowledge','index',{notes},v=>matchRows(v.entries,notes.map(n=>n.id),'id'));
      const entries=matchRows(answer.entries,notes.map(n=>n.id),'id');
      entries.forEach((entry,i)=>{
       checkClassification(entry);
       const article=readerArticle(entry,notes[i]);
       batch[i].article??=article;
       batch[i].units=validateUnits(entry.units,notes[i].evidence.map(e=>e.key),notes[i].sourceComparisons);
       batch[i].entry=entry;
      });
      batch=[];size=0;
     }
     for(const row of catalog){
      if(row.article&&row.prior&&row.units?.length&&!row.correctionReview)continue;
      if(row.prior&&(row.article||row.units?.length||row.correctionReview)){
       const input={...articleInput(row.n,row.source,row.scopes),...(row.correctionReview?{correctionReview:row.correctionReview}:{})};
       const result=await authorKnowledge(input,async({task,input})=>{
        const name=Object.keys(roles.knowledge).find(key=>roles.knowledge[key]===task);
        return {data:await ask('knowledge',name,input)};
       },row.article,row.units);
       Object.assign(row,result);continue;
      }
      if(row.handed){
       const {id,claim,limit}=row.n;
       const answer=await ask('knowledge','catalogHandoff',{notes:[{id,title:row.source.title,claim,limit,coverage:row.coverage,questions:row.units.map(u=>u.question)}]},v=>{
        const [entry]=matchRows(v.entries,[id],'id');checkClassification(entry);
       });
       row.entry=answer.entries[0];continue;
      }
      row.input=await prepareArticle(articleInput(row.n,row.source,row.scopes),part=>ask('knowledge','extract',part));
      const chars=row.input.evidence.reduce((sum,r)=>sum+r.text.length,0);
      if(batch.length>=3||size+chars>30000)await submit();
      batch.push(row);size+=chars;
     }
     await submit();
     const materials=[];
     for(const {n,source,receipt,scopes,coverage,prior,article,entry,units} of catalog){
      const {kind,tags}=prior||entry;
      const provenance=prior?{reusedFrom:prior.origin}:{};
      const identity=receipt?{documentSource:{sha256:receipt.sha256,chars:receipt.chars,coverage:source.coverage,scopeCount:receipt.scopeCount}}:{};
      scopes.reading_note.body.numericReview=numericReview(scopedComparisons(scopes));
      checkNumericClaims([n.claim,n.limit],scopes.reading_note.body.numericReview.comparisons);
      const registered=desks.knowledge.register({id:n.id,title:source.title,source:source.url,coverage,kind,tags,questionUnits:units,humanAnnotations:[article],claim:n.claim,limit:n.limit,scopes,...identity,...provenance});
      const verified=desks.knowledge.read(n.id,registered.revision,Object.keys(scopes));
      check(verified?.gaps.length===0&&verified.scopes.reading_note.body.claim===n.claim&&verified.scopes.reading_note.body.limit===n.limit,"阅读笔记回读不一致");
      if(scopes.abstract_paraphrase)check(verified.scopes.abstract_paraphrase.body===source.abstract,"收到的摘要转述回读不一致");
      if(receipt){
       const restored=Object.entries(verified.scopes).filter(([name])=>validPassage(name,receipt.scopeCount));
       check(restored.length===receipt.scopeCount && restored.every(([,s])=>s.body===source.abstract.slice(s.start,s.end)),'原文分段的版本、位置或内容回读不符');
      }
      for(const name of Object.keys(source.paperReading?.scopes??{})){
       check(verified.scopes[name]?.body===source.paperReading.scopes[name].body,"正文取证回读不一致 "+n.id);
      }
      materials.push({id:n.id,revision:registered.revision,scopes:Object.keys(scopes),coverage,...provenance});
     }
     delete draft.reusableArticles;
     desks.knowledge.deliver("K1",{indexed:ids,materials});desks.director.accept("K1");settle("propose");break;
    }
    case "propose":{
     out.paperRefs=out.read.select.map(id=>{
      const scopes=out.read.scopeRequests?.find(request=>request.id===id)?.scopes;
      return {id,revision:1,...(scopes?{scopes}:{})};
     });
     const refs=out.paperRefs.map(paperPacket);
     out.plan=await makePlan(n,1,adapter.requirements,refs,{readingSynthesis:out.read.synthesis});
     delete draft.pendingPlanRequest;
     settle(adapter.batchCount?'awaiting_approval':'awaiting_data');break;
    }
    case "awaiting_data":throw Error('等待本项目的实验数据、指标及比较方向；补交后由科研负责人核对新版方案。');
    case "configure":{
     const previous=out.plan;
     out.plan=await makePlan(n,previous.revision+1,adapter.requirements,out.paperRefs.map(paperPacket),{previousPlan:previous,readingSynthesis:out.read.synthesis});
     settle('awaiting_approval');break;
    }
    case "amendment":{
     const previous=out.plan;
     const changesDirection=Object.hasOwn(amendment,'better');
     check(Object.keys(amendment).every(k=>['better','text','key','expectedRevision'].includes(k)),'该实验条件尚不支持修订。');
     let needs=planRequirements(previous);
     let direction=revisedDirection(previous.protocol);
     if(changesDirection){
      check(draft.experiment?.type==='paired-values' && previous.protocol?.executor==='paired-values-v1','此执行器不支持修订指标方向。');
      check(!Object.hasOwn(amendment,'text') && !Object.hasOwn(amendment,'key'),'指标方向与回报要求请分别修订。');
      check(Number.isSafeInteger(amendment.expectedRevision),'修订指标方向需指定当前提案版本。');
      checkRevision(amendment,previous.revision ?? 1);
      check(['higher','lower'].includes(amendment.better) && amendment.better!==previous.protocol.better,'请选择与当前协议不同的有效指标方向。');
      direction={better:amendment.better};
     }else needs=amendRequirements(previous,amendment);
     const refs=out.paperRefs ?? out.read.select.map(id=>({id,revision:1}));
     out.plan=await makePlan(n,(previous.revision ?? 1)+1,needs,refs.map(paperPacket),{
      previousPlan:previous,amendment:changesDirection?direction:{text:amendment.text,key:amendment.key ?? null},
      ...(previous.prior?{prior:previous.prior}:{})},direction);
     if(previous.prior)out.plan.prior=previous.prior;
     settle('awaiting_approval');break;
    }
    case "awaiting_approval":{
     check(approve,"等待科研负责人安排本版实验");
     if(expectedRevision!==undefined)check(expectedRevision===(out.plan.revision ?? 1),'请确认当前版本的提案。');
     const prior=out.plan.prior;
     const protocol=await adapter.protocol(n,revisedDirection(out.plan.protocol));
     if(out.plan.protocol)check(JSON.stringify(protocol)===JSON.stringify(out.plan.protocol),'待确认提案与当前实验口径不一致。');
     const priorRefs=prior?{archiveId:prior.archive.experimentId,observationId:prior.observation.id,revision:prior.observation.revision}:null;
     const planRef='P'+n+'@'+(out.plan.revision??1),authorization=draft.planAuthorization;
     issue(workId,"director","experiment",out.plan.question,planRequirements(out.plan),{protocol,plan:out.plan,...(priorRefs?{priorRefs}:{}),
      ...(authorization?.scope==='execute'&&authorization.planRef===planRef?{authorization}:{}),
      planRef,evidence:out.paperRefs??out.read.select.map(id=>({id,revision:1}))});
     settle("delegate");break;
    }
    case "delegate":{
     const w=desks.experiment.take(workId);
     const prepRefs=state.database.orders.filter(o=>o.planRef===w.planRef&&/^[WR]P\d+-\d+$/.test(o.id)&&o.report)
      .map(o=>o.id+(o.report.device?'/device':'/report'));
     const spec=await ask("experiment","prepare",{order:{id:w.id,from:w.from,to:w.to,planRef:w.planRef},objective:w.goal,protocol:w.protocol,requirements:w.requirements,expectations:w.plan.expectations,...(prepRefs.length?{preparationReceipts:handoffSources(state,prepRefs).evidence}:{}),...(w.plan.localHardware?{localHardware:w.plan.localHardware}:{})},v=>{
      strings(v,["executionRequest"]);check(texts(v.checks)&&texts(v.returnNeeds),"执行请求缺少核对项");
      if(v.returnMeasures!==undefined)check(Array.isArray(v.returnMeasures)&&v.returnMeasures.length===v.returnNeeds.length&&
       v.returnMeasures.every(spec=>spec===null||typeof spec==='object'&&!Array.isArray(spec)),'每条回收要求对应一个结构化运算或 null。');
     });
     issue(resourceId,"experiment","resources",spec.executionRequest,spec.returnNeeds,{parentId:w.id,protocol:w.protocol,checks:spec.checks,...(w.authorization?{authorization:w.authorization}:{}),...(spec.returnMeasures?{returnMeasures:spec.returnMeasures}:{}),reportRequirements:w.requirements,planRef:w.planRef || ('P'+n+'@1')});
     settle("preflight");break;
    }
    case "preflight":{
     const r=desks.resources.take(resourceId);
     check(r.status==='taken','已回报的资源单不得重新执行');
     const verified=await adapter.inspect(r.protocol);
     check(r.protocol.batch===n && typeof verified?.ready==='boolean','执行器须为冻结批次返回布尔型就绪状态。');
     const builtIn=draft.experiment===undefined || draft.experiment?.type==='paired-values';
     const backend=builtIn?'本机 JavaScript':nonempty(verified.backend)?verified.backend:'执行器未提供执行端信息';
     const networkOrGpuNeeded=builtIn?false:typeof verified.networkOrGpuNeeded==='boolean'?verified.networkOrGpuNeeded:null;
     const parent=db.getOrder(r.parentId);
     const input={...(r.planRef&&parent?{mandate:{ref:r.planRef,owner:'experiment',objective:parent.goal}}:{}),order:{id:r.id,parentId:r.parentId,from:r.from,to:r.to,planRef:r.planRef,goal:r.goal,protocol:r.protocol,checks:r.checks,returnNeeds:r.requirements,returnQuestions:returnQuestions(r),...(r.reportRequirements?{reportRequirements:r.reportRequirements}:{})},localFacts:{...(inspectHardware?{localHardware:await inspectHardware()}:{}),executor:r.protocol.executor,verified,allowedBatch:r.protocol.batch,backend,saveTarget:resourceId+" 回执中的原始表和逐对象结果",networkOrGpuNeeded}};
     let review=await ask("resources","preflight",input);
     const issues=preflightIssues(review);
     if(issues.length){
      const previous=review;
      draft.audit.at(-1).formatIssues=issues;
      review=await ask("resources","preflight",{...input,formatCorrection:{issues,previous}});
      const remaining=preflightIssues(review);
      if(remaining.length)throw Error("资源主管重答后格式仍无效："+remaining.join("；"));
      const declined=previous?.ready===false||(typeof previous?.ready==="string"&&previous.ready.trim().toLowerCase()==="false");
      check(!(declined&&review.ready),"格式纠错不能把不就绪改为许可执行");
     }
     if(review.ready&&!verified.ready)review=unavailableReview(verified,review.retain);
     out.resourceReview=review;
     settle(review.ready?"execute":"resource_hold");break;
    }
    case "execute":{
     const {recordExecution}=await import("./execution-receipt.mjs");
     const r=db.getOrder(resourceId);check(r.status==="taken"&&r.protocol.batch===n,"执行请求未接手或批次不符");
     const verified=await adapter.inspect(r.protocol);
     check(typeof verified?.ready==='boolean','执行器须为冻结批次返回布尔型就绪状态。');
     if(!verified.ready){
      out.resourceReview=unavailableReview(verified,out.resourceReview?.retain||[]);
      settle('resource_hold');break;
     }
     const {observation,executionReceipt}=await recordExecution(r.protocol.executor,()=>adapter.run(r.protocol),r.protocol.executor==='local-paired-v1'?'runExperiment(batch)':undefined);
     check(observation?.batch===verified.batch&&Array.isArray(observation.rows)&&observation.rows.length===verified.objectCount,"执行器观测与冻结样本不符");
     if(draft.experiment&&draft.experiment.type!=='paired-values'){
      executionReceipt.deviceScope='运行适配器的宿主进程，计时覆盖本次调用。';
      executionReceipt.preflightTarget={backend:verified.backend??null,target:verified.target??null,source:'执行器执行前的设备核对'};
     }
     const returnCriteria=freezeReturnCriteria(r,out.resourceReview?.returnCriteria);
     const deliverables=resourceReturns(r,observation,adapter,{executionReceipt,returnCriteria});
     desks.resources.deliver(resourceId,{source:adapter.source,observation,executionReceipt,returnCriteria,deliverables});
     settle("report");break;
    }
    case "report":{
     const resource=db.getOrder(resourceId), w=db.getOrder(workId);
     check(resource.status==="delivered","未取得资源主管回报");
     const {arms,metrics}=resource.report.observation;
     const summary={...(arms?{arms}:{}),metrics};
     const verifiedItems=w.requirements.map(req=>({...req,...measuredRequirement(req,resource.report.observation,adapter,resourceId)}));
     const deliverables=resourceReturns(resource,resource.report.observation,adapter);
     const unmeasured=deliverables.filter(item=>item.status==='unmeasured').map(item=>item.key);
     const report=await askWithRows('experiment','report',{
      order:{id:w.id,from:w.from,to:w.to,planRef:w.planRef},
      resourceOrder:{id:resource.id,checks:resource.checks,returnNeeds:resource.requirements,deliverables},
      executionReceipt:resource.report.executionReceipt,
      verifiedItems,requirements:w.requirements,expectations:w.plan.expectations,
      measurement:{source:resource.report.source,...summary},reference:resourceId
     },resourceId,resource.report.observation);
     strings(report,["limit"]);
     matchRows(report.items,w.requirements.map(x=>x.key),"key").forEach(x=>strings(x,["finding","interpretation"]));
     if(unmeasured.some(key=>!Array.isArray(report.unmeasuredReturns)||!report.unmeasuredReturns.includes(key)))
      returnForReview('experiment','report','资源子单有未交齐的要求：'+unmeasured.join('、'),[resourceId+'/report'],'核对 deliverables；补交已核原件，或在 unmeasuredReturns 中逐项列出仍未测的 key 并说明边界。');
     if(report.items.some(item=>pairedCountConflict(item.interpretation,resource.report.observation))||pairedCountConflict(report.limit,resource.report.observation))
      returnForReview('experiment','report','实验解释与本单原表的配对计数冲突。',[resourceId+'/observation/metrics'],'回查本批方向、总数和各类计数，修订报告。');
     const byKey=new Map(report.items.map(item=>[item.key,item]));
     const items=verifiedItems.map(item=>({...item,interpretation:item.status==='unmeasured'?
      '原表无法验收此项，保留待补材料。':byKey.get(item.key).interpretation}));
     desks.experiment.accept(resourceId);desks.experiment.deliver(workId,{items,deliverables,limit:measuredBoundary(w.protocol,resource.report.observation,[...items,...deliverables]),assessmentLimit:report.limit,measurement:summary,rawRef:resourceId});
     settle("review");break;
    }
    case "review":{
     const w=db.getOrder(workId);
     check(w?.status==='delivered','科学验收需要原实验主管的封存回报');
     const resource=w.report.rawRef&&db.getOrder(w.report.rawRef);
     const observation=resource?.parentId===w.id&&resource.status==="accepted"?resource.report?.observation:null;
     const deliverables=observation?resourceReturns(resource,observation,adapter):[];
     const review=await askWithRows('director','review',{
      question:w.goal,preRegistered:w.plan,returned:{...w.report,deliverables},source:resource?.report?.source||adapter.source
     },w.report.rawRef??null,observation);
     check(typeof review.accept==="boolean","缺少验收决定");strings(review,["conclusion","limit","nextQuestion","reason"]);
     const unmeasured=deliverables.filter(item=>item.status==='unmeasured');
     const missing=unmeasured.filter(item=>!Array.isArray(review.unmeasuredReturns)||!review.unmeasuredReturns.includes(item.key));
     const conflict=[review.conclusion,review.limit,review.reason].some(text=>pairedCountConflict(text,observation));
     if(review.accept&&(!observation||conflict||missing.length)){
      draft.audit.at(-1).rejectedDraft=clone(review);
      out.review={...review,conclusion:'实验回报待核。',accept:false,reason:!observation?'缺少这张实验单的已验收原始观测。':conflict?'验收解释与本单原表的配对计数冲突。':'须确认资源子单尚未测量的要求：'+missing.map(item=>item.key).join('、')};
      settle('science_hold');break;
     }
     const facts=observation?measuredSummary(observation):null;
     const limits=observation?measuredBoundary(w.protocol,observation,[...(w.report.items||[]),...deliverables]):null;
     out.review=review.accept&&facts?{...review,conclusion:facts,interpretation:review.conclusion,limit:limits,assessmentLimit:review.limit}:review;
     if(!out.review.accept){settle("science_hold");break;}
     desks.director.accept(workId);
     desks.director.archive({id:experimentId,orderId:workId,kind:"project-observation",round:n,source:resource?.report?.source||adapter.source,rawRef:resourceId,evidence:w.evidence,...(w.priorRefs?{priorRefs:w.priorRefs}:{}),summary:out.review.conclusion,interpretation:out.review.interpretation,assessmentLimit:out.review.assessmentLimit,deliverables,limit:out.review.limit,nextQuestion:out.review.nextQuestion,metrics:w.report.measurement.metrics,items:w.report.items,planRef:w.planRef || ('P'+n+'@1')});
     issue(maintainId,"experiment","knowledge","将已验收实验整理成项目观测节点",["绑定 "+experimentId+" 来源和复用边界"],{experimentId,parentId:workId,planRef:w.planRef||('P'+n+'@1')});
     settle("maintain");break;
    }
    case "maintain":{
     const k=desks.knowledge.take(maintainId),e=desks.knowledge.experiment(k.experimentId);
     const registeredFacts=archiveMeasurement(e);
     const note=await ask("knowledge","maintain",{experimentId:e.id,summary:registeredFacts.summary,scope:registeredFacts.limit,source:e.source,...(e.interpretation?{interpretation:e.interpretation}:{}),...(e.deliverables?{deliverables:e.deliverables}:{}),...(e.items?{items:e.items}:{})},v=>{strings(v,["claim","limit"]);check(texts(v.tags),"缺少检索词");});
     const observation=db.getOrder(e.rawRef)?.report?.observation;
     if(observation&&[note.claim,note.limit].some(text=>pairedCountConflict(text,observation)))
      returnForReview('knowledge','maintain','观测笔记与封存原表的配对计数冲突。',[e.id,e.rawRef+'/observation/metrics'],'按已交付的统计修订笔记，明确复用边界。');
     desks.knowledge.register({...note,claim:registeredFacts.summary,interpretation:note.claim,assessmentLimit:note.limit,limit:registeredFacts.limit,...(e.deliverables?{deliverables:e.deliverables}:{}),id:obsId,title:'第'+n+(draft.experiment?'批项目观测':'批配对实验'),source:experimentId,kind:"项目观测",coverage:e.source,...(e.items?{items:e.items}:{})});
     desks.knowledge.deliver(maintainId,{ref:obsId,revision:1});desks.experiment.accept(maintainId);settle("continue");break;
    }
    case "continue":{
     const e=desks.director.experiment(experimentId);
     const note=desks.director.read(obsId);
     out.next=await continuation(e,compactNode(obsId,note.revision,true));
     settle("next_proposal");break;
    }
    case "correction":{
     const previous=desks.knowledge.read(obsId),e=desks.director.experiment(experimentId);
     const node=correctedObservation(previous,correction,e,resourceId,db.getOrder(resourceId)?.report?.observation);
     const evidence={...compactNode(obsId,previous.revision,true),revision:node.revision,correction:node.correction};
     const next=await continuation(e,evidence);
     desks.knowledge.register(node);
     out.next=next;
     settle('next_proposal');
     const updated=draft.database.experiments.find(item=>item.id===experimentId);
     if(updated?.archiveRun&&draft.experimentRun)updated.archiveRun=draft.experimentRun;
     break;
    }
    case "nextRound":{
     const e=desks.director.experiment(experimentId),node=desks.director.read(obsId);
     const prior={archive:priorPacket(e),observation:compactNode(obsId,node.revision,true),recommendation:out.next};
     const plan=await makePlan(n+1,1,planRequirements(out.plan),e.evidence.map(paperPacket),{prior},revisedDirection(out.plan.protocol));
     out.plan={...plan,prior};
     delete out.review;delete out.resourceReview;delete out.next;
     draft.round=n+1;
     settle('awaiting_approval');break;
    }
    default: throw Error("当前状态没有待执行步骤："+draft.phase);
   }
   if(['resource_hold','science_hold'].includes(draft.phase)){
    draft.handoff=refusalHandoff(draft.phase,out,n);
    if(draft.phase==='science_hold'&&draft.audit.at(-1)?.rejectedDraft)
     draft.handoff.recheckEvidence=true;
   }
   else if(draft.handoff)delete draft.handoff;
   }catch(error){
    if(!deferred||error.message!=="role_handoff")throw error;
    // Retain the partially handled order and its immutable evidence for resumption.
    settle("role_hold");
    const order=deferred.role==='resources'?db.getOrder(resourceId):db.getOrder(workId);
    draft.handoff={...deferred,requestedAt:new Date().toISOString(),...(order?.planRef?{planRef:order.planRef,orderId:order.id}:{})};
    if(order?.planRef&&canConsult(deferred)&&['experiment','resources'].includes(deferred.nextOwner)){
     const sources=draft.database.orders.filter(peer=>peer.planRef===order.planRef&&peer.to===deferred.nextOwner&&peer.report)
      .map(peer=>peer.id+(peer.report.observation?'/observation/metrics':peer.report.device?'/device':'/report'));
     draft.handoff.evidence=[...new Set([...deferred.evidence,...sources])];
    }
   }
   appendCommit(state,draft,activePhase);
   if(onCheckpoint)await onCheckpoint(clone(draft));state=draft;activeAdapter=adapter;return draft.phase;
  }finally{busy=false;}
 }
 return {step,snapshot:()=>clone(state),get phase(){return state.phase;}};
}
