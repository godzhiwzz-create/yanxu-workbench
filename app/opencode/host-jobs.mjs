// Host-owned execution queue. Its lifetime and authorization do not depend on a model turn.
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateSchema} from '../storage/schema.mjs';
import {reviewableReceipt} from '../workflow/work-mandates.mjs';
import {directionAllowsWork} from '../workflow/research-direction.mjs';
import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
import {validId,WorkbenchError} from './workbench-errors.mjs';
import {findPreflightChecks,matchingPreflight} from './preflight-checks.mjs';
import {finalizeScientificReceipt,scientificFactColumns,scientificFacts,resultOverview} from './scientific-receipt.mjs';

const schema=[`
 CREATE TABLE jobs(
   id TEXT PRIMARY KEY, project TEXT NOT NULL, capability TEXT NOT NULL, adapter_version TEXT NOT NULL,
   requester TEXT NOT NULL, owner TEXT NOT NULL, title TEXT NOT NULL, manifest TEXT NOT NULL, fingerprint TEXT NOT NULL,
   status TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, attempt_kind TEXT NOT NULL DEFAULT 'execute',
   started_at TEXT, authorized_at TEXT, progress TEXT, resource_claims TEXT NOT NULL DEFAULT '[]', queue_sequence INTEGER,
   created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(project,fingerprint)
 );
 CREATE INDEX jobs_project ON jobs(project,created_at);
 CREATE INDEX jobs_queue ON jobs(status,queue_sequence);
 CREATE INDEX jobs_sequence ON jobs(queue_sequence);
 CREATE TABLE attempts(
   job TEXT NOT NULL REFERENCES jobs(id), number INTEGER NOT NULL, started_at TEXT, finished_at TEXT NOT NULL,
   status TEXT NOT NULL, kind TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(job,number)
 );
 `,`
 ALTER TABLE jobs ADD COLUMN repair_requested INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE jobs ADD COLUMN prior_receipt TEXT;
 ALTER TABLE jobs ADD COLUMN grant_source TEXT NOT NULL DEFAULT 'researcher';
 ALTER TABLE attempts ADD COLUMN repair_requested INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE attempts ADD COLUMN repair_attempt INTEGER;
 `,`
 ALTER TABLE jobs ADD COLUMN dependencies TEXT NOT NULL DEFAULT '[]';
 ALTER TABLE jobs ADD COLUMN dependency_receipts TEXT NOT NULL DEFAULT '[]';
 ALTER TABLE attempts ADD COLUMN dependency_receipts TEXT NOT NULL DEFAULT '[]';
 `,`
 CREATE TABLE IF NOT EXISTS job_decisions (
  job TEXT NOT NULL REFERENCES jobs(id), attempt INTEGER NOT NULL, action TEXT NOT NULL, decision TEXT NOT NULL,
  PRIMARY KEY(job,attempt,action)
 );
 `,`
 CREATE TABLE job_receipt_reviews(
  job TEXT NOT NULL, attempt INTEGER NOT NULL, status TEXT NOT NULL, interpretation TEXT,
  PRIMARY KEY(job,attempt), FOREIGN KEY(job,attempt) REFERENCES attempts(job,number)
 );
 `,`
 CREATE TABLE job_requests(
  job TEXT NOT NULL REFERENCES jobs(id), operation TEXT NOT NULL, turn TEXT NOT NULL,
  PRIMARY KEY(job,operation)
 );
 `,`
 CREATE TABLE job_attempt_timing(
  job TEXT NOT NULL REFERENCES jobs(id), attempt INTEGER NOT NULL, queued_at TEXT, dependency_ready_at TEXT,
  first_visible_at TEXT, review_started_at TEXT, review_finished_at TEXT, PRIMARY KEY(job,attempt)
 );
 `,`
 ALTER TABLE jobs ADD COLUMN direction_scope TEXT CHECK(direction_scope IN ('prepare','execute'));
 -- Only these scopes can be recovered from the previously shipped adapters.
 UPDATE jobs SET direction_scope='prepare' WHERE adapter_version='1' AND owner='resources' AND capability IN ('python.environment','python.diagnostic');
 UPDATE jobs SET direction_scope='execute' WHERE adapter_version='1' AND owner='experiment' AND capability='python.experiment';
 `,`
 CREATE TABLE scientific_draft_jobs(
  project TEXT NOT NULL, ref TEXT NOT NULL, job TEXT NOT NULL REFERENCES jobs(id), exclusive INTEGER NOT NULL,
  PRIMARY KEY(project,ref)
 );
 CREATE INDEX scientific_drafts_by_job ON scientific_draft_jobs(job);
 `,`
 ALTER TABLE job_receipt_reviews ADD COLUMN scope TEXT NOT NULL DEFAULT 'receipt_fields';
 ALTER TABLE attempts ADD COLUMN result_overview TEXT;
 `,`
 ALTER TABLE scientific_draft_jobs ADD COLUMN approved_attempt INTEGER;
 ALTER TABLE scientific_draft_jobs ADD COLUMN decision TEXT;
 UPDATE scientific_draft_jobs AS s SET (approved_attempt,decision)=(
   SELECT d.attempt,d.decision FROM job_decisions d WHERE d.job=s.job AND d.action='run'
   AND json_extract(d.decision,'$.draftRef')=s.ref ORDER BY d.attempt LIMIT 1);
 CREATE INDEX draft_delivery ON scientific_draft_jobs(job,approved_attempt);
 ALTER TABLE job_receipt_reviews RENAME TO legacy_reviews;
 CREATE TABLE job_receipt_reviews(job TEXT NOT NULL,attempt INTEGER NOT NULL,operation TEXT NOT NULL,
   status TEXT NOT NULL,interpretation TEXT,scope TEXT NOT NULL DEFAULT 'receipt_fields',
   PRIMARY KEY(job,attempt,operation),FOREIGN KEY(job,attempt) REFERENCES attempts(job,number));
 INSERT INTO job_receipt_reviews SELECT job,attempt,coalesce((SELECT json_extract(d.decision,'$.operation')
   FROM job_decisions d WHERE d.job=r.job AND d.attempt=r.attempt AND d.action IN ('run','retry','resume','verify','repair') ORDER BY d.rowid DESC LIMIT 1),''),
   status,interpretation,scope FROM legacy_reviews r;
 DROP TABLE legacy_reviews;
 CREATE TABLE receipt_delivery_timing(job TEXT NOT NULL,attempt INTEGER NOT NULL,operation TEXT NOT NULL,
   first_visible_at TEXT,review_started_at TEXT,review_finished_at TEXT,PRIMARY KEY(job,attempt,operation),
   FOREIGN KEY(job,attempt) REFERENCES attempts(job,number));
 INSERT INTO receipt_delivery_timing SELECT t.job,t.attempt,coalesce((SELECT json_extract(d.decision,'$.operation')
   FROM job_decisions d WHERE d.job=t.job AND d.attempt=t.attempt AND d.action IN ('run','retry','resume','verify','repair') ORDER BY d.rowid DESC LIMIT 1),''),
   t.first_visible_at,t.review_started_at,t.review_finished_at FROM job_attempt_timing t
   WHERE t.first_visible_at IS NOT NULL OR t.review_started_at IS NOT NULL;
 CREATE TABLE environment_operations(project TEXT NOT NULL,operation TEXT NOT NULL,job TEXT NOT NULL REFERENCES jobs(id),
   attempt INTEGER NOT NULL,PRIMARY KEY(project,operation));
 `];
const now=()=>new Date().toISOString();
const retryable=new Set(['failed','stopped','interrupted']);
const outcomes=new Map([['ready','succeeded'],['completed','succeeded'],['succeeded','succeeded'],
 ['blocked','failed'],['failed','failed'],['stopped','stopped'],['interrupted','interrupted']]);
const fail=(code,message)=>{throw new WorkbenchError(code,message);};
const receiptRef=(project,id,number)=>'X:host-job/'+project+'/'+id+'/'+number;
const identifier=value=>typeof value==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(value);
const publicText=value=>activityExcerpt(value,undefined,480);
const scopeMismatch='原工单的准备或执行范围与当前适配器无法核对，请重新拟单。';

