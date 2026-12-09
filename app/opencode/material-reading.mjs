import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {jobMaterials} from '../workflow/job-materials.mjs';
import {materialFormats} from '../workflow/material-formats.mjs';
import {materialReaders,materialImageLimit} from './material-readers.mjs';
import {keepEvidence} from './evidence-cache.mjs';
import {imageToolResult,shortText} from './tool-server.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

// Separate OpenCode histories when a page, service, model or account's image permission changes.
export function visualSession(model,projectId){
 const consent=model?.imageInput;
 if(!consent||consent.projectId!==projectId||typeof consent.session!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(consent.session))return '';
 return hash(JSON.stringify([consent.routing==='auto'?'auto':consent.session,projectId,model.provider,model.protocol,model.base,model.model,model.token]));
}

export function registerMaterialReading(register,{project,hostJobs,save,signal,imageInput,readImage,formats=materialFormats,readers=materialReaders},supplied,materialReads){
 register('read_job_material','回读本项目成功作业实际交付的材料。describeOnly 可查询文件可用的读取器和定位参数。默认文字模型只收文本和文件信息。表述判断时注明实际获得的页、片段或画面。',{
  id:shortText,attempt:z.number().int().positive(),name:shortText,describeOnly:z.boolean().optional(),
  // The model discovers only the selected file's locator, independent of the number of installed readers.
  location:z.record(z.string(),z.unknown()).optional().describe('按本文件读取器给定的字段定位；describeOnly 返回对应的对象 schema。'),
  question:z.string().trim().min(1).max(500).optional().describe('需从图中核实的具体问题。'),
  page:z.number().int().positive().optional(),
  offset:z.number().int().nonnegative().optional(),frameMs:z.number().int().min(0).max(86400000).optional()
 },async({id,attempt,name,describeOnly,location,question,...legacy})=>{
  const job=hostJobs.readReceipt(project.id,id,attempt);
  const material=jobMaterials(job,formats).find(entry=>entry.name===name);
  if(!material)throw Error('该次成功作业未交付这份材料。');
  const format=formats.resolve(material.name),reader=readers.get(format.reader);
  const origin={projectId:project.id,jobId:id,attempt,sourceRef:job.receiptRef,name,sha256:material.sha256,bytes:material.bytes};
  const inputTypes=imageInput&&!readImage?['text','image']:['text'];
  const metadata=(boundary,position)=>({...position,read:'metadata',formatId:format.id,kind:material.kind,inputTypes,origin,boundary});
  if(describeOnly)return {...metadata('仅查看文件与读取能力。'),reader:reader?{id:reader.id,version:reader.version,description:reader.description,input:reader.input,location:reader.schema}:null};
  if(location!==undefined&&Object.keys(legacy).length)throw Error('location 与旧版 page、offset、frameMs 只需使用一套。');
  // An explicit zero offset was accepted with legacy non-PDF calls.
  if(legacy.offset===0&&legacy.page===undefined)delete legacy.offset;
  const params=location??legacy;
  if(!reader){
   if(Object.keys(params).length)throw Error('该材料还没有可接受定位参数的读取器。');
   return metadata('仅文件信息。文本产物可用 read_job_artifact 回读。');
  }
  const needsImage=reader.input==='image'&&!imageInput;
  if(needsImage&&!Object.keys(params).length)return metadata('当前会话使用文字输入，仅回读文件信息；尚未向模型传入画面。');
  const parsed=reader.locator.safeParse(params);
  if(!parsed.success)throw Error(reader.description+'的定位参数不匹配。可用字段为 '+(Object.keys(reader.schema.properties).join('、')||'无')+'。用 describeOnly 可查看字段约束。');
  if(needsImage)return metadata('当前会话使用文字输入，仅回读文件信息；尚未向模型传入画面。');

  let source;
  function readBytes(){
   signal?.throwIfAborted();
   return source??=hostJobs.readArtifact({projectId:project.id,id,attempt,name});
  }
  const part=await reader.read({material,location:parsed.data,readBytes,signal});
  signal?.throwIfAborted();
  if(part.type==='metadata')return metadata(part.boundary,part.position);
  if(!source)throw Error('材料读取器须先回读已登记的原件。');
  await source;
  signal?.throwIfAborted();
  if(typeof part.key!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(part.key)||!part.heading||typeof part.heading!=='string')throw Error('读取器没有提供有效的证据位置。');
  function retain(suffix,position,body){
   const facts={...position,...origin};
   const provenance={...facts,reader:reader.id,readerVersion:reader.version,formatId:format.id,location:parsed.data};
   const data={title:name,heading:part.heading,body};
   if(part.boundary&&!reader.legacyRefs)data.coverage=part.boundary;
   const archive=project.cp.archivedEvidence||{};
   function matches(saved){
    return saved?.kind==='scope'&&isDeepStrictEqual(saved.data,data)&&
     Object.entries(reader.legacyRefs?facts:provenance).every(([k,v])=>isDeepStrictEqual(saved.origin?.[k],v));
   }
   // Original releases used page and frame identifiers. Keep them if the reading still matches.
   const oldRef=material.id+'/'+suffix;
   let ref=oldRef;
   if(!reader.legacyRefs||(archive[oldRef]&&!matches(archive[oldRef]))){
    const fragment=JSON.stringify([suffix,provenance,data,part.boundary],(_,v)=>
     v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    const fingerprint=createHash('sha256').update(fragment).digest('base64url');
    ref=material.id+'/reader/'+reader.id+'/v'+reader.version+'/'+fingerprint;
   }
   const evidence={ref,kind:'scope',origin:provenance,data};
   if(!archive[ref])keepEvidence(project,save,{[ref]:evidence});
   else if(!matches(archive[ref]))throw Error('同一片段引用已有不同的原件记录。');
   supplied?.add(ref);materialReads.add(ref);return evidence;
  }
  if(part.type==='text'&&typeof part.text==='string'&&part.text.length<=6000){
   const evidence=retain(part.key,part.position,part.text);
   return {read:part.read||'text',inputTypes,evidence,next:part.next??null,boundary:part.boundary};
  }
  if(part.type==='image'&&reader.input==='image'&&imageInput&&part.bytes instanceof Uint8Array&&part.bytes.length>0&&
     part.bytes.length<=materialImageLimit&&['image/png','image/jpeg'].includes(part.mime)){
   const bytes=Buffer.from(part.bytes),imageSha256=hash(bytes);
   if(readImage){
    const {observation,model}=await readImage(part.mime,bytes,question);
    const evidence=retain(part.key+'-vision-'+hash(JSON.stringify([imageSha256,model,question,observation])),
     {...part.position,imageSha256,mediaType:part.mime,visionModel:model},observation);
    return {read:'visual_observation',inputTypes,evidence,boundary:'读图模型对该画面的观察。精确数值宜核对原始记录。'};
   }
   const evidence=retain(part.key+'-'+imageSha256,{...part.position,imageSha256,mediaType:part.mime},'回读定位与指纹。需观察内容时用 read_job_material 再取该画面。');
   return imageToolResult({read:'image_attachment',inputTypes,evidence,boundary:part.heading+'附于工具回执。仅在实际收到画面后描述其内容，若传输端省略画面请保留缺口。'},part.mime,bytes);
  }
  throw Error('读取器返回的片段超过支持范围或与模型输入权限不符。');
 });
}
