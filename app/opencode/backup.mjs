import {zipSync,unzipSync,strToU8,strFromU8} from 'fflate';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createReadStream} from 'node:fs';
import {backupPapers,projectPaperSources} from '../workflow/vault.mjs';

const cap=256*1024*1024;
export async function originalProblem(home,hash,signal){
 if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))return '登记的 PDF 指纹格式无效';
 const digest=createHash('sha256');
 try{
  for await(const bytes of createReadStream(join(home,'originals',hash+'.pdf'),{signal}))digest.update(bytes);
 }catch(error){
  signal?.throwIfAborted();
  return error.code==='ENOENT'?'登记的 PDF 原件缺失':'登记的 PDF 原件无法读取';
 }
 return digest.digest('hex')===hash?null:'PDF 内容与登记指纹不符';
}

export async function backupOverview(home,project){
 const scope=backupPapers(project,{includePdf:true});
 for(const file of scope.files)file.problem=await originalProblem(home,file.hash);
 return scope;
}
function hashes(project){
 return [...new Set(projectPaperSources(project).map(p=>p.original).filter(Boolean))];
}
export async function storeOriginal(home,bytes){
 const hash=digest(bytes),dir=join(home,'originals'),target=join(dir,hash+'.pdf');
 await mkdir(dir,{recursive:true,mode:0o700});
 try{if(digest(await readFile(target))===hash)return hash;}catch(error){if(error.code!=='ENOENT')throw error;}
 const tmp=join(dir,'.'+randomUUID()+'.tmp');
 try{
  await writeFile(tmp,bytes,{flag:'wx',mode:0o600});
  await rename(tmp,target);
 }finally{await rm(tmp,{force:true});}
 return hash;
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function checkHash(value){if(!/^[a-f0-9]{64}$/.test(value))throw Error('无效的 PDF 身份。');}
// Portable goals carry research content. A restored copy starts with a fresh local identity.
export function restoreResearchGoal(goal){
 if(goal==null)return null;
 const {requirementItems,requirementRevision}=goal;
 if(requirementItems!==undefined&&(!Array.isArray(requirementItems)||requirementItems.length>12||
    requirementItems.some(id=>!Number.isSafeInteger(id)||id<1)))throw Error('备份中的目标验收条目无法读取。');
 if(requirementItems?.length?(!Number.isSafeInteger(requirementRevision)||requirementRevision<1):requirementRevision!==undefined)
  throw Error('备份中的目标验收版本无法读取。');
 if(typeof goal.objective!=='string'||!goal.objective.trim()||goal.objective.length>2000||
    typeof goal.criterion!=='string'||goal.criterion.length>600||typeof goal.note!=='string'||goal.note.length>1200||
    (goal.lastDecision!==undefined&&(typeof goal.lastDecision!=='string'||goal.lastDecision.length>700))||
    (goal.completionMode!==undefined&&!['evidence','text'].includes(goal.completionMode)))
  throw Error('备份中的科研目标无法读取。');
 const completed=goal.state==='completed';
 return {id:randomUUID(),generation:0,state:completed?'completed':'paused',objective:goal.objective,request:goal.objective,
  criterion:goal.criterion,completionMode:goal.completionMode,requirementItems:requirementItems&&[...new Set(requirementItems)].sort((a,b)=>a-b),
  requirementRevision,note:goal.note,...(goal.lastDecision?{lastDecision:goal.lastDecision}:{}),sourceTurn:null,updatedAt:new Date().toISOString()};
}
export async function backup(home,p,goal){
 const project={format:'yanxu-web/1',goal:p.goal,papers:p.papers,cp:p.cp,readingHistory:p.readingHistory};
 if(goal&&goal.state!=='off'){
  const {state,objective,criterion,completionMode,requirementItems,requirementRevision,note,lastDecision}=goal;
  project.researchGoal={state,objective,criterion,completionMode,requirementItems,requirementRevision,note,lastDecision};
 }
 // Session affinity belongs to the local runtime. Keep user measurements, including
 // identically named CSV columns, untouched.
 const body=JSON.stringify(project,function(key,value){
  if(key==='sessionScope'&&(this.draftSessionId||this.sessionId||this.draftRef))return;
  return value;
 });
 const files={'project.json':strToU8(body)};let size=files['project.json'].length;
 if(size>cap)throw Error('完整备份超过 256 MiB。');
 for(const hash of hashes(project)){
  checkHash(hash);
  const bytes=await readFile(join(home,'originals',hash+'.pdf'));
  if(digest(bytes)!==hash)throw Error('PDF 校验失败，无法生成完整备份。');
  size+=bytes.length;if(size>cap)throw Error('完整备份超过 256 MiB。');
  files['originals/'+hash+'.pdf']=[bytes,{level:0}];
 }
 return zipSync(files,{level:3});
}
export async function unpack(home,input,validate){
 let total=0;
 const files=unzipSync(input,{filter:f=>{
  if(f.name!=='project.json'&&!/^originals\/[a-f0-9]{64}\.pdf$/.test(f.name))throw Error('备份内有未知文件。');
  total+=f.originalSize;if(total>cap)throw Error('解压后的备份超过 256 MiB。');return true;
 }});
 if(!files['project.json'])throw Error('备份缺少项目清单。');
 const p=JSON.parse(strFromU8(files['project.json']));
 if(p.format!=='yanxu-web/1')throw Error('无法识别项目备份。');
 validate(p);
 const objects=hashes(p);for(const hash of objects){
  checkHash(hash);const bytes=files['originals/'+hash+'.pdf'];
  if(!bytes||digest(bytes)!==hash||strFromU8(bytes.subarray(0,5))!=='%PDF-')throw Error('备份缺少原件或 PDF 校验失败。');
 }
 for(const hash of objects)await storeOriginal(home,files['originals/'+hash+'.pdf']);
 return p;
}