function canonical(value){
 return JSON.stringify(value,(_key,item)=>{
  if(Array.isArray(item)||item===null||['string','boolean'].includes(typeof item)||Number.isFinite(item))return item;
  if(typeof item!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(item)))throw Error('作业规格与回执只接受 JSON 值。');
  return Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]]));
 });
}
function snapshot(value){
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))fail('invalid_request','作业适配器须交付 JSON 对象。');
 return canonical(value);
}
const digest=text=>createHash('sha256').update(text).digest('hex');
const parse=value=>value===null?null:JSON.parse(value);
// Times come from this host. Missing historical boundaries remain unknown; a boot-time
// recovery cannot tell us when the old process actually stopped.
function attemptTiming(row){
 const interval=(a,b)=>{
  const ms=Date.parse(b)-Date.parse(a);
  return Number.isFinite(ms)&&ms>=0?ms:null;
 };
 const {queued_at:queuedAt,started_at:startedAt,finished_at:finishedAt,dependency_ready_at:readyAt,
  first_visible_at:firstVisibleAt,review_started_at:reviewStartedAt,review_finished_at:reviewFinishedAt}=row;
 return {queuedAt,startedAt,firstVisibleAt,reviewStartedAt,reviewFinishedAt,
  queueMs:interval(queuedAt,startedAt),dependencyWaitMs:interval(queuedAt,readyAt),
  executionMs:['succeeded','failed'].includes(row.status)?interval(startedAt,finishedAt):null,
  receiptToVisibleMs:interval(finishedAt,firstVisibleAt),receiptToReviewStartMs:interval(finishedAt,reviewStartedAt),
  reviewMs:interval(reviewStartedAt,reviewFinishedAt)};
}
const cols='id,project,capability,direction_scope,adapter_version,requester,owner,title,fingerprint,status,attempt,authorized_at,grant_source,progress,created_at,updated_at,attempt_kind,resource_claims,repair_requested,dependencies,dependency_receipts';

