import {z} from 'zod';
import {isDeepStrictEqual} from 'node:util';

export const preflightSchema=z.strictObject({
 protocol:z.string().trim().min(1).max(120).optional().describe('两岗约定的检查规程及版本。省略时只复用相同实现的检查。'),
 snapshot:z.string().regex(/^[a-f0-9]{64}$/).describe('从数据或清单取得的 SHA-256，用于区分数据快照。'),
 checks:z.array(z.string().trim().regex(/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,79}$/u)).min(1).max(16)
  .describe('可单独回报的检查名。成功时 result.json 的 preflight 写实际 snapshot 和 checks，例如 {"rows_readable":true}。'),
 repeatOf:z.strictObject({id:z.string().regex(/^[\w-]{1,80}$/),attempt:z.number().int().positive()}).optional()
  .describe('需独立复测时，引用已结束的原作业及尝试。重复投递同一份复测单仍复用原单。')
});

function entries(db,projectId,snapshot,environmentRef,code=null){
 return db.prepare(`SELECT j.id,j.title,j.status,j.attempt,j.updated_at,json_remove(j.manifest,'$.code') AS manifest,
     json_extract(a.receipt,'$.result.preflight') AS observed, json_extract(j.manifest,'$.code')=? AS same_code
   FROM jobs j LEFT JOIN attempts a ON a.job=j.id AND a.number=j.attempt
   WHERE j.project=? AND j.capability='python.diagnostic' AND json_type(j.manifest,'$.preflight')='object'
   AND (? IS NULL OR json_extract(j.manifest,'$.preflight.snapshot')=?)
   AND (? IS NULL OR json_extract(j.manifest,'$.environmentRef')=?) ORDER BY j.updated_at DESC,j.rowid DESC`).iterate(code,projectId,snapshot??null,snapshot??null,environmentRef??null,environmentRef??null);
}
function observedChecks(row,snapshot){
 let report;
 try{report=JSON.parse(row.observed);}catch{return [];}
 if(row.status!=='succeeded'||report?.snapshot!==snapshot||!report.checks||typeof report.checks!=='object')return [];
 return Object.keys(report.checks).filter(k=>report.checks[k]===true);
}

export function findPreflightChecks(db,projectId,{snapshot,environmentRef,checks,protocol}){
 const matches=[];
 for(const row of entries(db,projectId,snapshot,environmentRef)){
  const manifest=JSON.parse(row.manifest),spec=manifest.preflight;
  if(protocol&&spec.protocol!==protocol)continue;
  if(checks&&!checks.some(key=>spec.checks.includes(key)))continue;
  const confirmed=observedChecks(row,spec.snapshot).filter(c=>spec.checks.includes(c));
  matches.push({id:row.id,title:row.title,status:row.status,attempt:row.attempt,updatedAt:row.updated_at,
   ...(spec.protocol?{protocol:spec.protocol}:{}),snapshot:spec.snapshot,environmentRef:manifest.environmentRef,planned:spec.checks,confirmed,
   receiptRef:row.attempt&&['succeeded','failed','stopped','interrupted'].includes(row.status)?'X:host-job/'+projectId+'/'+row.id+'/'+row.attempt:null});
  if(matches.length===24)break;
 }
 return matches;
}

// A shared question and a matching filename are insufficient to reuse a probe.
export function matchingPreflight(db,projectId,manifest){
 const spec=manifest.preflight;
 if(!spec)return;
 if(spec.repeatOf){
  const previous=db.prepare(`SELECT 1 FROM jobs j JOIN attempts a ON a.job=j.id
    WHERE j.id=? AND a.number=? AND j.project=? AND j.capability='python.diagnostic'
    AND json_extract(j.manifest,'$.preflight.snapshot')=? AND json_extract(j.manifest,'$.environmentRef')=?`).get(
    spec.repeatOf.id,spec.repeatOf.attempt,projectId,spec.snapshot,manifest.environmentRef);
  if(!previous)
   throw Error('复测需要本项目同一快照、环境下已经结束的诊断尝试。');
  return;
 }
 for(const row of entries(db,projectId,spec.snapshot,manifest.environmentRef,manifest.code)){
  const old=JSON.parse(row.manifest);
  if(spec.protocol!==old.preflight.protocol||(!spec.protocol&&!row.same_code))continue;
  if(!isDeepStrictEqual(old.input,manifest.input)||!manifest.outputs.every(name=>old.outputs.includes(name)))continue;
  if(['environmentId','environmentReceiptRef','environmentJobFingerprint','accelerator'].some(key=>old[key]!==manifest[key]))continue;
  if(!spec.checks.every(k=>old.preflight.checks.includes(k)))continue;
  const confirmed=new Set(observedChecks(row,spec.snapshot));
  if(['awaiting_approval','queued','running'].includes(row.status)||spec.checks.every(k=>confirmed.has(k)))return row.id;
  // A more recent failed check for these conditions supersedes older observations.
  return;
 }
}
