import {createHash} from 'node:crypto';
import {z} from 'zod';
import {directionModes,evidenceContract,jobRequirementOwners,directionRequirement,recordResearchDirection,recordRequirementReview,reviewError} from '../workflow/research-direction.mjs';
import {artifactMeasurement} from './artifact-measurements.mjs';
import {jobArtifactEvidence,artifactRows,ArtifactRowError} from './job-artifact-evidence.mjs';
import {coverageValues} from './structured-artifact-rows.mjs';
import {shortText} from './tool-server.mjs';

function invalidEvidence(message,next='核对本项目的实际作业回执与交付原件，再选择与该项要求相符的引用。',details={}){
 return reviewError('review_evidence_invalid',message,next,details);
}

function requireReadRefs(project,server,refs){
 const unread=refs.filter(ref=>!server.supplied.has(ref));
 if(!unread.length)return;
 // read_evidence accepts at most six directory references per call. Bare paper IDs
 // and guessed refs need resolving in the directory first.
 const known=unread.filter(ref=>shortText.safeParse(ref).success&&(project.cp.archivedEvidence?.[ref]?.ref===ref||
  /^X:library\/[a-f0-9]{64}\/[\w-]+$/u.test(ref)));
 const nextCall=known.length?{tool:'read_evidence',arguments:{refs:known.slice(0,6)}}:{tool:'list_saved_evidence',arguments:{}};
 throw reviewError('review_evidence_unread','请先在本轮回读依据，再对照这项要求。',
  known.length?'回读所列引用；其余依据按目录分批取用。':'从目录选取完整引用并回读；已有阶段性结论可以先汇报。',
  {retry:'after_evidence',unreadCount:unread.length,nextCall});
}

// Paper tools expose pinned library scopes and project reading passages through the same citation ledger.
function readPaperIdentity(project,ref){
 const evidence=project.cp.archivedEvidence?.[ref];
 const body=evidence?.data?.body;
 if(evidence?.ref===ref&&evidence.kind==='scope'&&(typeof body==='string'?body.trim():body?.claim)){
  const aliases=id=>{
   const keys=['id:'+id];
   if(/^[a-f0-9]{64}$/.test(evidence.data.original||''))keys.push('pdf:'+evidence.data.original);
   return keys;
  };
  const origin=evidence.origin;
  const edition=/^X:library\/([a-f0-9]{64})\/([\w-]+)$/.exec(ref);
  if(edition&&origin?.edition===edition[1]&&origin.scope===edition[2]&&origin.id)return aliases(origin.id);
  const passage=/^X:read\/([^/]+)\/([^/]+)\/([\w-]+)$/.exec(ref);
  if(passage){
   const id=decodeURIComponent(passage[2]);
   if(origin?.paper===id&&origin.scope===passage[3]&&/^v2-[a-f0-9]{64}$/.test(passage[1]))return aliases(id);
   const runs=[...(project.cp.readingRuns||[]),...(project.cp.pendingReadings||[]).map(reading=>reading.cp)];
   if(runs.some(run=>run?.runId===passage[1]&&run.database?.orders?.some(order=>order.id==='K1'&&order.sourceRefs?.some(paper=>paper.id===id))))return aliases(id);
  }
 }
 throw invalidEvidence('文献要求需要回读过的论文分段或固定版阅读笔记。',
  '题录与摘要可用于初步讨论。登记精读结论时按相关页或分段取原文，使用实际返回的 ref。');
}

function distinctPapers(project,refs){
 const byAlias=new Map();
 for(const ref of refs){
  const keys=readPaperIdentity(project,ref);
  const matches=new Set(keys.map(key=>byAlias.get(key)).filter(Boolean));
  const group=[...matches].sort((a,b)=>b.size-a.size)[0]||new Set();
  matches.delete(group);
  for(const previous of matches){
   for(const key of previous){group.add(key);byAlias.set(key,group);}
  }
  for(const key of keys){group.add(key);byAlias.set(key,group);}
 }
 return new Set(byAlias.values()).size;
}

