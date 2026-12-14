import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {continuationSnapshot} from '../workflow/research-memory.mjs';
import {canEditPairedInput} from '../workflow/adapters/paired-import.mjs';
import {DatabaseSync} from 'node:sqlite';
import {openSidebarStore,sidebarSchema} from './sidebar-store.mjs';
import {migrateSchema} from '../storage/schema.mjs';
import {publishCheckpoints} from '../storage/shared-knowledge.mjs';
import {createWorkflow} from '../workflow/engine.mjs';
import {interruptedDecisionTurn} from '../workflow/plan-dispatch.mjs';
import {projectBoard} from '../workflow/board.mjs';
import {collectLibrary,sameReadingMaterial} from '../workflow/library-intake.mjs';
import {applyPaperChanges} from './batch-updates.mjs';
import {openDelegationLedger,interruptImportedBackground} from './background-delegations.mjs';
import {registeredInProject} from './paper-queue.mjs';
import {requestSerial,validId,WorkbenchError} from './workbench-errors.mjs';

const projectMigrations = [`
 CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,serial INTEGER NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS host_owner(slot INTEGER PRIMARY KEY,pid INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS paper_updates(id TEXT PRIMARY KEY,body TEXT NOT NULL);
`,`
 CREATE TABLE reply_feedback(
  project_id TEXT NOT NULL, turn_id TEXT NOT NULL, answer_hash TEXT NOT NULL,
  rating TEXT NOT NULL CHECK(rating IN ('up','down')), PRIMARY KEY(project_id,turn_id)
 );
`,`
 ALTER TABLE projects ADD COLUMN foreground_serial INTEGER NOT NULL DEFAULT 0;
 UPDATE projects SET foreground_serial=serial;
 CREATE TABLE background_delegations(
  project_id TEXT NOT NULL, ref TEXT NOT NULL, body TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(project_id,ref)
 );
`,sidebarSchema,'ALTER TABLE projects ADD COLUMN goal_state TEXT',
 'ALTER TABLE sidebar_groups ADD COLUMN archived INTEGER NOT NULL DEFAULT 0; ALTER TABLE sidebar_sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0; ALTER TABLE sidebar_sessions ADD COLUMN name TEXT'];

// Only the live run can own an outstanding consultation. A reopened or imported project
// retains its original question and recipients so the director can pick it up again.
function interruptDelegations(cp) {
 for(const entry of Object.values(cp?.archivedEvidence||{})){
  if(entry?.kind==='delegation'&&entry.data?.status==='issued'){
   entry.data={...entry.data,status:'interrupted',summary:'上次委托尚未收到岗位回报，可按原目标接续。',finishedAt:new Date().toISOString()};
  }
 }
}

