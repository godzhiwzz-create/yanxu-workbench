import {createHash} from 'node:crypto';
import {mkdirSync,openSync,closeSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateSchema} from './schema.mjs';
import {checkNumericClaims,numericReview,reviewedUnit,reviewedReading,scopedComparisons} from '../workflow/numeric-evidence.mjs';
import {validateUnits,matchUnits} from '../workflow/question-units.mjs';
import {managedArticle,articleInput,readerArticle} from '../workflow/reader-article.mjs';
import {scopeDirectory,experimentOrigin} from '../workflow/vault.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const encode=JSON.stringify;
const parse=JSON.parse;

const libraryMigrations = [`
CREATE TABLE IF NOT EXISTS editions(
        ref TEXT PRIMARY KEY, paper_id TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL,
        tags TEXT NOT NULL, material_hash TEXT NOT NULL, origin TEXT NOT NULL, paper TEXT NOT NULL, node TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS by_material ON editions(material_hash);
      CREATE TABLE IF NOT EXISTS reader_articles(ref TEXT PRIMARY KEY, article TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS question_units(ref TEXT PRIMARY KEY, units TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS corrections(
        previous TEXT PRIMARY KEY, next TEXT NOT NULL UNIQUE, reason TEXT NOT NULL, evidence TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS experiments(
        run TEXT NOT NULL, experiment TEXT NOT NULL, ref TEXT NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY(run,experiment,ref)
      );
`];

// The database is local to the researcher's workspace. No background process or vendor is required.
function withLibrary(action){
  const directory=process.env.YANXU_LIBRARY_DIR || join(homedir(),'.yanxu','library');
  mkdirSync(directory,{recursive:true,mode:0o700});
  const path=join(directory,'library.sqlite');
  closeSync(openSync(path,'a',0o600));
  const db=new DatabaseSync(path);
  try{
    migrateSchema(db,'共享知识库',libraryMigrations);
    return action(db);
  }finally{db.close();}
}

function materialHash(paper){
  return digest([paper.id,paper.title,paper.url,paper.coverage,paper.abstract,paper.sourceKind??null,paper.paperReading??null]);
}
function paperRef(origin){return digest([origin.run,origin.id,origin.revision]);}

function writeKnowledge(db,cp,path){
  const dbState=cp?.database;
  const k=dbState?.orders.find(o=>o.id==='K1' && o.status==='accepted');
  if(!k?.report?.materials || !k.sourceRefs)return;
  const run=cp.runId || cp.audit?.[0]?.at;
  if(!run)return;
  for(const entry of k.report.materials){
    const origin=entry.reusedFrom || {run,id:entry.id,revision:entry.revision};
    const ref=paperRef(origin);
    const node=dbState.knowledge.find(n=>n.id===entry.id && n.revision===entry.revision);
    if(!db.prepare('SELECT 1 FROM editions WHERE ref=?').get(ref)){
      const paper=k.sourceRefs.find(p=>p.id===entry.id);
      if(!paper || !node)throw Error('已验收的知识单缺少对应版本。');
      const {humanAnnotations,human_annotations,questionUnits,...machine}=node;
      db.prepare('INSERT INTO editions VALUES(?,?,?,?,?,?,?,?,?)').run(ref,paper.id,node.title,node.source,
        encode(node.tags || []),materialHash(paper),encode(origin),encode(paper),encode(machine));
    }
    if(node?.questionUnits?.length){
      const comparisons=scopedComparisons(node.scopes);
      const units=validateUnits(node.questionUnits,Object.keys(node.scopes||{}))
        .map(unit=>({...unit,numericReview:numericReview(comparisons,unit.refs)}));
      storeUnits(db,ref,units);
    }
    const article=managedArticle(node);
    if(article)db.prepare('INSERT OR IGNORE INTO reader_articles VALUES(?,?)').run(ref,encode(article));
    for(const e of dbState.experiments){
      if(!e.evidence?.some(item=>item.id===entry.id && item.revision===entry.revision))continue;
      const obs=dbState.knowledge.findLast(n=>n.id==='OBS-'+e.id);
      const archiveRun=experimentOrigin(cp,e);
      const record={project:cp.goal,run:archiveRun,experiment:e.id,order:e.orderId,protocolRef:e.orderId+'/protocol',
        question:dbState.orders.find(o=>o.id===e.orderId)?.goal,conclusion:e.summary,limit:e.limit,rawRef:e.rawRef,runFile:path,
        observationRevision:obs?.revision || 0,
        ...(obs?{observationRef:obs.id+'@'+obs.revision,correction:obs.correction??null}:{})};
      db.prepare(`INSERT INTO experiments VALUES(?,?,?,?) ON CONFLICT(run,experiment,ref)
        DO UPDATE SET record=excluded.record WHERE ? AND excluded.record<>experiments.record AND
        json_extract(excluded.record,'$.observationRevision')>=coalesce(json_extract(experiments.record,'$.observationRevision'),0)`)
        .run(archiveRun,e.id,ref,encode(record),Number(!e.archiveRun||e.archiveRun===cp.experimentRun));
    }
  }
}