// Only references read by the director this turn are eligible. Verify them against the owning project's actual attempt.
async function verifyAttemptEvidence({project,hostJobs},server,ref){
 const evidence=project.cp.archivedEvidence?.[ref],origin=evidence?.origin;
 if(!hostJobs||origin?.projectId!==project.id||evidence.ref!==ref)throw invalidEvidence('需要本项目已回读的作业回执、产物原行或复算记录。');
 if(evidence.kind==='measurement'){
  const {operation,left,right,precision}=evidence.data;
  const locate=x=>({ref:x.evidenceRef,row:x.row});
  const checked=await artifactMeasurement(hostJobs,project,{operation,left:locate(left),right:locate(right),precision});
  if(checked.ref!==ref)throw invalidEvidence('复算依据已经变化，请重新核查原件。');
  return [left,right].map(x=>{
   const source=project.cp.archivedEvidence[x.evidenceRef].origin;
   return hostJobs.readReceipt(project.id,source.jobId,source.attempt);
  });
 }
 if(!origin.jobId||!Number.isSafeInteger(origin.attempt))throw invalidEvidence('依据缺少本项目的作业和尝试编号。');
 const attempt=hostJobs.readReceipt(project.id,origin.jobId,origin.attempt);
 if(attempt.receiptRef!==ref){
  if(origin.sourceRef!==attempt.receiptRef||!origin.name||!origin.sha256)throw invalidEvidence('原件不属于指定的作业尝试。');
  if(origin.reader||origin.imageSha256||origin.page){
   if(!server.materialReads.has(ref))throw reviewError('review_evidence_unread','请用 read_job_material 在本轮回读所引的材料片段。',
    '从原作业打开该材料相同的位置，核对实际送读的内容。',{retry:'after_evidence',
     nextCall:{tool:'read_job_material',arguments:{id:origin.jobId,attempt:origin.attempt,name:origin.name,
      ...(origin.location?{location:origin.location}:{describeOnly:true})}}});
   return [attempt];
  }
  const page=await jobArtifactEvidence(hostJobs,project.id,{id:attempt.id,attempt:attempt.attempt,name:origin.name,
   startLine:origin.startLine,offset:origin.offset,limit:origin.endLine-origin.startLine+1});
  if(page.evidence.ref!==ref||page.evidence.data.body!==evidence.data?.body)throw invalidEvidence('归档原行与实际原件不一致。');
 }
 return [attempt];
}

async function reviewCoverage({hostJobs,project},criterion,rows){
 const {field,observation,values}=criterion.coverage;
 const read=artifactRows(hostJobs,project,rows),observed=new Set(),seen=new Set(),observations=[],mappings=new Map();
 // Overlapping fragments can cite the same physical row. Pick the same ref on retries.
 for(const {ref,row,columns={field,observation}} of rows.toSorted((a,b)=>a.ref.localeCompare(b.ref))){
  const source=await read({ref,row});
  if(source.job.status!=='succeeded'||source.job.owner!==jobRequirementOwners[criterion.kind])
   throw invalidEvidence('覆盖证据需要对应岗位的成功作业产物。');
  if(columns.field===columns.observation)throw invalidEvidence('实测键和观测必须取自不同的列。');
  if((columns.field!==field&&Object.hasOwn(source.row,field))||(columns.observation!==observation&&Object.hasOwn(source.row,observation)))
   throw invalidEvidence('原件已有验收项指定的字段，不能用另一列覆盖它。');
  const prior=mappings.get(source.source);
  if(prior&&(prior.field!==columns.field||prior.observation!==columns.observation))
   throw invalidEvidence('同一原件的列名映射不一致。','核对原件表头，对同一文件内的记录使用相同的 columns。');
  mappings.set(source.source,columns);
  if(!Object.hasOwn(source.row,columns.field)||!Object.hasOwn(source.row,columns.observation))
   throw invalidEvidence('指定行缺少实测键或观测字段。',
    '核对原列名。含义相同但名称不同时可在 rows 的每项附 columns:{field:原键列名,observation:原观测列名}。',{field,observation,row});
  const {member,value}=coverageValues(source,columns,values);
  if(!values.includes(member)||!(Number.isFinite(value)||typeof value==='boolean'))
   throw invalidEvidence('指定行的键不属于目标范围、有歧义，或观测不是有限数值、布尔值。',
    '从原件选择具有约定键值和有效实测观测的行。',{field,observation,row});
  const key=JSON.stringify([source.source,row]);
  if(seen.has(key))continue;
  seen.add(key);
  const location={};
  if(source.format==='csv'||columns.field!==field||columns.observation!==observation)location.columns=columns;
  if(source.format==='csv')location.endLine=source.endLine;
  observed.add(member);observations.push({ref,row,key:member,value,...location});
 }
 observations.sort((a,b)=>a.ref.localeCompare(b.ref)||a.row.localeCompare(b.row));
 return {field,observation,matched:values.filter(v=>observed.has(v)),missing:values.filter(v=>!observed.has(v)),rows:observations};
}