export function openProjectStore(home){
 const db=new DatabaseSync(join(home,'projects.sqlite'));
 try{
  migrateSchema(db,'项目库',projectMigrations);
  db.exec('PRAGMA journal_mode=WAL; BEGIN IMMEDIATE');
 }catch(error){db.close();throw error;}
 // One writer service per data directory. A dead owner can be recovered after a crash.
 const owner=db.prepare('SELECT pid FROM host_owner WHERE slot=1').get();
 if(owner){
  let alive=true;try{process.kill(owner.pid,0);}catch(e){alive=e.code!=='ESRCH';}
  if(alive){db.exec('ROLLBACK');db.close();throw Error('此数据目录已有研序服务在运行。');}
 }
 db.prepare('INSERT OR REPLACE INTO host_owner VALUES(1,?)').run(process.pid);db.exec('COMMIT');
 function close(){
  try{db.prepare('DELETE FROM host_owner WHERE pid=?').run(process.pid);}
  finally{db.close();}
 }
 const savedListeners=new Set();
 function notifySaved(id){
  for(const listener of savedListeners)listener(id);
 }
 function onProjectSaved(listener){
  savedListeners.add(listener);
  return ()=>savedListeners.delete(listener);
 }
 const sidebar=openSidebarStore(db);
 const delegations=openDelegationLedger(db);
 const get=id=>{const row=db.prepare('SELECT body FROM projects WHERE id=?').get(id);return row&&delegations.project(JSON.parse(row.body));};
 // Environment planning also runs in a specialist's background session. It owns only
 // its records and receipts; a later chat checkpoint must retain those independent writes.
 const environments={
  pending:new Set(),
  refresh(project){
   const row=db.prepare("SELECT json_extract(body,'$.environmentOrders') AS orders FROM projects WHERE id=?").get(project.id);
   if(row)project.environmentOrders=JSON.parse(row.orders||'[]');
  },
  save(project,evidence){
   const row=db.prepare('SELECT body,serial FROM projects WHERE id=?').get(project.id);
   if(!row)throw new WorkbenchError('not_found','环境记录找不到所属项目。');
   const latest=JSON.parse(row.body);
   latest.environmentOrders=project.environmentOrders;
   if(evidence)(latest.cp.archivedEvidence||={})[evidence.ref]=evidence;
   latest.serial=row.serial+1;
   db.prepare('UPDATE projects SET serial=?,body=? WHERE id=?').run(latest.serial,JSON.stringify(latest),project.id);
   notifySaved(project.id);
  }
 };
 function save(p){
  const submitted=requestSerial(p.serial);
  const row=db.prepare('SELECT serial,foreground_serial,CASE WHEN serial>? THEN body END AS crossed FROM projects WHERE id=?').get(submitted,p.id);
  // Only independent delegation transitions may be crossed. Two ordinary foreground writes still conflict.
  if(row&&(submitted<row.foreground_serial||submitted>row.serial)||!row&&submitted!==0)
   throw new WorkbenchError('stale_project','会话已在其他窗口更新，请刷新后接续。');
  const serial=(row?.serial||0)+1;
  const next=delegations.checkpointBody({...p,serial});
  if(row?.crossed){
   const latest=JSON.parse(row.crossed);
   if(latest.environmentOrders)next.environmentOrders=p.environmentOrders=latest.environmentOrders;
   const receipts=Object.entries(latest.cp?.archivedEvidence||{}).filter(([ref])=>ref.startsWith('X:environment/'+p.id+'/'));
   if(receipts.length)next.cp={...next.cp,archivedEvidence:{...next.cp.archivedEvidence,...Object.fromEntries(receipts)}};
  }
  if(next.interactiveSerial===submitted+1)next.interactiveSerial=serial;
  const body=JSON.stringify(next);
  const result=row?db.prepare('UPDATE projects SET serial=?,foreground_serial=?,body=? WHERE id=? AND serial=?').run(serial,serial,body,p.id,row.serial):
   db.prepare('INSERT OR IGNORE INTO projects(id,serial,foreground_serial,body) VALUES(?,?,?,?)').run(p.id,serial,serial,body);
  if(!result.changes)throw new WorkbenchError('stale_project','会话已在其他窗口更新，请刷新后接续。');
  p.serial=serial;
  if(next.interactiveSerial!==undefined)p.interactiveSerial=next.interactiveSerial;
  if(next.cp!==p.cp)p.cp.archivedEvidence=next.cp.archivedEvidence;
  notifySaved(p.id);
  return delegations.project(p);
 }
 for(const {body} of db.prepare(`SELECT body FROM projects WHERE json_extract(body,'$.lastRun.state')='running'
   OR EXISTS (SELECT 1 FROM json_each(body,'$.environmentOrders') o WHERE json_extract(o.value,'$.status') IN ('running','planning'))`).all()){
  const p=JSON.parse(body);
  if(p.lastRun?.state==='running'){
   p.lastRun.state='interrupted';p.lastRun.message='上次运行中断，可从已保存的证据与工单继续。';
   const run=p.lastRun;
   run.finishedAt=new Date().toISOString();
   if(run.action==='talk'&&run.pendingTurn){
    const {question,id}=run.pendingTurn;
    const turn=interruptedDecisionTurn(p.cp,{operation:run.op,question,answer:run.message,pendingTurn:run.pendingTurn,recover:true});
    if(turn)(p.cp.discussionLog??=[]).push({id,phase:p.cp.phase,...turn,...(run.goalSource?{actor:'system',goalSource:run.goalSource}:{}),startedAt:run.startedAt,finishedAt:run.finishedAt});
   }
   delete run.pendingTurn;
   interruptDelegations(p.cp);
  }
  for(const order of p.environmentOrders||[])if(['running','planning'].includes(order.status)){
   const planning=order.status==='planning';
   order.status='interrupted';order.updatedAt=new Date().toISOString();
   order.progress={stage:'interrupted',message:planning?'环境拟案在工作台退出时中断，用原委托重新请求可接续本单。':'工作台上次退出时环境准备仍在进行，可按原工单重试并自检。'};
  }
  save(p);
 }
 function persistProject(p,sidebarGroupId,restoredGoal,readingHistory){
  interruptDelegations(p.cp);
  interruptImportedBackground(p.cp,p.id);
  const next={...p,interactiveSerial:requestSerial(p.serial)+1};
  db.exec('BEGIN IMMEDIATE');
  try{
   save(next);
   if(restoredGoal)db.prepare('UPDATE projects SET goal_state=? WHERE id=?').run(JSON.stringify(restoredGoal),p.id);
   if(sidebarGroupId!=null)sidebar.attachNew(p.id,sidebarGroupId);
   publishCheckpoints([p.cp,...(p.cp.readingRuns||[])],p.id,readingHistory);
   db.exec('COMMIT');
   Object.assign(p,{serial:next.serial,interactiveSerial:next.interactiveSerial});
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 function validate(p){
  if(!validId(p?.id)||typeof p.goal!=='string'||!p.goal.trim()||!Array.isArray(p.papers))throw Error('项目格式不完整。');
  createWorkflow({checkpoint:p.cp});projectBoard(p.cp);
 }
 function archivedProject(run,experiment){
  return db.prepare(`SELECT id,json_extract(body,'$.cp') AS checkpoint FROM projects WHERE EXISTS (
   SELECT 1 FROM json_each(body,'$.cp.database.experiments') e WHERE json_extract(e.value,'$.id')=?
   AND coalesce(json_extract(e.value,'$.archiveRun'),json_extract(body,'$.cp.experimentRun'),json_extract(body,'$.cp.runId'),json_extract(body,'$.cp.audit[0].at'))=?
  ) ORDER BY coalesce((SELECT max(json_extract(n.value,'$.revision')) FROM json_each(body,'$.cp.database.knowledge') n
    WHERE json_extract(n.value,'$.id')=?),0) DESC, json_array_length(body,'$.cp.commits') DESC, id LIMIT 1`).get(experiment,run,'OBS-'+experiment);
 }
 // Read the source orders live so an accepted archive immediately leaves the pending list.
 function searchPendingAttempts(query='',offset=0){
  const terms=query.normalize('NFKC').toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const records=db.prepare(`SELECT p.id AS projectId, json_extract(body,'$.goal') AS project,
   json_extract(body,'$.cp.phase') AS phase, json_extract(r.value,'$.id') AS resource,
   json_extract(w.value,'$.id') AS work, json_extract(w.value,'$.goal') AS question,
   json_extract(w.value,'$.planRef') AS planRef, json_extract(r.value,'$.report.observation.batch') AS batch,
   json_array_length(r.value,'$.report.observation.rows') AS rowCount, json_extract(r.value,'$.requirements') AS returnNeeds
   FROM projects p, json_each(body,'$.cp.database.orders') r, json_each(body,'$.cp.database.orders') w
   WHERE json_extract(r.value,'$.to')='resources' AND json_extract(w.value,'$.to')='experiment'
   AND json_extract(w.value,'$.id')=json_extract(r.value,'$.parentId')
   AND json_extract(r.value,'$.status') IN ('delivered','accepted')
   AND json_type(r.value,'$.report.executionReceipt')='object' AND json_type(r.value,'$.report.observation.rows')='array'
   AND NOT EXISTS(SELECT 1 FROM json_each(body,'$.cp.database.experiments') e WHERE json_extract(e.value,'$.orderId')=json_extract(w.value,'$.id'))
   ORDER BY p.id, r.key`).iterate();
  const items=[];let matched=0;
  for(const {returnNeeds,...record} of records){
   const content=[...Object.values(record),returnNeeds].join(' ').normalize('NFKC').toLowerCase();
   if(!terms.every(term=>content.includes(term)))continue;
   if(matched++<offset)continue;
   if(items.length===10)return {items,nextOffset:offset+10};
   items.push({...record,status:'待科学验收'});
  }
  return {items,nextOffset:null};
 }
 function flushPapers(id){
  const row=db.prepare('SELECT body FROM paper_updates WHERE id=?').get(id);
  if(!row)return;
  const delta=JSON.parse(row.body),project=get(id);
  if(!project)return;
  applyPaperChanges(project,delta.before,delta.after);
  project.paperBatch=delta.status;
  if(delta.report){
   project.cp.archivedEvidence={...project.cp.archivedEvidence,...delta.evidence};
   const history=project.cp.discussionLog??=[];
   history.push({...delta.report,id:'Q'+(history.length+1)});
  }
  project.interactiveSerial??=project.serial;
  db.exec('BEGIN IMMEDIATE');
  try{
   save(project);
   db.prepare('DELETE FROM paper_updates WHERE id=?').run(id);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return delta.after;
 }
 for(const {id} of db.prepare('SELECT id FROM paper_updates').all())flushPapers(id);
 for(const {body} of db.prepare("SELECT body FROM projects WHERE json_extract(body,'$.paperBatch.state')='running'").all()){
  const p=JSON.parse(body);p.paperBatch.state='interrupted';p.paperBatch.stage='上次入库中断，可接续';save(p);
 }
 // Older installations could mark an uploaded original complete before registration.
 for(const {body} of db.prepare("SELECT body FROM projects WHERE EXISTS (SELECT 1 FROM json_each(body,'$.cp.paperQueue') WHERE json_extract(value,'$.status')='full')").all()){
  const p=JSON.parse(body);let changed=false;
  for(const row of p.cp.paperQueue){
   if(row.status!=='full'||registeredInProject(p,p.papers.find(paper=>paper.id===row.key),row.draftRunId))continue;
   row.status='pending';row.error='原件待核对登记回执';changed=true;
  }
  if(changed)save(p);
 }

 function findReading(paper,origin){
  const rows=db.prepare("SELECT j.value AS run FROM projects AS p,json_each(p.body,'$.cp.readingRuns') AS j WHERE json_extract(j.value,'$.database.knowledge[0].id')=? AND json_array_length(j.value,'$.database.knowledge')=1").iterate(paper.id);
  for(const row of rows){
   const cp=JSON.parse(row.run);
   const order=cp.database.orders.find(o=>o.id==='K1'&&o.status==='accepted');
   const source=order?.sourceRefs?.find(p=>p.id===paper.id);
   if(!source)continue;
   const expected=origin&&!paper.original?{...paper,original:source.original}:paper;
   if(!sameReadingMaterial(source,expected))continue;
   const entry=collectLibrary([cp]).find(e=>e.node.id===paper.id);
   if(!entry||(origin&&(entry.origin.run!==origin.run||entry.origin.revision!==origin.revision||entry.origin.id!==origin.id)))continue;
   // Only this accepted edition can identify a PDF. Current project attachments may have changed.
   return {entry,original:source.original};
  }
 }

 // An archive query may touch only one project out of a large workspace.
 // Reading its short title must not hydrate every checkpoint or background receipt.
 const titleById=db.prepare("SELECT json_extract(body,'$.goal') AS goal FROM projects WHERE id=?");
 function projectTitle(id){return titleById.get(id)?.goal;}
 // Only the accepted K1 directory is needed to resolve a pre-publication citation.
 // Filter by the owning project's primary key and keep paper bodies inside SQLite.
 const acceptedReadings=db.prepare(`SELECT json_extract(r.value,'$.runId') AS run,
   json_extract(k.value,'$.report.materials') AS materials
   FROM projects p, json_each(p.body,'$.cp.readingRuns') r, json_each(r.value,'$.database.orders') k
   WHERE p.id=? AND json_extract(k.value,'$.id')='K1' AND json_extract(k.value,'$.status')='accepted'
     AND json_type(k.value,'$.report.materials')='array'`);
 function *readingReceipts(id){
  for(const {run,materials} of acceptedReadings.iterate(id))
   for(const entry of JSON.parse(materials))yield {run,entry};
 }
 function list(summary){
  if(summary)return db.prepare("SELECT id,serial,json_extract(body,'$.goal') AS goal FROM projects ORDER BY rowid").all();
  return db.prepare('SELECT body FROM projects ORDER BY rowid').all().map(row=>delegations.project(JSON.parse(row.body)));
 }
 function *projectsWithPaper(id,citationBases=[]){
  const rows=db.prepare(`SELECT body FROM projects WHERE EXISTS (
   SELECT 1 FROM json_each(body,'$.papers') WHERE json_extract(value,'$.id')=?
  ) OR EXISTS (
   SELECT 1 FROM json_each(body,'$.cp.discussionLog') t, json_each(t.value,'$.cited') c, json_each(?) b
   WHERE c.value=b.value OR instr(c.value,b.value||'/')=1
  ) ORDER BY rowid`);
  for(const row of rows.iterate(id,JSON.stringify(citationBases)))yield JSON.parse(row.body);
 }
 function saveClientProject(input){
  validate(input);
  const existing=get(input.id);
  let cp={...input.cp};
  if(input.continueFrom!==undefined){
   if(existing||!validId(input.continueFrom)||input.papers.length)
    throw new WorkbenchError('invalid_request','接续须使用新会话，材料请在创建后单独添加。');
   const source=get(input.continueFrom);
   if(!source)throw new WorkbenchError('not_found','原会话不存在。');
   cp={...createWorkflow({experiment:null}).snapshot(),goal:input.goal,...continuationSnapshot(source)};
  }
  if(existing&&!canEditPairedInput(existing.cp)){
   if(canEditPairedInput(cp)||!isDeepStrictEqual(existing.cp.experiment??null,cp.experiment??null))
    throw new WorkbenchError('invalid_request','当前对照协议已冻结。请保留原始观测，另开批次或新会话。');
  }
  // Saving attachments or a widget from an older client must preserve the director's project decision.
  for(const field of ['researchDirection','directionHistory','requirementReviews']){
   if(existing?.cp[field]!==undefined)cp[field]=existing.cp[field];else delete cp[field];
  }
  // A legacy client can still save cards without erasing or inventing server-owned memory.
  if(!input.continueFrom){
   for(const field of ['researchNotes','continuation']){
    if(existing?.cp[field]!==undefined)cp[field]=existing.cp[field];else delete cp[field];
   }
   const fixed=ref=>/^X:(prior|research-note|paired-input)\//.test(ref);
   const receiptEntries=Object.entries(existing?.cp.archivedEvidence||{}).filter(([ref])=>fixed(ref));
   if(cp.archivedEvidence||receiptEntries.length)cp.archivedEvidence=Object.fromEntries([
    ...Object.entries(cp.archivedEvidence||{}).filter(([ref])=>!fixed(ref)),...receiptEntries
   ]);
  }
  const project={...existing,id:input.id,serial:input.serial,goal:input.goal,papers:input.papers,cp,hostSessions:existing?.hostSessions||{}};
  persistProject(project,existing?undefined:input.sidebarGroupId);
  return project;
 }
 // Feedback is local to this installation and must never contend with a running project's serial.
 function feedbackTurns(id,turnIds){
  if(!db.prepare('SELECT 1 FROM projects WHERE id=?').get(id))throw new WorkbenchError('not_found','项目不存在。');
  if(!turnIds.length)return new Map();
  const rows=db.prepare(`SELECT coalesce(nullif(json_extract(t.value,'$.id'),''),'Q'||(t.key+1)) AS turnId,
   json_extract(t.value,'$.question') AS question, json_extract(t.value,'$.answer') AS answer
   FROM projects p, json_each(p.body,'$.cp.discussionLog') t WHERE p.id=?
   AND turnId IN (SELECT value FROM json_each(?))`).all(id,JSON.stringify(turnIds));
  return new Map(rows.filter(row=>typeof row.answer==='string'&&row.answer.trim()).map(row=>[row.turnId,row]));
 }
 function replyHash(turn){
  return createHash('sha256').update(JSON.stringify([turn.question,turn.answer])).digest('hex');
 }
 function getFeedback(id){
  const saved=db.prepare('SELECT turn_id,answer_hash,rating FROM reply_feedback WHERE project_id=?').all(id);
  const turns=feedbackTurns(id,saved.map(row=>row.turn_id));
  return {ratings:Object.fromEntries(saved.flatMap(row=>{
   const turn=turns.get(row.turn_id);
   return turn&&replyHash(turn)===row.answer_hash?[[row.turn_id,row.rating]]:[];
  }))};
 }
 function setFeedback(id,turnId,rating){
  if(!validId(turnId)||!['up','down',null].includes(rating))
   throw new WorkbenchError('invalid_request','需要有效的回答编号和反馈选项。');
  const turn=feedbackTurns(id,[turnId]).get(turnId);
  if(!turn)throw new WorkbenchError('not_found','这条回答不存在。');
  if(rating===null)db.prepare('DELETE FROM reply_feedback WHERE project_id=? AND turn_id=?').run(id,turnId);
  else db.prepare('INSERT OR REPLACE INTO reply_feedback(project_id,turn_id,answer_hash,rating) VALUES(?,?,?,?)').run(id,turnId,replyHash(turn),rating);
  return {turnId,rating};
 }
 return {close,get,save,list,projectTitle,readingReceipts,sidebar,delegations,onProjectSaved,
  environments,getGoal:id=>JSON.parse(db.prepare('SELECT goal_state FROM projects WHERE id=?').get(id)?.goal_state||'null'),
  setGoal:(id,goal)=>db.prepare('UPDATE projects SET goal_state=? WHERE id=?').run(JSON.stringify(goal),id),refreshBackgroundDelegations:delegations.project,validate,persistProject,saveClientProject,getFeedback,setFeedback,archivedProject,searchPendingAttempts,findReading,projectsWithPaper,flushPapers,
  researchDirection:id=>JSON.parse(db.prepare("SELECT json_extract(body,'$.cp.researchDirection') AS direction FROM projects WHERE id=?").get(id)?.direction||'null'),
  lastOperation:id=>db.prepare("SELECT json_extract(body,'$.lastRun.op') AS op FROM projects WHERE id=?").get(id)?.op,
  serial:id=>db.prepare('SELECT serial FROM projects WHERE id=?').get(id)?.serial,
  queuePaperUpdate(id,delta){db.prepare('INSERT OR REPLACE INTO paper_updates VALUES(?,?)').run(id,JSON.stringify(delta));}
 };
}