export function publishCheckpoints(checkpoints,path){
 withLibrary(db=>{
  db.exec('BEGIN IMMEDIATE');
  try{
   for(const cp of checkpoints)writeKnowledge(db,cp,path);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
 });
}
export function publishKnowledge(cp,path){
 if(cp?.database?.orders?.some(o=>o.id==='K1'&&o.status==='accepted'))publishCheckpoints([cp],path);
}

// Only the note, provenance and offered method/evaluation ranges are needed at intake.
function reusable(db,row){
  const {node,article,units}=reviewedReading(parse(row.node),row.article?parse(row.article):null,row.units?parse(row.units):[]);
  if(row.units)node.questionUnits=units;
  node.scopes=Object.fromEntries(Object.entries(node.scopes || {}).filter(([name])=>
    ['reading_note','abstract_paraphrase','method','evaluation'].includes(name)));
  return {ref:row.ref,origin:parse(row.origin),...(row.original?{original:row.original}:{}),node,...(article?{article}:{}),...reviewAssignment(db,row.ref)};
}

export function matchingEditions(papers,pins={},{requireChoice=false}={}){
  if(!papers?.length)return [];
  return withLibrary(db=>papers.flatMap(p=>{
    const chosen=Object.hasOwn(pins,p.id)?pins[p.id]:null;
    const rows=db.prepare(`SELECT ref,origin,node,json_extract(paper,'$.original') AS original,(SELECT units FROM question_units WHERE ref=editions.ref) AS units,(SELECT article FROM reader_articles WHERE ref=editions.ref) AS article FROM editions WHERE material_hash=? AND
      (ref=? OR ref NOT IN (SELECT previous FROM corrections)) ORDER BY ref`).all(materialHash(p),chosen);
    if(typeof chosen==='string'){
      const row=rows.find(r=>r.ref===chosen);
      if(!row||(p.original&&row.original!==p.original))throw Error('共享读本的材料与锁定版本不符。');
      return [reusable(db,row)];
    }
    const matches=rows.filter(row=>(row.original||null)===(p.original||null)).map(row=>reusable(db,row));
    // Do not silently choose between independently registered, conflicting interpretations.
    const notes=new Set(matches.map(e=>encode(e.node.scopes?.reading_note?.body)));
    const articles=new Set(matches.filter(e=>e.article).map(({article})=>encode([article.title,article.body,article.coverage])));
    const units=new Set(matches.filter(e=>e.node.questionUnits?.length).map(e=>encode(
      [...e.node.questionUnits].sort((a,b)=>a.question.localeCompare(b.question)))));
    if(notes.size>1||articles.size>1||units.size>1){
      if(requireChoice)throw Error('同一材料有多份独立登记的阅读判断，请用 lookup 查目录，再按共享版号选择：'+matches.map(e=>e.ref).join('、'));
      return [];
    }
    const completeness=e=>Number(!!e.article)+Number(!!e.node.questionUnits?.length);
    return matches.sort((a,b)=>completeness(b)-completeness(a)).slice(0,1);
  }));
}

export function intakeLibrary(project,explicit=[]){
  const pins=project.sharedRefs || {};
  const pinned=[],automatic=[];
  for(const paper of project.papers || []){
    (Object.hasOwn(pins,paper.id)?pinned:automatic).push(paper);
  }
  return [...matchingEditions(pinned,pins),...explicit,...matchingEditions(automatic)];
}

export function searchLibrary(query='',limit=30,{offset=0,includeRefs=[]}={}){
  const terms=query.normalize('NFKC').toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const included=new Set(includeRefs);
  return withLibrary(db=>{
    const results=[];
    let skipped=0;
    for(const row of db.prepare('SELECT ref,paper_id AS id,title,source,tags FROM editions WHERE ref NOT IN (SELECT previous FROM corrections) ORDER BY title,ref').iterate()){
      const tags=parse(row.tags);
      const acronym=row.title.split(':')[0].split(/\s+/).map(word=>word[0]).join('');
      const searchable=[row.id,row.title,acronym,row.source,...tags].join(' ').normalize('NFKC').toLowerCase();
      if(!included.has(row.ref)&&!terms.every(term=>searchable.includes(term)))continue;
      if(skipped<offset){skipped++;continue;}
      results.push({...row,tags});
      if(results.length===limit)break;
    }
    return results;
  });
}
// Resolve the directory only for matched editions; the paper body stays in the library.
export function paperDirectory(refs){
  if(!refs.length)return [];
  return withLibrary(db=>db.prepare(`SELECT e.ref,e.paper_id AS id,e.title,e.source,e.tags,
    json_extract(e.paper,'$.coverage') AS coverage,json_extract(e.paper,'$.sourceKind') AS sourceKind
    FROM json_each(?) AS hit JOIN editions e ON e.ref=hit.value ORDER BY hit.key`)
    .all(JSON.stringify(refs)).map(row=>({...row,tags:parse(row.tags)})));
}
export function searchQuestions(query){
  return withLibrary(db=>{
    const rows=db.prepare(`SELECT e.ref,e.title,q.units FROM question_units q JOIN editions e ON e.ref=q.ref
      WHERE e.ref NOT IN (SELECT previous FROM corrections) ORDER BY e.ref`).iterate();
    const hits=matchUnits(query,Array.from(rows,r=>({...r,units:parse(r.units)})));
    const comparisons=new Map();
    return hits.map(hit=>{
      if(!comparisons.has(hit.edition)){
        const row=db.prepare('SELECT node FROM editions WHERE ref=?').get(hit.edition);
        comparisons.set(hit.edition,scopedComparisons(parse(row.node).scopes));
      }
      return reviewedUnit(hit,comparisons.get(hit.edition),
        hit.refs.map(ref=>ref.slice(hit.edition.length+1)));
    });
  });
}
function editionUnits(db,ref){
  return parse(db.prepare('SELECT units FROM question_units WHERE ref=?').get(ref)?.units||'[]');
}
// A second correction can arrive before the first has been reviewed. Walk the
// edition chain in order so unfinished questions and article ranges survive it.
function reviewAssignment(db,ref){
  const chain=db.prepare(`WITH RECURSIVE chain(previous,next,evidence,depth) AS (
    SELECT previous,next,evidence,0 FROM corrections WHERE next=?
    UNION ALL SELECT c.previous,c.next,c.evidence,f.depth+1 FROM corrections c JOIN chain f ON c.next=f.previous
  ) SELECT previous,next,evidence FROM chain ORDER BY depth DESC`).all(ref);
  const questions=new Map(),articleRefs=new Set(),articleAffected=new Set();
  for(const step of chain){
    const changed=new Set(parse(step.evidence));
    const present=new Set(editionUnits(db,step.next).map(unit=>unit.question));
    for(const {question,refs} of editionUnits(db,step.previous)){
      if(present.has(question))continue;
      const affected=refs.filter(k=>changed.has(k));
      // A historical edition can receive a late review after its successor was created.
      questions.set(question,{question,refs,affected:affected.length?affected:refs});
    }
    for(const question of present)questions.delete(question);
    if(editionArticle(db,step.next)){
      articleRefs.clear();articleAffected.clear();
    }else{
      const article=editionArticle(db,step.previous);
      for(const key of article?.refs||[])articleRefs.add(key);
      for(const key of changed)if(articleRefs.has(key))articleAffected.add(key);
    }
  }
  return questions.size||articleRefs.size?{correctionReview:{questions:[...questions.values()],articleRefs:[...articleRefs],articleAffected:[...articleAffected]}}:{};
}
function storeUnits(db,ref,units){
  const existing=editionUnits(db,ref);
  const review=reviewAssignment(db,ref).correctionReview;
  if(!review?.questions.length){
    db.prepare('INSERT OR IGNORE INTO question_units VALUES(?,?)').run(ref,encode(units));
    return;
  }
  const repaired=review.questions.map(({question,affected})=>units.find(u=>u.question===question&&u.refs.some(k=>affected.includes(k))));
  // A stale project snapshot may contain only the unaffected carried units.
  if(repaired.some(u=>!u))return;
  db.prepare('INSERT OR REPLACE INTO question_units VALUES(?,?)').run(ref,encode([...existing,...repaired]));
}
export function acceptQuestionUnits(ref,units){
  const input=readerAssignment(ref);
  const checked=validateUnits(units,input.evidence.map(e=>e.key),input.sourceComparisons);
  return withLibrary(db=>{
    db.exec('BEGIN IMMEDIATE');
    try{
      storeUnits(db,ref,checked);
      const stored=editionUnits(db,ref);
      db.exec('COMMIT');
      return stored;
    }catch(error){db.exec('ROLLBACK');throw error;}
  });
}
export function searchExperiments(query='',{paperRefs,limit=30,offset=0}={}){
  const end=offset+limit;
  const terms=query.normalize('NFKC').toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const related=new Set(paperRefs||[]);
  return withLibrary(db=>{
    const results=[],linked=[],directory=[];
    for(const row of db.prepare('SELECT run,experiment,record,group_concat(ref) AS papers FROM experiments GROUP BY run,experiment ORDER BY run,experiment').iterate()){
      const record=parse(row.record),papers=row.papers.split(',');
      const searchable=[record.project,record.question,record.conclusion,record.limit,record.experiment,record.run].join(' ').normalize('NFKC').toLowerCase();
      if(terms.every(term=>searchable.includes(term)))results.push({...record,papers});
      else if(paperRefs){
        const viaPaper=papers.some(ref=>related.has(ref)),bucket=viaPaper?linked:directory;
        if(bucket.length<end)bucket.push({run:row.run,experiment:row.experiment,project:record.project,
          question:record.question,papers,match:viaPaper?'linked-paper':'catalog'});
      }
      if(results.length>=end)break;
    }
    return (results.length?results:linked.length?linked:directory).slice(offset,end);
  });
}

export function vaultCatalog(){
  return withLibrary(db=>db.prepare(`SELECT ref,paper_id AS id,title,source,tags,json_extract(node,'$.coverage') AS coverage
    FROM editions WHERE ref NOT IN (SELECT previous FROM corrections) ORDER BY title,ref`).all().map(row=>({...row,tags:parse(row.tags)})));
}

export function readEdition(ref,scope,{directory=false}={}){
  return withLibrary(db=>{
    const row=db.prepare("SELECT node,origin,json_extract(paper,'$.original') AS original FROM editions WHERE ref=?").get(ref);
    if(!row)throw Error('找不到共享读本版本。');
    const raw=parse(row.node),origin=parse(row.origin);
    if(scope && scope!=='reading_note'){
      if(!Object.hasOwn(raw.scopes||{},scope))throw Error('这一版未登记指定范围。');
      return {ref,origin,scope,title:raw.title,...raw.scopes[scope],...(row.original?{original:row.original}:{})};
    }
    const {node,article,units}=reviewedReading(raw,directory?editionArticle(db,ref):null,directory?editionUnits(db,ref):[]);
    if(scope){
      if(!Object.hasOwn(node.scopes||{},scope))throw Error('这一版未登记指定范围。');
      const range=node.scopes[scope];
      return {ref,origin,scope,title:node.title,...range,...(row.original?{original:row.original}:{})};
    }
    const original=row.original||null;
    const correction=db.prepare('SELECT previous,reason,evidence FROM corrections WHERE next=?').get(ref)||null;
    if(correction&&directory){
      const {correctionReview}=reviewAssignment(db,ref);
      correction.pendingQuestions=correctionReview?.questions.map(q=>q.question)||[];
      correction.pendingArticle=!!correctionReview?.articleRefs.length;
    }
    return {ref,origin,original,...(directory?{id:node.id,tags:node.tags||[],source:node.source,directory:scopeDirectory(node),questionUnits:units,article}:{}),title:node.title,coverage:node.coverage,claim:node.claim,limit:node.limit,numericReview:node.numericReview,
      scopes:Object.keys(node.scopes||{}),supersededBy:db.prepare('SELECT next FROM corrections WHERE previous=?').get(ref)?.next || null,
      correction,
      experiments:db.prepare(`WITH RECURSIVE family(ref) AS (SELECT ? UNION ALL
        SELECT c.previous FROM corrections c JOIN family f ON f.ref=c.next)
        SELECT e.ref,e.record FROM experiments e JOIN family f ON f.ref=e.ref ORDER BY run,experiment`)
        .all(ref).map(e=>{
          const record=parse(e.record);
          const related=directory?db.prepare('SELECT d.ref,d.title FROM experiments x JOIN editions d ON d.ref=x.ref WHERE x.run=? AND x.experiment=? AND d.paper_id<>? ORDER BY d.title').all(record.run,record.experiment,node.id):undefined;
          return {...record,evidenceEdition:e.ref,...(related?{related}:{})};
        })};
  });
}
function editionArticle(db,ref){
  return parse(db.prepare('SELECT article FROM reader_articles WHERE ref=?').get(ref)?.article||'null');
}
export function readerAssignment(ref){
  return withLibrary(db=>{
    const row=db.prepare('SELECT node,paper FROM editions WHERE ref=?').get(ref);
    if(!row)throw Error('未找到指定论文版本。');
    const {node}=reviewedReading(parse(row.node)),paper=parse(row.paper);
    return {...articleInput({id:node.id,claim:node.claim,limit:node.limit},paper,node.scopes||{}),...reviewAssignment(db,ref)};
  });
}
export function acceptReaderArticle(ref,result,suppliedKeys){
  const input=readerAssignment(ref);
  if(suppliedKeys){
    const keys=new Set(suppliedKeys);
    input.evidence=input.evidence.filter(e=>keys.has(e.key));
    input.suppliedRanges=input.evidence.length;
  }
  const article=readerArticle(result,input);
  return withLibrary(db=>{
    db.prepare('INSERT OR IGNORE INTO reader_articles VALUES(?,?)').run(ref,encode(article));
    return editionArticle(db,ref);
  });
}
export function missingUnits(){
  return withLibrary(db=>db.prepare(`SELECT e.ref,q.ref IS NULL AS missing FROM editions e
    LEFT JOIN question_units q ON q.ref=e.ref WHERE e.ref NOT IN (SELECT previous FROM corrections)
    AND (q.ref IS NULL OR e.ref IN (SELECT next FROM corrections)) ORDER BY title`).all()
    .filter(row=>row.missing||reviewAssignment(db,row.ref).correctionReview?.questions.length).map(row=>row.ref));
}
export function missingArticles(){
  return withLibrary(db=>db.prepare('SELECT ref FROM editions WHERE ref NOT IN (SELECT ref FROM reader_articles) AND ref NOT IN (SELECT previous FROM corrections) ORDER BY title').all().map(row=>row.ref));
}
export function includeReaderArticles(project){
  withLibrary(db=>{
    for(const cp of [project.cp,...(project.cp.readingRuns||[])]){
      for(const entry of cp.database.orders.find(o=>o.id==='K1'&&o.status==='accepted')?.report?.materials||[]){
        const node=cp.database.knowledge.find(n=>n.id===entry.id&&n.revision===entry.revision);
        if(!node)continue;
        const ref=paperRef(entry.reusedFrom||{run:cp.runId||cp.audit?.[0]?.at,id:entry.id,revision:entry.revision});
        const units=editionUnits(db,ref);
        if(units.length)node.questionUnits=units;
        if(managedArticle(node))continue;
        const article=editionArticle(db,ref);
        if(article)node.humanAnnotations=[article,...(node.humanAnnotations||[])];
      }
    }
  });
  return project;
}
export function storedMaterial(ref){
  return withLibrary(db=>{
    const row=db.prepare('SELECT paper FROM editions WHERE ref=?').get(ref);
    if(!row)throw Error('找不到共享材料，请检查 sharedRef。');
    return parse(row.paper);
  });
}


export function reviseReading(ref,{claim,limit,reason,scopes}){
  if([claim,limit,reason].some(v=>typeof v!=='string' || !v.trim()) ||
     !Array.isArray(scopes) || !scopes.length || scopes.some(v=>typeof v!=='string' || v==='reading_note')){
    throw Error('更正须提供 claim、limit、reason 和所核原文 scopes。');
  }
  return withLibrary(db=>{
    db.exec('BEGIN IMMEDIATE');
    try{
      const row=db.prepare('SELECT * FROM editions WHERE ref=?').get(ref);
      if(!row)throw Error('未找到待修订的版本。');
      const node=parse(row.node);
      for(const name of scopes)if(!Object.hasOwn(node.scopes,name))throw Error('指定的原文范围不存在：'+name);
      const checked=scopedComparisons(node.scopes).filter(c=>scopes.includes(c.key));
      checkNumericClaims([claim,limit],checked);
      const evidence=encode([...new Set(scopes)].sort());
      const prior=db.prepare('SELECT * FROM corrections WHERE previous=?').get(ref);
      if(prior){
        const saved=parse(db.prepare('SELECT node FROM editions WHERE ref=?').get(prior.next).node);
        if(saved.claim!==claim || saved.limit!==limit || prior.reason!==reason || prior.evidence!==evidence)
          throw Error('该读本已有更新，请从当前版本继续。');
        db.exec('COMMIT');
        return prior.next;
      }
      const origin={run:'shared-'+ref,id:node.id,revision:1},next=paperRef(origin);
      node.claim=claim;node.limit=limit;
      node.scopes.reading_note={...node.scopes.reading_note,body:{claim,limit},limit,
        sourceRef:ref+'/'+scopes[0],sourceKind:'共享读本勘误',evidenceRefs:JSON.parse(evidence).map(s=>ref+'/'+s)};
      db.prepare('INSERT INTO editions VALUES(?,?,?,?,?,?,?,?,?)').run(next,row.paper_id,row.title,row.source,
        row.tags,row.material_hash,encode(origin),row.paper,encode(node));
      const affected=new Set(scopes);
      const oldUnits=editionUnits(db,ref),carry=oldUnits.filter(unit=>!unit.refs.some(k=>affected.has(k)));
      if(carry.length)db.prepare('INSERT INTO question_units VALUES(?,?)').run(next,encode(carry));
      const article=editionArticle(db,ref);
      if(article&&!article.refs.some(k=>affected.has(k)))db.prepare('INSERT INTO reader_articles VALUES(?,?)').run(next,encode(article));
      db.prepare('INSERT INTO corrections VALUES(?,?,?,?)').run(ref,next,reason,evidence);
      db.exec('COMMIT');
      return next;
    }catch(error){db.exec('ROLLBACK');throw error;}
  });
}

// Bring the exact accepted source edition into another research project.
export function sharedMaterial(ref){
 return withLibrary(db=>{
  const row=db.prepare('SELECT paper FROM editions WHERE ref=?').get(ref);
  if(!row)throw Error('找不到该共享读本。');
  return JSON.parse(row.paper);
 });
}