async function assessEvidence(context,server,criterion,status,refs,rows){
 const insufficient=(message,details={})=>reviewError('review_evidence_insufficient',message,
  '已有部分依据可登记 partial 并写明 gap；只有缺口可记 gap。也可先汇报已知结论，新增证据后再复核。',details);
 if(status!=='gap'&&!refs.length)throw insufficient('本项判断需要可查证的引用。');
 requireReadRefs(context.project,server,refs);
 if(!criterion.coverage&&rows.length)throw invalidEvidence('此项没有约定机器可核对的覆盖条件，请使用 refs。',
  '将实际回读的引用放入 refs，省略 rows。');
 if(criterion.kind==='literature'){
  const count=distinctPapers(context.project,refs);
  const minimum=criterion.minimumPapers??1;
  if(status==='supported'&&count<minimum)throw insufficient('当前已回读 '+count+' 篇不同论文，约定至少 '+minimum+' 篇。',
   {distinctPapers:count,minimumPapers:minimum});
  return;
 }
 try{
  const attempts=[];
  for(const ref of refs)attempts.push(...await verifyAttemptEvidence(context,server,ref));
  if(status==='supported'&&!attempts.some(a=>a.status==='succeeded'&&a.owner===jobRequirementOwners[criterion.kind]))
   throw insufficient('此项仍缺成功的对应作业依据。',{requiredOwner:jobRequirementOwners[criterion.kind]});
  if(!criterion.coverage)return;
  const coverage=await reviewCoverage(context,criterion,rows);
  if(status==='supported'&&coverage.missing.length)throw insufficient('经原件核对仍缺实测键 '+JSON.stringify(coverage.missing)+'。',
   {missing:coverage.missing,field:coverage.field,observation:coverage.observation});
  return coverage;
 }catch(error){
  if(error instanceof ArtifactRowError)throw invalidEvidence(error.message,'回读对应作业原件，JSON 用对象指针，CSV 用记录起始物理行，再更正引用。');
  throw error;
 }
}