export function openHostJobs({home,adapters,concurrency=2,onChange,readDirection}){
 if(!Number.isSafeInteger(concurrency)||concurrency<1)throw Error('执行并发数须为正整数。');
 const attemptListeners=new Set();
 const registry=new Map();
 for(const adapter of adapters){
  const {id,title,owner,requesters,normalize,execute,version='1'}=adapter;
  if(!identifier(id)||registry.has(id)||typeof title!=='string'||!title.trim()||!identifier(owner)||
     !Array.isArray(requesters)||!requesters.length||!requesters.every(identifier)||!identifier(String(version))||
     typeof normalize!=='function'||typeof execute!=='function')throw Error('本机能力注册不完整或标识重复。');
  for(const method of ['recheck','priorGrant','readArtifact','resourceClaims','dependencies']){
   if(adapter[method]!==undefined&&typeof adapter[method]!=='function')throw Error('作业能力的 '+method+' 接口无效。');
  }
  const directionScope=adapter.directionScope??'execute';
  if(!['prepare','execute'].includes(directionScope))throw Error('执行能力需声明准备或实验执行范围。');
  const contract={directionScope};
  if(adapter.manifestDescription!==undefined){
   if(typeof adapter.manifestDescription!=='string')throw Error('作业参数说明需要文本。');
   contract.manifestDescription=adapter.manifestDescription;
  }
  if(adapter.manifestSchema!==undefined)contract.manifestSchema=JSON.parse(snapshot(adapter.manifestSchema));
  registry.set(id,{id,title,owner,contract,requesters:[...requesters],version:String(version),normalize,execute,recheck:adapter.recheck,priorGrant:adapter.priorGrant,readArtifact:adapter.readArtifact,resourceClaims:adapter.resourceClaims,dependencies:adapter.dependencies});
 }
 const directions=new Map();
 const directionFor=readDirection||(projectId=>directions.get(projectId));
 function assertAllowed(project,scope){
  if(!directionAllowsWork(directionFor(project),scope))fail('forbidden','当前研究方向不允许启动这项作业。');
 }
 function directionStop(direction){
  const reason={paused:'研究者已暂停项目。',discuss:'研究方向转为只讨论。',prepare:'研究方向转为只做准备。'}[direction.mode];
  return {actor:'director',reason,sourceTurn:direction.sourceTurn||null,decidedInTurn:direction.sourceTurn||null,
   operation:direction.operation||null,...(direction.sourceHash?{sourceHash:direction.sourceHash,currentQuestionHash:direction.sourceHash}:{}),
   at:direction.at||now()};
 }
 // This SQLite write lock is held only on a lease file. A crashed process releases it in the OS,
 // including on Windows where an unrelated program can later reuse the same PID.
 const lease=new DatabaseSync(join(home,'host-jobs.lock.sqlite'));
 let db;
 function transaction(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const result=fn();db.exec('COMMIT');return result;}
  catch(error){db.exec('ROLLBACK');throw error;}
 }
 function finish(id,attempt,status,receipt,startedAt,verifiedFailure=false,stopDecision){
  const at=now();
  const projectId=transaction(()=>{
   const job=db.prepare('SELECT * FROM jobs WHERE id=? AND attempt=?').get(id,attempt);
   if(!job)throw Error('尝试编号已变化。');
   const json=snapshot(finalizeScientificReceipt(receipt,job.manifest));
   if(stopDecision)recordDecision(id,attempt,'stop',stopDecision);
   let repair=false;
   if(verifiedFailure&&status==='failed'&&job.attempt_kind==='verify'&&job.repair_requested&&job.authorized_at){
    try{assertAllowed(job.project,job.direction_scope);checkBinding(job,registry.get(job.capability));repair=true;}catch{/* The changed contract needs a new grant. */}
   }
   db.prepare('INSERT INTO attempts(job,number,started_at,finished_at,status,kind,receipt,repair_requested,repair_attempt,dependency_receipts,result_overview) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
     .run(id,attempt,startedAt,at,status,job.attempt_kind,json,job.repair_requested,repair?attempt+1:null,job.dependency_receipts,
      JSON.stringify(receipt.result??null).length>1600?JSON.stringify(resultOverview(receipt.result)):null);
   if(repair)enqueue(id,'execute',false);
   else db.prepare('UPDATE jobs SET status=?,updated_at=? WHERE id=?').run(status,at,id);
   return job.project;
  });
  for(const listener of attemptListeners){try{listener({projectId,id,attempt});}catch{/* Delivery cannot change job execution. */}}
 }
 try{
  try{lease.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');}
  catch(error){if([5,6].includes(error.errcode))fail('project_busy','此数据目录的本机作业调度器已经启动。');throw error;}
  db=new DatabaseSync(join(home,'host-jobs.sqlite'));
  migrateSchema(db,'本机作业库',schema);
  db.exec("PRAGMA journal_mode=WAL; UPDATE job_receipt_reviews SET status='interrupted' WHERE status='reading'");
  for(const old of db.prepare("SELECT id,project,direction_scope,attempt,status,started_at FROM jobs WHERE status IN ('running','stopping')").all()){
   const direction=directionFor(old.project);
   const decision=old.status==='running'&&!directionAllowsWork(direction,old.direction_scope)?directionStop(direction):null;
   const status=old.status==='stopping'||decision?'stopped':'interrupted';
   finish(old.id,old.attempt,status,{status,reason:status==='stopped'?'宿主退出前已收到停止决定。':'宿主退出，未收到完成回执。请先核对已有产物，再决定是否重试。'},old.started_at,false,decision);
  }
 }catch(error){db?.close();lease.close();throw error;}
 let closing=false,closePromise,scheduled=false;
 const active=new Map(),waiting=new Map();
 function requireOpen(){if(closing)fail('run_incomplete','本机作业服务正在关闭。');}
 function capability(id){
  const adapter=registry.get(id);
  if(!adapter)fail('invalid_request','本机未注册该执行能力。');
  return adapter;
 }
 function row(projectId,id,includeManifest=true){
  if(!validId(projectId)||!validId(id))fail('invalid_request','项目或作业标识无效。');
  const found=db.prepare('SELECT '+cols+(includeManifest?',manifest':'')+' FROM jobs WHERE project=? AND id=?').get(projectId,id);
  if(!found)fail('not_found','该项目没有这张本机作业单。');
  return found;
 }
 // Upstream jobs must already exist with an immutable fingerprint. This also prevents cycles.
 function dependencyStates(project,bindings){
  return bindings.map(binding=>{
   const upstream=db.prepare('SELECT status,attempt,fingerprint,capability FROM jobs WHERE project=? AND id=?').get(project,binding.id);
   if(!upstream||upstream.fingerprint!==binding.fingerprint||upstream.capability!==binding.capability)
    fail('stale_project','前置作业与本项目登记的规格不一致。');
   const {status,attempt}=upstream;
   const finished=attempt>0&&(status==='succeeded'||retryable.has(status));
   return {...binding,status,attempt,receiptRef:finished?receiptRef(project,binding.id,attempt):null};
  });
 }
 function view(record,compact=false){
  const {id,project:projectId,attempt}=record;
  const drafts=!compact&&record.capability==='python.experiment'&&db.prepare('SELECT ref FROM scientific_draft_jobs WHERE project=? AND job=? ORDER BY ref').all(projectId,id);
  const dependencies=dependencyStates(projectId,parse(record.dependencies));
  const decision=record.grant_source==='director'&&db.prepare("SELECT decision FROM job_decisions WHERE job=? AND action IN ('run','resume') ORDER BY attempt LIMIT 1").get(id);
  const decisions=compact?undefined:db.prepare('SELECT attempt,action,decision FROM job_decisions WHERE job=? ORDER BY rowid').all(id)
   .map(({attempt,action,decision})=>({attempt,action,...parse(decision)}));
  const waiting=record.status==='queued'&&dependencies.some(item=>item.status!=='succeeded');
  const latest=!compact&&attempt&&db.prepare('SELECT receipt FROM attempts WHERE job=? AND number=?').get(id,attempt);
  return {id,projectId,capability:record.capability,directionScope:record.direction_scope,version:record.adapter_version,role:record.requester,owner:record.owner,
   title:record.title,fingerprint:record.fingerprint,status:waiting?'waiting_dependency':record.status,attempt,dependencies,dependencyReceiptRefs:parse(record.dependency_receipts),kind:record.attempt_kind,resourceClaims:parse(record.resource_claims),
   ...(record.manifest!==undefined?{manifest:JSON.parse(record.manifest)}:{}),
   ...(record.attempt_kind==='verify'?{repairOnFailure:Boolean(record.repair_requested)}:{}),
   authorization:record.authorized_at?{source:record.grant_source,at:record.authorized_at,fingerprint:record.fingerprint,...(decision?{decision:parse(decision.decision)}:{})}:null,
   ...(decisions?.length?{decisions}:{}),...(drafts?.length?{draftRefs:drafts.map(d=>d.ref)}:{}),
   ...(record.readingCursor?{readingCursor:record.readingCursor}:{}),...(record.failureReason?{failureReason:publicText(record.failureReason)}:{}),progress:parse(record.progress),...(compact?{}:{receipt:latest?JSON.parse(latest.receipt):null}),
   receiptRef:attempt>0&&(retryable.has(record.status)||record.status==='succeeded')?receiptRef(projectId,id,attempt):null,
   createdAt:record.created_at,updatedAt:record.updated_at};
 }
 function get(projectId,id){return view(row(projectId,id));}
 function list(projectId){
  if(!validId(projectId))fail('invalid_request','项目标识无效。');
  const bindings=db.prepare(`SELECT s.job,s.ref,s.approved_attempt AS attempt,a.status FROM scientific_draft_jobs s
    JOIN jobs j ON j.id=s.job AND j.project=s.project LEFT JOIN attempts a ON a.job=s.job AND a.number=s.approved_attempt
    WHERE s.project=? ORDER BY s.job,s.ref`).all(projectId);
  const byJob=new Map();
  for(const row of bindings){
   if(!byJob.has(row.job))byJob.set(row.job,[]);
   byJob.get(row.job).push({draftRef:row.ref,attempt:row.attempt,status:row.status,receiptRef:row.status?receiptRef(projectId,row.job,row.attempt):null});
  }
  return db.prepare(`SELECT ${cols},coalesce((SELECT group_concat(attempt||':'||status,',' ORDER BY attempt,operation) FROM job_receipt_reviews WHERE job=jobs.id),'')||':'||(SELECT count(*) FROM scientific_draft_jobs WHERE job=jobs.id AND approved_attempt IS NOT NULL) AS readingCursor,
   CASE WHEN status IN ('failed','interrupted') THEN (SELECT substr(json_extract(a.receipt,'$.reason'),1,480) FROM attempts a WHERE a.job=jobs.id AND a.number=jobs.attempt) END AS failureReason
   FROM jobs WHERE project=? ORDER BY rowid DESC`).all(projectId).map(record=>{
    const item=view(record,true);
    if(byJob.has(item.id))item.draftAttempts=byJob.get(item.id);
    return item;
   });
 }
 // Index immutable measurements only. A shared execution can answer several
 // commissioned questions. Unapproved drafts never inherit its result.
 function *experimentAttempts(projectId,id){
  const filter=projectId===undefined?'':id===undefined?'AND j.project=?':'AND j.project=? AND j.id=?';
  const params=projectId===undefined?[]:id===undefined?[projectId]:[projectId,id];
  // No receipt JSON or manifest is needed to page through the directory.
  // Insertion order lets SQLite stop as soon as the requested page is full.
  const rows=db.prepare(`SELECT j.project,j.id,j.title,a.number AS attempt,a.status,a.finished_at AS finishedAt,s.ref AS draftRef
    FROM attempts a JOIN jobs j ON j.id=a.job
    LEFT JOIN scientific_draft_jobs s ON s.project=j.project AND s.job=a.job AND s.approved_attempt=a.number
    WHERE j.owner='experiment' ${filter} ORDER BY a.rowid DESC,s.ref`);
  for(const row of rows.iterate(...params))
   yield {...row,receiptRef:receiptRef(row.project,row.id,row.attempt)};
 }
 function readReceipt(projectId,id,attempt){
  const job=row(projectId,id,false);
  if(!Number.isSafeInteger(attempt)||attempt<1)fail('invalid_request','需要有效的作业尝试编号。');
  const item=db.prepare(`SELECT a.*,j.capability,${scientificFactColumns} FROM attempts a JOIN jobs j ON j.id=a.job WHERE a.job=? AND a.number=?`).get(id,attempt);
  if(!item)fail('not_found','该次办理尚无终态回执。');
  const decisions=db.prepare('SELECT action,decision FROM job_decisions WHERE job=? AND attempt=? ORDER BY rowid').all(id,attempt)
   .map(({action,decision})=>({action,...parse(decision)}));
  return {projectId,id,title:job.title,...scientificFacts(item),...(decisions.length?{decisions}:{}),capability:job.capability,directionScope:job.direction_scope,role:job.requester,owner:job.owner,fingerprint:job.fingerprint,attempt,
   ...(item.kind==='verify'?{repairOnFailure:Boolean(item.repair_requested),repairAttempt:item.repair_attempt}:{}),
   dependencyReceiptRefs:parse(item.dependency_receipts),startedAt:item.started_at,finishedAt:item.finished_at,status:item.status,kind:item.kind,receiptRef:receiptRef(projectId,id,attempt),receipt:JSON.parse(item.receipt)};
 }
 // A terminal attempt is immutable. The chat can re-read these compact deliveries without starting a job.
 function conversationReceipts(projectId,id=null,attempt=null){
  if(!validId(projectId))fail('invalid_request','项目标识无效。');
  return db.prepare(`WITH original AS (
    SELECT a.job,a.number,(SELECT d.decision FROM job_decisions d WHERE d.job=a.job AND d.attempt=a.number
     AND d.action IN ('run','retry','resume','verify','repair') ORDER BY d.rowid DESC LIMIT 1) AS decision
    FROM attempts a JOIN jobs j ON j.id=a.job WHERE j.project=? AND (? IS NULL OR a.job=?)
   ), deliveries AS (
    SELECT o.job,o.number,coalesce((SELECT s.decision FROM scientific_draft_jobs s WHERE
      s.job=o.job AND s.approved_attempt=o.number AND json_extract(s.decision,'$.recovered')=1
      AND json_extract(s.decision,'$.draftOperation') IS NOT NULL
      AND json_extract(s.decision,'$.operation')=json_extract(o.decision,'$.operation')),o.decision) AS decision,0 AS reused FROM original o
    UNION ALL SELECT s.job,s.approved_attempt,s.decision,1 FROM scientific_draft_jobs s JOIN original o
    ON s.job=o.job AND s.approved_attempt=o.number WHERE json_extract(s.decision,'$.operation') IS NOT json_extract(o.decision,'$.operation')
    GROUP BY s.job,s.approved_attempt,json_extract(s.decision,'$.operation')
   ) SELECT j.id,j.title,j.owner,j.capability,j.grant_source,a.number,a.status,a.kind,a.started_at,a.finished_at,t.queued_at,t.dependency_ready_at,dt.first_visible_at,dt.review_started_at,dt.review_finished_at,r.status AS reviewState,r.interpretation,r.scope AS reviewScope,${scientificFactColumns},
   substr(json_extract(a.receipt,'$.reason'),1,480) AS reason,
   json_extract(a.receipt,'$.torch.smokeDevice') AS device,
   json_extract(a.receipt,'$.torch.smokeValue') AS probe,
   json_extract(a.receipt,'$.pythonVersion') AS python,
   json_array_length(a.receipt,'$.artifacts') AS fileCount,
   a.result_overview AS resultOverview, CASE WHEN a.result_overview IS NULL THEN a.receipt -> '$.result' END AS result,
   (SELECT json_group_array(name) FROM (SELECT json_extract(value,'$.name') AS name FROM json_each(a.receipt,'$.artifacts') WHERE type='object' LIMIT 16)) AS artifacts,
   delivery.decision
   FROM jobs j JOIN attempts a ON a.job=j.id JOIN deliveries delivery ON delivery.job=a.job AND delivery.number=a.number
   LEFT JOIN job_attempt_timing t ON t.job=a.job AND t.attempt=a.number
   LEFT JOIN receipt_delivery_timing dt ON dt.job=t.job AND dt.attempt=t.attempt AND dt.operation=coalesce(json_extract(delivery.decision,'$.operation'),'')
   LEFT JOIN job_receipt_reviews r ON r.job=a.job AND r.attempt=a.number AND r.operation=coalesce(json_extract(delivery.decision,'$.operation'),'')
   WHERE j.project=? AND (? IS NULL OR j.id=?) AND (? IS NULL OR a.number=?) ORDER BY a.finished_at,j.id,a.number,delivery.reused`).all(projectId,id,id,projectId,id,id,attempt,attempt).map(row=>{
    const decision=parse(row.decision),facts=scientificFacts(row),values=[];
    function collect(obj,prefix='',depth=0){
     if(Array.isArray(obj)||obj===null||obj===undefined||depth>3||values.length>=5)return;
     if(typeof obj==='object'){
      for(const [key,value] of Object.entries(obj)){
       if(values.length>=5)break;
       if(!prefix&&facts.delivery&&['generatedFileCount','generatedFiles'].includes(key))continue;
       if(!/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(key)||/passw(?:or)?d|pwd|secret|token|credential|private|auth|cookie|session|api.?key|access.?key|user.?key|connection.?string|environ|^env$/i.test(key))continue;
       collect(value,prefix?prefix+'.'+key:key,depth+1);
      }
     }else if(typeof obj==='boolean'||Number.isFinite(obj)){
      values.push({name:activityExcerpt(prefix||'result',undefined,80),value:obj});
     }
    }
    const result=parse(row.result);
    const overview=row.resultOverview?JSON.parse(row.resultOverview):resultOverview(result);
    if(!row.resultOverview&&row.result?.length>1600)
     db.prepare('UPDATE attempts SET result_overview=? WHERE job=? AND number=? AND result_overview IS NULL').run(JSON.stringify(overview),row.id,row.number);
    const artifactNames=JSON.parse(row.artifacts).filter(name=>typeof name==='string').map(name=>activityExcerpt(name,null,100));
    if(row.status==='succeeded'){
     if(row.resultOverview||row.result?.length>1600){
      for(const {path,value} of overview.observations){
       if(facts.delivery&&['generatedFileCount','generatedFiles'].includes(path))continue;
       if(values.length>=5)break;
       values.push({name:path,value});
      }
     }else collect(result);
     if(typeof row.python==='string'&&/^\d+(?:\.\d+){1,3}(?:[a-z]+\d+)?$/i.test(row.python))values.push({name:'Python',value:publicText(row.python)});
     if(typeof row.device==='string'&&/^(?:cpu|cuda|mps|xpu|rocm)(?::\d+)?$/i.test(row.device))values.push({name:'张量自检设备',value:publicText(row.device)});
     if(typeof row.probe==='number')values.push({name:'张量自检结果',value:row.probe});
    }
    return {projectId,id:row.id,title:row.title,owner:row.owner,capability:row.capability,attempt:row.number,status:row.status,
     canReview:reviewableReceipt({owner:row.owner,status:row.status,draftRef:decision?.draftRef}),
     finishedAt:row.finished_at,timing:attemptTiming(row),receiptRef:receiptRef(projectId,row.id,row.number),
     ...(artifactNames.length?{artifactNames}:{}),...(overview.issues.length||overview.series.length?{resultOverview:overview}:{}),
     fileCount:facts.delivery?(facts.delivery.publishedCount??0):(row.fileCount||0),values,...facts,
     source:decision?.actor||(row.kind==='verify'?'existing_grant':row.number===1?row.grant_source:'unrecorded'),...(row.reviewState?{reviewState:row.reviewState}:{}),...(row.interpretation?{interpretation:row.interpretation,interpretationScope:row.reviewScope}:{}),...(decision?.operation?{operation:decision.operation}:{}),
     ...(decision?.draftRef?{draftRef:decision.draftRef}:{}),...(decision?.sourceTurn?{sourceTurn:decision.sourceTurn}:{}),...(decision?.decidedInTurn?{decidedInTurn:decision.decidedInTurn}:{}),
     ...(row.reason?{reason:publicText(row.reason)}:{})};
   });
 }
 function confirmReceiptVisible({projectId,id,attempt,operation}){
  requireOpen();
  if(!validId(id)||!validId(operation)||!Number.isSafeInteger(attempt)||attempt<1)fail('invalid_request','需要原操作、作业和尝试编号。');
  const receipt=conversationReceipts(projectId,id,attempt).find(item=>item.operation===operation);
  if(!receipt||receipt.operation!==operation)fail('not_found','原委托没有此回执。');
  if(!receipt.timing.queuedAt)fail('invalid_request','此次办理早于展示计时，首次可见时间未知。');
  db.prepare(`INSERT INTO receipt_delivery_timing(job,attempt,operation,first_visible_at) VALUES(?,?,?,?)
    ON CONFLICT(job,attempt,operation) DO UPDATE SET first_visible_at=excluded.first_visible_at WHERE first_visible_at IS NULL`).run(id,attempt,operation,now());
  return {firstVisibleAt:db.prepare('SELECT first_visible_at FROM receipt_delivery_timing WHERE job=? AND attempt=? AND operation=?').get(id,attempt,operation).first_visible_at};
 }
 // Claim before contacting the model. Reopening a browser or service never spends the same reading budget twice.
 async function reviewConversationReceipt({projectId,id,attempt,operation,retry=false},read,canPublish){
  requireOpen();
  if(!validId(id)||!Number.isSafeInteger(attempt)||attempt<1||!validId(operation))
   fail('invalid_request','需要作业编号、尝试号和原对话操作编号。');
  const receipt=conversationReceipts(projectId,id,attempt).find(item=>item.operation===operation);
  if(!receipt||receipt.operation!==operation)fail('not_found','本次回执与原对话不匹配。');
  if(!reviewableReceipt(receipt))fail('invalid_request','只可解读实验结果及科研委托中失败或中断的回执。');
  const claim=transaction(()=>{
   const claimed=db.prepare("INSERT INTO job_receipt_reviews(job,attempt,operation,status) VALUES(?,?,?,'reading') ON CONFLICT(job,attempt,operation) DO UPDATE SET status='reading' WHERE ? AND status IN ('unavailable','interrupted')").run(id,attempt,operation,retry===true?1:0);
   if(claimed.changes)db.prepare(`INSERT INTO receipt_delivery_timing(job,attempt,operation,review_started_at) VALUES(?,?,?,?)
     ON CONFLICT(job,attempt,operation) DO UPDATE SET review_started_at=excluded.review_started_at,review_finished_at=NULL`).run(id,attempt,operation,now());
   return claimed;
  });
  if(claim.changes){
   let interpretation;
   try{interpretation=await read(receipt);}catch{/* Execution facts remain available when a model cannot interpret them. */}
   if(!closing)transaction(()=>{
    if(interpretation&&canPublish&&!canPublish())interpretation=null;
    const ownerReport=['mandate_report','mandate_review'].includes(interpretation?.scope);
    const text=ownerReport?interpretation.text:interpretation;
    db.prepare('UPDATE job_receipt_reviews SET status=?,interpretation=?,scope=? WHERE job=? AND attempt=? AND operation=?')
     .run(text?'reviewed':'unavailable',text||null,ownerReport?interpretation.scope:'receipt_fields',id,attempt,operation);
    db.prepare('UPDATE receipt_delivery_timing SET review_finished_at=? WHERE job=? AND attempt=? AND operation=?').run(now(),id,attempt,operation);
   });
  }
  requireOpen();
  return conversationReceipts(projectId,id,attempt).find(item=>item.operation===operation);
 }
 function changed(projectId,id){
  const pending=waiting.get(id);
  if(pending){
   const job=get(projectId,id);
   if(job.attempt>pending.attempt||job.attempt===pending.attempt&&job.receiptRef){
    waiting.delete(id);pending.resolve({...job,...readReceipt(projectId,id,pending.attempt)});
   }
  }
  if(!onChange)return;
  // Observers are projections; failure must not rerun a completed side effect.
  try{Promise.resolve(onChange(get(projectId,id))).catch(()=>{});}catch{}
 }
 function schedule(){
  if(closing||scheduled)return;
  scheduled=true;setImmediate(()=>{scheduled=false;if(!closing)drain();});
 }
 function runnable(){
  const reserved=new Map();
  const reserve=claims=>{for(const {key,mode} of claims)if(reserved.get(key)!=='exclusive')reserved.set(key,mode);};
  for(const entry of active.values())reserve(entry.claims);
  const projectDirections=new Map();
  for(const job of db.prepare("SELECT id,project,capability,direction_scope,attempt,resource_claims,dependencies FROM jobs WHERE status='queued' ORDER BY queue_sequence,rowid").all()){
   if(!projectDirections.has(job.project))projectDirections.set(job.project,directionFor(job.project));
   const direction=projectDirections.get(job.project);
   if(!directionAllowsWork(direction,job.direction_scope)){
    stop({projectId:job.project,id:job.id},directionStop(direction));
    continue;
   }
   if(job.direction_scope!==registry.get(job.capability)?.contract.directionScope){
    finish(job.id,job.attempt,'failed',{status:'failed',reason:scopeMismatch},null);
    changed(job.project,job.id);continue;
   }
   const dependencies=dependencyStates(job.project,parse(job.dependencies));
   // Waiting for an upstream job takes neither a worker slot nor a place in the resource lock queue.
   if(dependencies.some(item=>item.status!=='succeeded'))continue;
   const claims=parse(job.resource_claims);
   const conflict=claims.some(({key,mode})=>reserved.has(key)&&(mode==='exclusive'||reserved.get(key)==='exclusive'));
   if(!conflict)return {job:db.prepare('SELECT * FROM jobs WHERE id=?').get(job.id),dependencies};
   // A queued writer takes its place ahead of newer readers of the same resource.
   reserve(claims);
  }
  return null;
 }
 function drain(){
  while(active.size<concurrency&&!closing){
   const candidate=runnable();
   if(!candidate)return;
   const {job:next,dependencies}=candidate;
   const startedAt=now(),controller=new AbortController();
   transaction(()=>{
    db.prepare("UPDATE jobs SET status='running',updated_at=?,started_at=?,dependency_receipts=? WHERE id=?").run(startedAt,startedAt,JSON.stringify(dependencies.map(item=>item.receiptRef)),next.id);
    const completions=dependencies.map(d=>db.prepare('SELECT finished_at FROM attempts WHERE job=? AND number=?').get(d.id,d.attempt)?.finished_at);
    if(completions.every(Boolean))db.prepare('UPDATE job_attempt_timing SET dependency_ready_at=max(queued_at,?) WHERE job=? AND attempt=?')
     .run(completions.sort().at(-1)||'',next.id,next.attempt);
   });
   const record={controller,done:null,stopState:null,claims:parse(next.resource_claims)};
   active.set(next.id,record);
   record.done=Promise.resolve().then(async()=>{
    const adapter=registry.get(next.capability);
    let status,receipt,verifiedFailure=false;
    try{
     controller.signal.throwIfAborted();
     checkBinding(next,adapter);
     const verifying=next.attempt_kind==='verify';
     if(verifying&&!adapter.recheck)throw Error('当前适配器不具备原件复核能力。');
     const prior=verifying&&db.prepare("SELECT receipt,status FROM attempts WHERE job=? ORDER BY (status='succeeded') DESC, number DESC LIMIT 1").get(next.id);
     const priorReceipt=prior?.status==='succeeded'?prior.receipt:(next.prior_receipt??prior?.receipt);
     const perform=verifying?adapter.recheck:adapter.execute;
     receipt=await perform({home,projectId:next.project,jobId:next.id,attempt:next.attempt,
      dependencies:dependencies.map(({id,attempt})=>readReceipt(next.project,id,attempt)),
      ...(verifying?{receipt:priorReceipt?JSON.parse(priorReceipt):null}:{}),
      manifest:JSON.parse(next.manifest),signal:controller.signal,onProgress:event=>{
       if(controller.signal.aborted||active.get(next.id)!==record)return;
       const message=publicText(event?.message);
       if(!message)return;
       const progress={stage:publicText(event.stage)||'working',message,at:now()};
       db.prepare('UPDATE jobs SET progress=?,updated_at=? WHERE id=?').run(JSON.stringify(progress),progress.at,next.id);
       changed(next.project,next.id);
      }});
     snapshot(receipt);
     status=receipt.status===undefined?'succeeded':outcomes.get(receipt.status);
     if(!status)throw Error('适配器尚未交付终态回执。');
     verifiedFailure=verifying&&status==='failed';
    }catch(error){status='failed';receipt={status,reason:publicText(error?.message)||'执行端未交回可用结果。'};}
    if(controller.signal.aborted){
     status=record.stopState;
     receipt={status,reason:status==='interrupted'?'宿主关闭，作业已中断。':'已停止本次作业。'};
    }
    finish(next.id,next.attempt,status,receipt,startedAt,verifiedFailure);
   }).finally(()=>{
    active.delete(next.id);changed(next.project,next.id);schedule();
   });
   changed(next.project,next.id);
  }
 }
 function resourceClaims(projectId,adapter,manifest){
  const claims=adapter.resourceClaims?.({projectId,manifest})??[];
  const byKey=new Map();
  for(const {key,mode} of claims){
   if(typeof key!=='string'||!key.length||!['exclusive','shared'].includes(mode))throw Error('适配器的资源占用声明无效。');
   if(byKey.get(key)!=='exclusive')byKey.set(key,mode);
  }
  return [...byKey.keys()].sort().map(key=>({key,mode:byKey.get(key)}));
 }
 function dependenciesFor(projectId,adapter,manifest){
  const bindings=adapter.dependencies?.({projectId,manifest})??[];
  if(!Array.isArray(bindings))fail('invalid_request','前置作业须以清单声明。');
  const result=[],seen=new Set();
  for(const {id,fingerprint,capability} of bindings){
   if(!validId(id)||seen.has(id)||!identifier(capability)||typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint))
    fail('invalid_request','前置作业或规格指纹无效。');
   result.push({id,capability,fingerprint});seen.add(id);
  }
  return result.sort((a,b)=>a.id.localeCompare(b.id,'en'));
 }
 function fingerprintFor(project,adapter,frozen,claims,dependencies,directionScope){
  const scope=[project,adapter.id,adapter.version,adapter.owner,frozen];
  if(claims.length)scope.push(claims);
  if(dependencies.length)scope.push({dependencies});
  if(directionScope)scope.push({directionScope});
  return digest(canonical(scope));
 }
 // Revalidate the registered contract after a binary change, including queued grants recovered from disk.
 function checkBinding(job,adapter){
  if(!adapter||adapter.version!==job.adapter_version||adapter.owner!==job.owner||!adapter.requesters.includes(job.requester))
   fail('stale_project','作业适配器版本或权限已变，请重新拟单。');
  if(job.direction_scope!==adapter.contract.directionScope)
   fail('stale_project',scopeMismatch);
  const normalized=adapter.normalize(JSON.parse(job.manifest));
  const dependencies=dependenciesFor(job.project,adapter,normalized);
  const identity=[job.project,adapter,normalized,resourceClaims(job.project,adapter,normalized),dependencies];
  if(canonical(dependencies)!==canonical(parse(job.dependencies))||
     (fingerprintFor(...identity,job.direction_scope)!==job.fingerprint&&fingerprintFor(...identity)!==job.fingerprint))
   fail('stale_project','当前执行器对该规格的解释已变化，请重新拟单。');
  if(job.grant_source==='existing_grant'&&adapter.priorGrant?.({projectId:job.project,manifest:normalized})?.at!==job.authorized_at)
   fail('forbidden','原项目的环境授权已经失效。');
 }
 // A former host could reuse a completed job while recording only its first
 // decision. Require both independent records and exactly one possible attempt.
 // Neither a bare request nor a later retry conveys authorization here.
 function recoverDraftDelivery(projectId,{ref,origin,data}){
  if(origin?.projectId!==projectId||origin.workType!=='scientific_draft'||!data.jobId)return;
  const {operation,turn}=origin.task||{};
  if(!validId(operation)||!/^Q[1-9]\d*$/.test(turn))return;
  if(data.stage!=='approved'){
   // Before foreground re-review recorded draftRef, a resumed goal could
   // issue the first grant after the old review was invalidated. Require
   // one exclusive request and the same goal and direction in a later grant.
   const goal=origin.goalSource;
   if(!goal?.id||!goal.directionOperation||!Number.isInteger(goal.generation)||!data.fingerprint||
     !['blocked','reviewing'].includes(data.stage)||!['interrupted','failed','blocked'].includes(data.status))return;
   const prior=db.prepare(`SELECT d.decision FROM scientific_draft_jobs s
     JOIN jobs j ON j.id=s.job AND j.project=s.project JOIN job_requests r ON r.job=j.id
     JOIN job_decisions d ON d.job=j.id AND d.action='run' AND d.attempt=1
     WHERE s.project=? AND s.ref=? AND s.job=? AND s.exclusive=1 AND s.approved_attempt IS NULL AND s.decision IS NULL
     AND j.fingerprint=? AND j.attempt=1 AND j.capability='python.experiment' AND j.owner='experiment'
     AND r.operation=? AND r.turn=?`).get(projectId,ref,data.jobId,data.fingerprint,operation,turn);
   if(!prior)return;
   const decision=parse(prior.decision),next=decision.goalSource;
   if(decision.actor!=='director'||decision.draftRef||!validId(decision.operation)||decision.operation===operation||
     next?.id!==goal.id||next.directionOperation!==goal.directionOperation||!Number.isInteger(next.generation)||
     next.generation<=goal.generation||!(Date.parse(decision.at)>=Date.parse(data.finishedAt)))return;
   bindDraftAttempt({project:projectId,id:data.jobId},1,{...decision,draftRef:ref,draftOperation:operation,draftTurn:turn,recovered:true});
   return;
  }
  const delivery={actor:'director',operation,sourceTurn:turn,decidedInTurn:turn,draftRef:ref,recovered:true};
  if(data.reviewedAt)delivery.at=data.reviewedAt;
  db.prepare(`UPDATE scientific_draft_jobs SET approved_attempt=1,decision=?
   WHERE project=? AND ref=? AND job=? AND approved_attempt IS NULL AND decision IS NULL
    AND EXISTS (SELECT 1 FROM jobs j JOIN job_requests r ON r.job=j.id
     WHERE j.id=scientific_draft_jobs.job AND j.project=scientific_draft_jobs.project AND j.attempt=1
      AND j.capability='python.experiment' AND j.owner='experiment' AND r.operation=? AND r.turn=?)`)
   .run(snapshot(delivery),projectId,ref,data.jobId,operation,turn);
 }
 function draftApproval(projectId,ref){
  const entry=db.prepare(`SELECT s.job,s.approved_attempt,s.decision,j.fingerprint FROM scientific_draft_jobs s
   JOIN jobs j ON j.id=s.job AND j.project=s.project WHERE s.project=? AND s.ref=? AND s.decision IS NOT NULL`).get(projectId,ref);
  if(entry)return {...parse(entry.decision),id:entry.job,attempt:entry.approved_attempt,fingerprint:entry.fingerprint};
 }
 // Run inside the same transaction as the grant. Existing deliveries are
 // immutable, even if the identical program was retried on another order.
 function bindDraftAttempt(job,attempt,decision){
  if(!decision?.draftRef)return;
  const bound=draftApproval(job.project,decision.draftRef);
  if(bound?.id===job.id&&bound.attempt===attempt&&bound.operation===decision.operation)return;
  const result=db.prepare(`UPDATE scientific_draft_jobs SET approved_attempt=?,decision=?
   WHERE project=? AND ref=? AND job=? AND approved_attempt IS NULL AND decision IS NULL
   AND (? IS NULL OR EXISTS (SELECT 1 FROM job_requests WHERE job=? AND operation=? AND turn=?))`)
   .run(attempt,snapshot(decision),job.project,decision.draftRef,job.id,decision.draftOperation??null,job.id,decision.draftOperation??null,decision.draftTurn??null);
  if(!result.changes)fail('stale_project','审阅记录与拟单作业绑定不符。');
 }
 // A shared manifest can have later attempts commissioned by other mandates.
 function receiptForDraft(projectId,ref,legacyApprovedJobId=null){
  const item=db.prepare(`SELECT a.job AS id,a.number AS attempt,a.status FROM scientific_draft_jobs s
   JOIN jobs j ON j.id=s.job JOIN attempts a ON a.job=s.job
   AND a.number=coalesce(s.approved_attempt,CASE WHEN j.id=? AND j.attempt=1 THEN 1 END)
   WHERE s.project=? AND s.ref=?`).get(legacyApprovedJobId,projectId,ref);
  return item?{...item,receiptRef:receiptRef(projectId,item.id,item.attempt)}:null;
 }
 function jobForDraft(projectId,ref){
  const entry=db.prepare('SELECT job FROM scientific_draft_jobs WHERE project=? AND ref=?').get(projectId,ref);
  return entry?get(projectId,entry.job):null;
 }
 // Rejecting one draft must not withdraw an identical manifest also requested by another caller.
 function withdrawScientificDraft(projectId,ref,decision){
  const entry=db.prepare('SELECT job,exclusive FROM scientific_draft_jobs WHERE project=? AND ref=?').get(projectId,ref);
  if(!entry)return;
  const job=get(projectId,entry.job);
  if(entry.exclusive&&job.status==='awaiting_approval')return stop({projectId,id:job.id,expectedAttempt:0},decision);
  return job;
 }
 function resolveRequest({projectId,role,capability:id,manifest,origin,draftRef},create){
  requireOpen();
  if(!validId(projectId))fail('invalid_request','项目标识无效。');
  if(draftRef!==undefined){
   if(id!=='python.experiment'||role!=='experiment'||!origin||!/^X:delegation\/[a-f0-9]{64}$/.test(draftRef))
    fail('invalid_request','后台科学拟单缺少有效的实验委托。');
   const bound=jobForDraft(projectId,draftRef);
   if(bound)return bound;
  }
  const adapter=capability(id);
  if(!adapter.requesters.includes(role)||id==='python.diagnostic'&&role==='experiment'&&!manifest?.preflight)
   fail('forbidden','此岗位不能申请该能力。');
  const frozen=snapshot(adapter.normalize(structuredClone(manifest)));
  const normalized=JSON.parse(frozen),claims=resourceClaims(projectId,adapter,normalized);
  const dependencies=dependenciesFor(projectId,adapter,normalized);
  dependencyStates(projectId,dependencies);
  const scope=adapter.contract.directionScope,identity=[projectId,adapter,normalized,claims,dependencies];
  const fingerprint=fingerprintFor(...identity,scope);
  // Existing jobs keep their immutable references. Their recorded scope must still match.
  const find=db.prepare('SELECT id FROM jobs WHERE project=? AND fingerprint=? AND direction_scope=?');
  const previous=find.get(projectId,fingerprint,scope)??find.get(projectId,fingerprintFor(...identity),scope);
  function remember(jobId,isNew=false){
   if(!isNew)db.prepare('UPDATE scientific_draft_jobs SET exclusive=0 WHERE job=? AND exclusive=1').run(jobId);
   if(draftRef)db.prepare('INSERT INTO scientific_draft_jobs(project,ref,job,exclusive) VALUES(?,?,?,?)').run(projectId,draftRef,jobId,isNew?1:0);
   if(origin){
    if(!validId(origin.operation)||!/^Q[1-9]\d*$/.test(origin.turn))fail('invalid_request','作业缺少有效的对话归属。');
    db.prepare('INSERT OR IGNORE INTO job_requests(job,operation,turn) VALUES(?,?,?)').run(jobId,origin.operation,origin.turn);
   }
  }
  if(previous){if(create)transaction(()=>remember(previous.id));return get(projectId,previous.id);}
  if(!create)return null;
  if(id==='python.diagnostic'&&normalized.preflight){
   const match=matchingPreflight(db,projectId,normalized);
   if(match&&row(projectId,match,false).direction_scope===scope){
    transaction(()=>remember(match));
    return {...get(projectId,match),reusedCheck:true};
   }
  }
  if(directionFor(projectId)?.mode==='paused')fail('forbidden','项目已暂停，不能新增待执行工单。');
  const jobId=randomUUID(),at=now();
  const title=publicText(normalized.title||normalized.purpose)||adapter.title;
  transaction(()=>{
   db.prepare("INSERT INTO jobs(id,project,capability,direction_scope,adapter_version,requester,owner,title,manifest,fingerprint,resource_claims,dependencies,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'awaiting_approval',?,?)")
    .run(jobId,projectId,id,scope,adapter.version,role,adapter.owner,title,frozen,fingerprint,JSON.stringify(claims),JSON.stringify(dependencies),at,at);
   remember(jobId,true);
  });
  changed(projectId,jobId);
  return get(projectId,jobId);
 }
 function findPreflights(projectId,query){return findPreflightChecks(db,projectId,query);}
 function request(spec){return resolveRequest(spec,true);}
 function findRequest(spec){return resolveRequest(spec,false);}
 function verifyTicket({projectId,id,fingerprint}){
  requireOpen();
  const job=row(projectId,id);
  if(typeof fingerprint!=='string'||job.fingerprint!==fingerprint)fail('stale_project','此授权与当前作业规格不符。');
  checkBinding(job,registry.get(job.capability));
  return job;
 }
 function enqueue(id,kind,repairOnFailure){
  const job=db.prepare('SELECT project,direction_scope FROM jobs WHERE id=?').get(id);
  assertAllowed(job.project,job.direction_scope);
  const at=now();
  db.prepare("UPDATE jobs SET status='queued',queue_sequence=(SELECT coalesce(max(queue_sequence),0)+1 FROM jobs),attempt=attempt+1,attempt_kind=?,repair_requested=?,started_at=NULL,progress=NULL,dependency_receipts='[]',authorized_at=COALESCE(authorized_at,?),updated_at=? WHERE id=?")
    .run(kind,Number(repairOnFailure),at,at,id);
  db.prepare('INSERT INTO job_attempt_timing(job,attempt,queued_at) SELECT id,attempt,? FROM jobs WHERE id=?').run(at,id);
 }
 function queue(job,kind='execute',repairOnFailure=false){
  transaction(()=>{
   enqueue(job.id,kind,repairOnFailure);
   // An interactive retry has its own authority, even when the initial run was issued by the director.
   recordDecision(job.id,job.attempt+1,kind==='verify'?'verify':job.attempt?'retry':'run',
    {actor:kind==='verify'?'existing_grant':'researcher',at:now()});
  });
  changed(job.project,job.id);schedule();return get(job.project,job.id);
 }
 function environmentOperation(project,operation){
  return db.prepare('SELECT job,attempt FROM environment_operations WHERE project=? AND operation=?').get(project,operation);
 }
 function provisionEnvironment(ticket,operation){
  const job=verifyTicket(ticket);
  if(job.capability!=='python.environment'||!validId(operation))fail('invalid_request','环境操作身份无效。');
  const started=transaction(()=>{
   const old=environmentOperation(job.project,operation);
   if(old){
    if(old.job!==job.id)fail('stale_project','操作号已用于其他环境。');
    return false;
   }
   const start=['awaiting_approval','failed','interrupted'].includes(job.status);
   if(start){
    enqueue(job.id,'execute',false);
    recordDecision(job.id,job.attempt+1,job.attempt?'retry':'run',{actor:'researcher',at:now()});
   }
   db.prepare('INSERT INTO environment_operations VALUES(?,?,?,?)').run(job.project,operation,job.id,job.attempt+Number(start));
   return start;
  });
  if(started){changed(job.project,job.id);schedule();}
  return get(job.project,job.id);
 }
 function approve(ticket){
  const job=verifyTicket(ticket);
  // A repeated approval, even after failure or success, does not authorize another attempt.
  return job.status==='awaiting_approval'?queue(job):view(job);
 }
 function recordDecision(id,attempt,action,decision){
  db.prepare('INSERT INTO job_decisions(job,attempt,action,decision) VALUES(?,?,?,?)').run(id,attempt,action,snapshot(decision));
 }
 function decisionsForOperation(projectId,operation){
  if(!validId(projectId)||typeof operation!=='string'||!operation)return [];
  return db.prepare(`SELECT j.id,d.attempt,d.action,d.decision FROM jobs j JOIN job_decisions d ON j.id=d.job
   WHERE j.project=? AND json_extract(d.decision,'$.operation')=? ORDER BY d.rowid`).all(projectId,operation)
   .map(({id,attempt,action,decision})=>({id,attempt,action,...parse(decision)}));
 }
 // A matching request can point at a shared environment. Only decisions for this conversation
 // bind a specific execution attempt. Later retries and earlier successes keep their own origin.
 function taskJobs(projectId,{turn,operation,sourceHash}){
  const issued=db.prepare(`SELECT j.id FROM jobs j JOIN job_requests r ON r.job=j.id
    WHERE j.project=? AND r.operation=? AND r.turn=?`).all(projectId,operation,turn);
  const actions=db.prepare(`SELECT j.id,d.action,d.attempt,d.decision FROM jobs j JOIN job_decisions d ON d.job=j.id
    WHERE j.project=? AND (json_extract(d.decision,'$.operation')=? OR
     (json_extract(d.decision,'$.sourceTurn')=? AND json_extract(d.decision,'$.sourceHash')=?)) ORDER BY d.rowid`).all(projectId,operation,turn,sourceHash);
  const requested=new Set(issued.map(r=>r.id));
  return [...new Set([...requested,...actions.map(a=>a.id)])].map(id=>{
   const current=view(row(projectId,id,false),true);
   const decisions=actions.filter(a=>a.id===id).map(a=>({action:a.action,attempt:a.attempt,operation:parse(a.decision).operation}));
   const authorized=new Set(decisions.filter(d=>['run','retry','resume'].includes(d.action)).map(d=>d.attempt));
   for(const binding of db.prepare(`SELECT approved_attempt,ref FROM scientific_draft_jobs WHERE project=? AND job=?
     AND (json_extract(decision,'$.operation')=? OR
      (json_extract(decision,'$.draftOperation')=? AND json_extract(decision,'$.draftTurn')=?))`).all(projectId,id,operation,operation,turn)){
    if(!authorized.has(binding.approved_attempt))decisions.push({action:'reuse',attempt:binding.approved_attempt,operation,draftRef:binding.ref});
    authorized.add(binding.approved_attempt);
   }
   const receipts=db.prepare('SELECT number,status FROM attempts WHERE job=? ORDER BY number').all(id)
    .filter(r=>authorized.has(r.number)).map(r=>({attempt:r.number,status:r.status,ref:receiptRef(projectId,id,r.number)}));
   const last=receipts.at(-1);
   const scoped=last&&!authorized.has(current.attempt)?{attempt:last.attempt,status:last.status}:{attempt:current.attempt,status:current.status};
   return {id,owner:current.owner,title:current.title,capability:current.capability,requestedHere:requested.has(id),
    current:scoped,dependencies:current.dependencies.map(d=>d.id),decisions,receipts};
  });
 }
 function approveWithDependencies(ticket,decision){
  requireOpen();
  if(!Array.isArray(ticket.dependencies)||(!ticket.dependencies.length&&!decision))
   fail('invalid_request','联合授权须明确列出已审阅的前置作业。');
  const changedIds=[];
  transaction(()=>{
   const main=verifyTicket(ticket);
   const bindings=new Map(parse(main.dependencies).map(binding=>[binding.id,binding]));
   const checked=new Set();
   let replayed=false;
   function checkAttempt(job,expected){
    if(!Number.isSafeInteger(expected)||expected<0)fail('invalid_request','联合授权需要审阅时的尝试编号。');
    // Replaying the first approval after it started cannot launch another attempt.
    if(job.attempt===expected)return;
    if(expected!==0||!job.authorized_at||job.attempt<1)fail('stale_project','作业已进入另一次办理，请重新核对。');
    replayed=true;
   }
   checkAttempt(main,ticket.expectedAttempt);
   if(decision?.draftRef&&(main.attempt!==ticket.expectedAttempt||decision.draftOperation&&main.status!=='awaiting_approval')&&
      !draftApproval(main.project,decision.draftRef))
    fail('stale_project','审阅时的尝试号已变化，请核对原单。');
   if(decision&&['stopped','stopping'].includes(main.status))fail('forbidden','这份作业已经被叫停，须按新的研究者决定恢复。');
   for(const choice of ticket.dependencies){
    const binding=bindings.get(choice?.id);
    if(!binding||choice.fingerprint!==binding.fingerprint||checked.has(binding.id))
     fail('stale_project','选中的前置作业与当前工单的冻结依赖不符。');
    const dependency=verifyTicket({projectId:main.project,id:binding.id,fingerprint:choice.fingerprint});
    checkAttempt(dependency,choice.expectedAttempt);
    if(decision&&['stopped','stopping'].includes(dependency.status))fail('forbidden','这份依赖已被叫停。');
    checked.add(binding.id);
    if(dependency.status==='awaiting_approval')changedIds.push(binding.id);
   }
   for(const id of bindings.keys()){
    const status=row(main.project,id,false).status;
    if(decision&&['stopped','stopping'].includes(status))fail('forbidden','前置作业已经被叫停。');
    if(!checked.has(id)&&status==='awaiting_approval')
     fail('invalid_request','联合授权须列出每一张仍待授权的前置作业。');
   }
   if(changedIds.length&&!['awaiting_approval','queued'].includes(main.status))
    fail('stale_project','主作业已结束或已开始执行，请核对当前回执。');
   if(main.status==='awaiting_approval')changedIds.push(main.id);
   if(replayed&&changedIds.length)fail('stale_project','部分作业已另行办理，请核对当前状态再联合授权。');
   for(const id of changedIds){
    enqueue(id,'execute',false);
    if(decision){
     db.prepare("UPDATE jobs SET grant_source='director' WHERE id=?").run(id);
     // The dependency is authorized by this decision, but its own receipt
     // cannot be used to deliver the scientific draft.
     const {draftRef,draftOperation,draftTurn,...authority}=decision;
     recordDecision(id,row(main.project,id,false).attempt,'run',id===main.id?decision:authority);
    }
   }
   bindDraftAttempt(main,row(main.project,main.id,false).attempt,decision);
  });
  for(const id of changedIds)changed(ticket.projectId,id);
  if(changedIds.length)schedule();
  return get(ticket.projectId,ticket.id);
 }
 function retry(ticket){
  const job=verifyTicket(ticket);
  // An explicit manual resume is distinct from replaying the original approval.
  if(ticket.expectedAttempt===0&&job.status==='stopped'&&job.attempt===0)return queue(job);
  if(!job.authorized_at||!Number.isSafeInteger(ticket.expectedAttempt)||ticket.expectedAttempt<1)
   fail('invalid_request','重试需要原授权与已结束的尝试编号。');
  if(job.attempt===ticket.expectedAttempt+1)return view(job);
  if(job.attempt!==ticket.expectedAttempt||!retryable.has(job.status))fail('stale_project','作业状态已变化，请读取当前回执。');
  return queue(job);
 }
 function continueByDirector(ticket,decision,action){
  if(!['retry','resume'].includes(action)||!Number.isSafeInteger(ticket.expectedAttempt)||ticket.expectedAttempt<0)
   fail('invalid_request','接续需要已核对的原尝试编号。');
  const job=verifyTicket(ticket),previous=ticket.expectedAttempt;
  if(job.attempt===previous+1&&db.prepare('SELECT 1 FROM job_decisions WHERE job=? AND attempt=? AND action=?').get(job.id,job.attempt,action))return view(job);
  if(job.attempt!==previous)fail('stale_project','作业已进入另一次办理，请先读取回执。');
  if(action==='retry'){
   if(!job.authorized_at||!['failed','interrupted'].includes(job.status))fail('stale_project','仅可接续已核对的失败或中断尝试。');
  }else{
   if(job.status!=='stopped')fail('stale_project','仅可恢复已经停止的作业。');
   const stop=db.prepare("SELECT decision FROM job_decisions WHERE job=? AND attempt=? AND action='stop'").get(job.id,previous);
   const stopped=stop?parse(stop.decision):{},at=Date.parse(stopped.at||job.updated_at);
   const started=Date.parse(decision.sourceStartedAt);
   // Adjacent chat turns can share a millisecond; the later real turn breaks that tie.
   const distinctTurn=Boolean(stopped.operation&&decision.operation!==stopped.operation&&
    Number(decision.sourceTurn?.slice(1))>Number(stopped.decidedInTurn?.slice(1)));
   if(!(started>at||started===at&&distinctTurn))
    fail('forbidden','恢复须引用此工单被叫停之后开始的新研究者发言。');
  }
  for(const binding of dependencyStates(job.project,parse(job.dependencies))){
   if(['stopped','stopping','awaiting_approval'].includes(binding.status))fail('forbidden','须先处理已叫停或待审定的前置作业。');
  }
  transaction(()=>{
   enqueue(job.id,job.attempt_kind,false);
   if(!job.authorized_at)db.prepare("UPDATE jobs SET grant_source='director' WHERE id=?").run(job.id);
   recordDecision(job.id,previous+1,action,decision);
   bindDraftAttempt(job,previous+1,decision);
  });
  changed(job.project,job.id);schedule();return get(job.project,job.id);
 }
 function stop({projectId,id,expectedAttempt},decision){
  requireOpen();
  const job=row(projectId,id);
  if(expectedAttempt!==undefined&&job.attempt!==expectedAttempt&&!isRepairOf(job,expectedAttempt))
   fail('stale_project','该作业已进入另一次办理。');
  const stopDecision={...decision,actor:decision?.actor||'researcher',at:now()};
  if(['awaiting_approval','failed','interrupted','running'].includes(job.status)){
   transaction(()=>{
    recordDecision(id,job.attempt,'stop',stopDecision);
    db.prepare('UPDATE jobs SET status=?,updated_at=? WHERE id=?').run(job.status==='running'?'stopping':'stopped',stopDecision.at,id);
   });
   if(job.status==='running'){
    const record=active.get(id);record.stopState='stopped';record.controller.abort();
   }
  }else if(job.status==='queued'){
   finish(id,job.attempt,'stopped',{status:'stopped',reason:'已取消排队，尚未开始执行。'},null,false,stopDecision);schedule();
  }else return view(job);
  changed(projectId,id);return get(projectId,id);
 }
 function applyDirection(projectId,direction){
  requireOpen();
  if(!readDirection)directions.set(projectId,direction);
  const stopped=[];
  if(!direction||direction.mode==='proceed')return stopped;
  // Keep unapproved drafts for discussion or preparation. A project pause withdraws them too.
  for(const job of db.prepare("SELECT id,direction_scope,status FROM jobs WHERE project=? AND status IN ('awaiting_approval','queued','running')").all(projectId)){
   if(directionAllowsWork(direction,job.direction_scope)||job.status==='awaiting_approval'&&direction.mode!=='paused')continue;
   const result=stop({projectId,id:job.id},directionStop(direction));
   stopped.push({id:job.id,status:result.status,attempt:result.attempt});
  }
  return stopped;
 }
 function isRepairOf(job,attempt){
  return Number.isSafeInteger(attempt)&&job.attempt===attempt+1&&
   Boolean(db.prepare('SELECT 1 FROM attempts WHERE job=? AND number=? AND repair_attempt=?').get(job.id,attempt,job.attempt));
 }
 function queueRecheck({projectId,id,expectedAttempt,repairOnFailure=false}){
  requireOpen();
  const job=row(projectId,id),adapter=capability(job.capability);
  assertAllowed(projectId,job.direction_scope);
  if(typeof repairOnFailure!=='boolean'||expectedAttempt!==undefined&&(!Number.isSafeInteger(expectedAttempt)||expectedAttempt<0))
   fail('invalid_request','复核需要有效的尝试编号与修复意图。');
  if(!adapter.recheck)fail('forbidden','本机未注册原件复核能力。');
  checkBinding(job,adapter);
  if(!job.authorized_at){
   const grant=job.status==='awaiting_approval'&&expectedAttempt===0&&adapter.priorGrant?.({projectId,manifest:JSON.parse(job.manifest)});
   if(!grant||typeof grant.at!=='string'||!Number.isFinite(Date.parse(grant.at)))fail('forbidden','此作业没有可核验的原授权。');
   const original=grant.receipt==null?null:snapshot(grant.receipt);
   transaction(()=>{
    db.prepare("UPDATE jobs SET authorized_at=?,grant_source='existing_grant',prior_receipt=? WHERE id=?").run(grant.at,original,id);
    enqueue(id,'verify',repairOnFailure);
   });
   changed(projectId,id);schedule();return get(projectId,id);
  }
  if(expectedAttempt!==undefined&&isRepairOf(job,expectedAttempt+1))return view(job);
  if(job.attempt_kind==='verify'){
   const joining=['queued','running','stopping'].includes(job.status);
   const repeated=expectedAttempt===job.attempt-1;
   if(repeated||joining&&(expectedAttempt===undefined||expectedAttempt===job.attempt)){
    if(joining&&job.status!=='stopping'&&repairOnFailure&&!job.repair_requested){
     db.prepare('UPDATE jobs SET repair_requested=1,updated_at=? WHERE id=?').run(now(),id);
     changed(projectId,id);
    }
    return get(projectId,id);
   }
  }
  if(!['failed','succeeded'].includes(job.status)||expectedAttempt!==undefined&&job.attempt!==expectedAttempt)
   fail('stale_project','请在作业交付后复核目前的尝试。');
  return queue(job,'verify',repairOnFailure);
 }
 function recheck(ticket){
  const job=queueRecheck(ticket),{id,projectId}=job;
  const attempt=job.kind==='verify'?job.attempt:ticket.expectedAttempt+1;
  if(job.attempt>attempt||job.receiptRef)return Promise.resolve({...job,...readReceipt(projectId,id,attempt)});
  if(!waiting.has(id))waiting.set(id,{attempt,...Promise.withResolvers()});
  return waiting.get(id).promise;
 }
 async function readArtifact({projectId,id,attempt,name}){
  const historical=readReceipt(projectId,id,attempt),job=row(projectId,id,false);
  const adapter=registry.get(job.capability);
  const descriptor=Array.isArray(historical.receipt.artifacts)&&historical.receipt.artifacts.find(item=>item.name===name);
  if(historical.status!=='succeeded'||!adapter?.readArtifact||adapter.version!==job.adapter_version||
    typeof name!=='string'||!descriptor||!Number.isSafeInteger(descriptor.bytes)||descriptor.bytes<0||
    !/^[a-f0-9]{64}$/.test(descriptor.sha256))
   fail('not_found','该次执行未交付可核验的这份产物。');
  const bytes=await adapter.readArtifact({home,projectId,jobId:id,attempt,name,receipt:historical.receipt});
  if(!(bytes instanceof Uint8Array)||bytes.length!==descriptor.bytes||digest(bytes)!==descriptor.sha256)
   fail('run_incomplete','实际产物与原作业回执的大小或指纹不符。');
  return bytes;
 }
 function close(){
  if(closePromise)return closePromise;
  closing=true;
  for(const item of active.values()){
   item.stopState||='interrupted';item.controller.abort();
  }
  closePromise=Promise.allSettled([...active.values()].map(item=>item.done)).then(()=>{
   for(const pending of waiting.values())pending.reject(new WorkbenchError('run_incomplete','宿主停止，排队作业可在下次启动时接续。'));
   waiting.clear();try{db.close();}finally{lease.close();}
  });
  return closePromise;
 }
 function capabilities(role){
  return [...registry.values()].filter(a=>role===undefined||a.requesters.includes(role)||a.owner===role)
   .map(({id,version,title,owner,requesters,contract})=>({id,version,title,owner,requesters:[...requesters],...structuredClone(contract)}));
 }
 // The project direction is committed first. Reconcile a crash between that write and queue cancellation before admission.
 try{
  for(const {project} of db.prepare("SELECT DISTINCT project FROM jobs WHERE status IN ('queued','awaiting_approval')").all())
   applyDirection(project,directionFor(project));
 }catch(error){closing=true;db.close();lease.close();throw error;}
 schedule();
 return {onAttemptFinished(listener){attemptListeners.add(listener);return ()=>attemptListeners.delete(listener);},capabilities,applyDirection,decisionsForOperation,taskJobs,experimentAttempts,conversationReceipts,confirmReceiptVisible,reviewConversationReceipt,request,draftApproval,recoverDraftDelivery,receiptForDraft,provisionEnvironment,environmentOperation,jobForDraft,withdrawScientificDraft,findRequest,findPreflights,approve,approveWithDependencies,retry,continueByDirector,queueRecheck,recheck,stop,get,list,readReceipt,readArtifact,close};
}
