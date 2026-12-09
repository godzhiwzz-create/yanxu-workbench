import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
export const scientificReceiptSchema='yanxu.scientific/v1';

// Scientific receipt v1 is optional. The producer supplies observed identity;
// the host computes delivery from independent sources before storing the receipt.
// An altered reference would point at a different object. Omit private or oversized identities.
const field=(value,limit=120)=>typeof value==='string'&&value.length>0&&activityExcerpt(value,undefined,limit)===value?value:null;
const sha256=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function observedExecution(identity){
 const environmentRef=field(identity?.environmentRef);
 if(!environmentRef)return null;
 const runtimeName=field(identity.runtimeName,48),runtimeVersion=field(identity.runtimeVersion,64);
 return {environmentRef,runtimeName,runtimeVersion,interpreterRef:field(identity.interpreterRef,300),
  environmentReceiptRef:field(identity.environmentReceiptRef,300),binarySha256:sha256(identity.binarySha256)?identity.binarySha256:null,
  ...(runtimeName==='Python'?{pythonVersion:runtimeVersion}:{})};
}
function namedCount(names){
 return Array.isArray(names)&&names.every(name=>typeof name==='string'&&name.trim())&&new Set(names).size===names.length?names.length:null;
}
function publishedCount(artifacts){
 if(!Array.isArray(artifacts)||!artifacts.every(file=>Number.isSafeInteger(file?.bytes)&&file.bytes>=0&&sha256(file.sha256)))return null;
 return namedCount(artifacts.map(file=>file.name));
}
function generatedCount(result){
 const count=result?.generatedFileCount,names=result?.generatedFiles;
 if(count!==undefined&&(!Number.isSafeInteger(count)||count<0))return null;
 if(names===undefined)return count??null;
 const listed=namedCount(names);
 return count===undefined||count===listed?listed:null;
}
export function finalizeScientificReceipt(receipt,manifestJson){
 if(receipt?.scientific?.schema!==scientificReceiptSchema)return receipt;
 const manifest=JSON.parse(manifestJson);
 return {...receipt,scientific:{schema:scientificReceiptSchema,execution:observedExecution(receipt.scientific.execution),delivery:{
  declaredCount:namedCount(manifest.outputs),publishedCount:publishedCount(receipt.artifacts),
  reportedGeneratedCount:generatedCount(receipt.result)
 }}};
}

// The manifest records what was requested. Only the attempt receipt records what actually ran and shipped.
export const scientificFactColumns=`
 json_type(a.receipt,'$.scientific') AS scientificType,
 CASE WHEN json_extract(a.receipt,'$.scientific.schema')='${scientificReceiptSchema}'
 THEN json_extract(a.receipt,'$.scientific') END AS scientificEnvelope,
 CASE WHEN json_type(a.receipt,'$.interpreter')='object' THEN json_extract(a.receipt,'$.interpreter') END AS observedInterpreter,
 CASE WHEN json_type(j.manifest,'$.outputs')='array' THEN json_array_length(j.manifest,'$.outputs') END AS declaredFiles,
 CASE WHEN json_type(a.receipt,'$.artifacts')='array' THEN json_array_length(a.receipt,'$.artifacts') END AS publishedFiles,
 CASE WHEN json_type(a.receipt,'$.result.generatedFileCount')='integer' THEN json_extract(a.receipt,'$.result.generatedFileCount') END AS reportedFiles,
 CASE WHEN json_type(a.receipt,'$.result.generatedFiles')='array' THEN json_extract(a.receipt,'$.result.generatedFiles') END AS reportedFileList`;

export function scientificFacts(row){
 if(row.scientificType){
  const envelope=JSON.parse(row.scientificEnvelope);
  return envelope?.delivery?{execution:envelope.execution,delivery:envelope.delivery}:{};
 }
 // Historical Python receipts predate the versioned, language-independent format.
 if(!['python.experiment','python.diagnostic'].includes(row.capability))return {};
 const identity=row.observedInterpreter?JSON.parse(row.observedInterpreter):null;
 const execution=identity&&typeof identity.ref==='string' ? {
  environmentRef:identity.ref,pythonVersion:identity.pythonVersion??null,interpreterRef:identity.interpreterRef??null,
  binarySha256:identity.binarySha256??null,environmentReceiptRef:identity.receiptRef??null
 }:null;
 const filenames=row.reportedFileList?JSON.parse(row.reportedFileList):null;
 const listCount=filenames?.every(name=>typeof name==='string'&&name.trim())&&new Set(filenames).size===filenames.length?filenames.length:null;
 const count=Number.isSafeInteger(row.reportedFiles)&&row.reportedFiles>=0?row.reportedFiles:null;
 const reportedGeneratedCount=count!==null&&listCount!==null&&count!==listCount?null:(count??listCount);
 return {execution,delivery:{declaredCount:row.declaredFiles,publishedCount:row.publishedFiles,reportedGeneratedCount}};
}

// The job ledger retains complete originals. A model gets compact observations and
// discoverable result series, with branch failures visible even after a CPU fallback.
export function resultOverview(result){
 const issues=[],series=[],observations=[];
 let visited=0;
 function visit(value,path,depth){
  if(depth>8||++visited>4096)return;
  if(Array.isArray(value)){
   if(series.length<12)series.push({path,count:value.length});
   return;
  }
  if(value&&typeof value==='object'){
   for(const [key,child] of Object.entries(value)){
    if(visited>=4096)break;
    if(key.length>80||/passw(?:or)?d|secret|token|credential|private|cookie|api.?key|^env$|authorization/i.test(key))continue;
    visit(child,path?path+'.'+key:key,depth+1);
   }
  }else if(typeof value==='string'&&value.trim()&&/error|failure|reason|exception|fallback|failed|错误|失败/i.test(path)){
   if(issues.length<8)issues.push({path:activityExcerpt(path,null,120),message:activityExcerpt(value,null,260)});
  }else if(observations.length<12&&(typeof value==='boolean'||Number.isFinite(value))){
   observations.push({path:activityExcerpt(path,null,120),value});
  }
 }
 visit(result,'',0);
 return {issues,series:series.map(item=>({...item,path:activityExcerpt(item.path,null,120)})),observations};
}

export function modelReceipt(receipt){
 if(receipt?.result===undefined)return receipt;
 const {result,...rest}=receipt;
 if(JSON.stringify(result).length<=1600)return receipt;
 return {...rest,resultOverview:resultOverview(result),resultTruncated:true};
}