export function registerDirectionTools(server,context){
 const {project,question,save}=context;
 const source=()=>({question,projectId:project.id,operation:project.lastRun?.op,sourceTurn:project.lastRun?.pendingTurn?.id});
 const columnName=z.string().min(1).max(100).regex(/\S/);
 const requirementText=z.string().trim().min(1).max(320);
 server.directorTool('record_direction','在研究者确定或调整研究目标、限制、暂停或恢复时记录本轮决定。可选 requirements 列具体验收要求，文本默认 experiment，资源准备可写 {text,kind:"resource"}，阅读综述可写 {text,kind:"literature",minimumPapers:5}，篇数可省略。目标、约束或要求变更会另立版本；新目标须给出 direction 和 mode。更新当前目标只填变化项，如暂停只传 mode，调整预算只传 limits。需要逐样本覆盖时附 coverage:{field:"seed",values:[1,2,3],observation:"score"}，由作业交付含这两列的 JSON 对象行或带表头 CSV。普通问答无需更新。proceed 允许推进，prepare 只准备，discuss 只讨论，paused 停止排队及在途作业。',{
  direction:z.string().trim().min(1).max(1000).optional(),mode:z.enum(directionModes).optional(),limits:z.string().max(1000).optional(),
  requirements:z.array(z.union([requirementText,
   z.strictObject({text:requirementText,kind:z.enum(Object.keys(jobRequirementOwners)),coverage:z.strictObject({
    field:z.string().trim().min(1).max(100),observation:z.string().trim().min(1).max(100),values:z.array(z.union([z.number(),z.string().trim().min(1).max(100)])).min(1).max(32)
   }).optional()}),
   z.strictObject({text:requirementText,kind:z.literal('literature'),minimumPapers:z.number().int().positive().optional()})
  ])).max(12).optional()
 },args=>{
  if(context.goalCycle)throw Error('自动推进沿用研究者给定的方向与权限。需要变更时汇报给研究者。');
  const cp=project.cp,previous=cp.researchDirection,history=cp.directionHistory;
  const record=recordResearchDirection(cp,args,source());
  if(record!==previous){
   record.sourceHash=createHash('sha256').update(question).digest('hex');
   try{save();}catch(error){
    if(previous)cp.researchDirection=previous;else delete cp.researchDirection;
    if(history)cp.directionHistory=history;else delete cp.directionHistory;
    throw error;
   }
  }
  const stopped=context.hostJobs?.applyDirection(project.id,record)||[];
  return {...record,revision:record.revision||1,stopped,evidenceContract:evidenceContract(record)};
 });
 server.directorTool('review_direction_requirement','只在复核已登记的方向验收项时调用。revision 和 item 取自 project_state 的 researchDirection。普通讨论、阶段汇报可以直接回答。用本轮回读的本项目作业回执、产物原行或复算 ref，说明它支持什么 finding。证据不齐用 partial 并记 gap；没有依据可只记 gap。旧成果适用于新版时须核对新版，试跑和体检各按实际范围。文献要求用 read_paper 或 read_evidence 实际送读的原段或共享版笔记 ref，同篇去重。有 coverage 时用 rows 指向本轮已读完整实测行，可跨文件。JSON 用 {ref,row:"/rows/0"}，CSV 用 {ref,row:"L2"}（记录起始物理行，含表头）。同义异名在每行显式附 columns:{field:原键列名,observation:原观测列名}。同轮主动改回旧判断时给新 requestId，expectedReviewVersion 填本项当前 reviewVersion（首次为 0），重送沿用原参数。冲突时以 current 为准。失败时先按 next 纠正对象、参数或依据，有变化再提交。',{
  revision:z.number().int().positive(),item:z.number().int().positive(),status:z.enum(['supported','partial','gap']),
  requestId:z.string().trim().min(1).max(128).optional(),expectedReviewVersion:z.number().int().nonnegative().optional(),
  finding:z.string().trim().min(1).max(600),gap:z.string().trim().max(500).optional(),refs:z.array(z.string().trim().min(1).max(512)).optional(),
  rows:z.array(z.strictObject({ref:z.string().trim().min(1).max(512),row:z.string().min(1).max(512),
   columns:z.strictObject({field:columnName,observation:columnName}).optional()})).max(48).optional()
 },async({revision,item,status,finding,gap='',refs=[],rows=[],requestId,expectedReviewVersion})=>{
  const origin=source();
  const criterion=directionRequirement(project.cp,revision,item);
  if(!question?.trim())throw reviewError('review_turn_conflict','逐项复核需要研究者对话。','保留当前进展，到有效研究对话时再登记。',{retry:'after_state_change'});
  if(status==='supported'&&gap)throw reviewError('review_status_invalid','尚有实质缺口时请登记 partial。','按已读证据登记 partial，保留具体 gap。');
  if(status!=='supported'&&!gap)throw reviewError('review_status_invalid','请写明缺少的依据。','在 gap 中说明哪项来源、观测或覆盖仍缺失。');
  refs=[...new Set([...refs,...rows.map(r=>r.ref)])].sort();
  const coverage=await assessEvidence(context,server,criterion,status,refs,rows);
  context.signal?.throwIfAborted();
  const cp=project.cp,previous=cp.requirementReviews;
  const review=recordRequirementReview(cp,project.id,{revision,item,status,finding,gap,refs,coverage,requestId,expectedReviewVersion},origin);
  if(cp.requirementReviews!==previous){
   try{save();}catch(error){if(previous)cp.requirementReviews=previous;else delete cp.requirementReviews;throw error;}
  }
  return review;
 });
}
