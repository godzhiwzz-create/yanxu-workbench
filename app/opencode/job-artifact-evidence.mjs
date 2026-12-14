import {artifactMaterialId} from '../workflow/job-materials.mjs';
import {ArtifactRowError,structuredArtifactRows} from './structured-artifact-rows.mjs';
export {ArtifactRowError};

// Quotes physical UTF-8 text lines. Embedded CSV newlines retain their original line boundaries.
const excerptLimit = 6000;
const lowSurrogate = unit => unit >= 0xdc00 && unit <= 0xdfff;

function excerpt(text, startLine, offset, limit) {
  const separators = /\r\n|\r|\n/g;
  let lineStart = 0;
  for (let number = 1; number < startLine; number++) {
    if (!separators.exec(text) || separators.lastIndex === text.length) throw Error('起始行超出文件范围。');
    lineStart = separators.lastIndex;
  }
  let separator = separators.exec(text);
  let lineEnd = separator?.index ?? text.length;
  const start = lineStart + offset;
  if ((offset > 0 && start >= lineEnd) || lowSurrogate(text.charCodeAt(start))) throw Error('行内偏移超出可读范围。请沿上次 next 续读。');
  let endLine = startLine;
  let end, next = null;
  while (true) {
    end = Math.min(lineEnd, start + excerptLimit);
    if (lowSurrogate(text.charCodeAt(end))) end--;
    if (end < lineEnd) {
      next = {startLine:endLine, offset:end - lineStart};
      break;
    }
    if (!separator || separators.lastIndex === text.length) break;
    if (endLine - startLine + 1 === limit || separators.lastIndex >= start + excerptLimit - 1) {
      next = {startLine:endLine + 1, offset:0};
      break;
    }
    lineStart = separators.lastIndex;
    endLine++;
    separator = separators.exec(text);
    lineEnd = separator?.index ?? text.length;
  }
  return {body:text.slice(start,end), start, end, endLine, endOffset:end-lineStart, next};
}

function textContent(bytes){
  let text;
  try {
    text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  } catch {
    throw new ArtifactRowError('该产物无法按 UTF-8 文本回读。');
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) throw new ArtifactRowError('该产物含二进制控制字符，无法按文字行回读。');
  return text;
}

function fragmentRef(source,{startLine,offset,endLine,endOffset}){
  return source+'/L'+startLine+'c'+offset+'-L'+endLine+'c'+endOffset;
}

export async function jobArtifactEvidence(hostJobs,projectId,{id,attempt,name,startLine=1,offset=0,limit=20}) {
  const job = hostJobs.readReceipt(projectId,id,attempt);
  const bytes = await hostJobs.readArtifact({projectId,id,attempt,name});
  const index = job.receipt.artifacts.findIndex(file => file.name === name);
  const file = job.receipt.artifacts[index];
  const text=textContent(bytes);
  const {body,endLine,endOffset,next} = excerpt(text,startLine,offset,limit);
  const ref = fragmentRef(artifactMaterialId(job.receiptRef,index,file.sha256),{startLine,offset,endLine,endOffset});
  const heading = text ? name+' · 第 '+startLine+(startLine===endLine?'':'–'+endLine)+' 行' : name+' · 空文件';
  const evidence = {
    ref, kind:'scope',
    origin:{projectId,jobId:id,attempt,sourceRef:job.receiptRef,name,sha256:file.sha256,bytes:file.bytes,
      startLine,offset,endLine,endOffset,offsetUnit:'UTF-16'},
    data:{title:name,heading,body}
  };
  return {evidence,next};
}

export function artifactRows(hostJobs,project,rows){
  const requested=new Set(rows.map(item=>item.row));
  const documents = new Map(), fragments = new Map();
  async function openFragment(ref) {
    const evidence = project.cp.archivedEvidence?.[ref], origin = evidence?.origin;
    if (evidence?.ref !== ref || origin?.projectId !== project.id || !origin?.jobId || !origin?.sha256) throw new ArtifactRowError('先用 read_job_artifact 取本项目的原件引用。');
    const job = hostJobs.readReceipt(project.id, origin.jobId, origin.attempt);
    const index = job.receipt.artifacts.findIndex(a=>a.name===origin.name && a.sha256===origin.sha256);
    const source = artifactMaterialId(job.receiptRef,index,origin.sha256);
    if (index < 0 || origin.sourceRef!==job.receiptRef || ref!==fragmentRef(source,origin))
      throw new ArtifactRowError('所引原件与作业尝试或指纹不符。');
    if (!documents.has(source)) {
      const bytes = await hostJobs.readArtifact({projectId:project.id,id:job.id,attempt:origin.attempt,name:origin.name});
      const text=textContent(bytes);
      documents.set(source,{text,read:structuredArtifactRows(text,origin.name,requested)});
    }
    const {text,read}=documents.get(source);
    const {start,end,endLine,endOffset,body}=excerpt(text,origin.startLine,origin.offset,origin.endLine-origin.startLine+1);
    if (endLine!==origin.endLine || endOffset!==origin.endOffset || evidence.data?.body!==body)
      throw new ArtifactRowError('归档原行与实际原件不一致。');
    return {source,job,read,start,end};
  }
  return async function locate({ref,row}) {
    if(!fragments.has(ref))fragments.set(ref,await openFragment(ref));
    const {source,job,read,start,end}=fragments.get(ref);
    return {source,job,...read(row,start,end)};
  };
}
