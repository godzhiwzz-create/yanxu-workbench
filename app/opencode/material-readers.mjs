import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {z} from 'zod';
import {extractPdf} from '../research/literature.mjs';

const run=promisify(execFile);
export const materialImageLimit=4*1024*1024;

async function extractFrame(bytes,mime,milliseconds,signal){
 const dir=await mkdtemp(join(tmpdir(),'yanxu-frame-'));
 try{
  const path=join(dir,'source');
  await writeFile(path,bytes,{mode:0o600,signal});
  // Report the actual first frame at/after the requested time on the video's relative presentation timeline.
  const filter='setpts=PTS-STARTPTS,select=gte(t\\,'+(milliseconds/1000)+'),showinfo,scale=w=min(iw\\,1280):h=min(ih\\,1280):force_original_aspect_ratio=decrease';
  const {stdout,stderr}=await run('ffmpeg',['-nostdin','-hide_banner','-loglevel','info','-protocol_whitelist','file',
   '-f',mime==='video/mp4'?'mov':'matroska','-i',path,'-map','0:v:0','-an','-sn','-dn','-vf',filter,
   '-frames:v','1','-f','image2pipe','-c:v','png','pipe:1'],{encoding:'buffer',timeout:20000,maxBuffer:materialImageLimit,windowsHide:true,signal});
  const time=/\bn:\s*0\s+pts:\s*-?\d+\s+pts_time:\s*([-+.\deE]+)/.exec(stderr.toString());
  if(!stdout.length||!time||!Number.isFinite(Number(time[1])))return {unavailable:'指定时间点之后没有取得可定位的画面。'};
  return {bytes:stdout,frameSeconds:Number(time[1])};
 }catch(error){
  signal?.throwIfAborted();
  return {unavailable:error.code==='ENOENT'?'当前执行主机未找到可选的 FFmpeg，无法抽取视频帧。':
    '此次抽帧未完成。请核对视频编码、时间点或单帧大小。'};
 }finally{await rm(dir,{recursive:true,force:true});}
}

const pdfReader={
 id:'pdf',description:'PDF 指定页文字',input:'text',
 location:{page:z.number().int().positive(),offset:z.number().int().nonnegative().optional()},
 async read({location:{page,offset=0},readBytes,signal}){
  const bytes=await readBytes();
  let result;
  try{result=await extractPdf(Uint8Array.from(bytes),signal,undefined,[page]);}
  catch(error){
   if(error.message==='指定 PDF 页缺少可提取的文本层')return {type:'metadata',boundary:error.message,position:{requestedPage:page}};
   throw error;
  }
  const body=result.abstract.split('\n').slice(1).join('\n');
  const splitsCharacter=n=>body.charCodeAt(n)>=0xdc00&&body.charCodeAt(n)<=0xdfff;
  if(offset>=body.length||splitsCharacter(offset))throw Error('offset 无法定位该页的完整字符，请沿 next 续读。');
  let end=Math.min(body.length,offset+6000);
  if(splitsCharacter(end))end--;
  return {type:'text',key:'pdf-p'+page+'c'+offset+'-'+end,read:'page_text',position:{page,offset,endOffset:end,offsetUnit:'UTF-16'},
   heading:'PDF 第 '+page+' 页',text:body.slice(offset,end),next:end<body.length?{page,offset:end}:null,boundary:result.coverage};
 }
};
const imageReader={
 id:'image',description:'静态 PNG 或 JPEG 原图',input:'image',location:{},
 async read({material,readBytes}){
  const mime=material.mediaType;
  if(material.bytes>materialImageLimit||!['image/png','image/jpeg'].includes(mime))
   return {type:'metadata',boundary:'此入口支持 4 MiB 以内的静态 PNG/JPEG。'};
  const image=Buffer.from(await readBytes());
  const matches=mime==='image/png'?image.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&!image.includes(Buffer.from('acTL')):
    image[0]===255&&image[1]===216&&image[2]===255;
  if(!matches)return {type:'metadata',boundary:'原件格式与可读取的静态图片不符。'};
  return {type:'image',key:'image',heading:'原图',bytes:image,mime};
 }
};
const videoReader={
 id:'video',description:'按毫秒定位视频，取一帧',input:'image',
 location:{frameMs:z.number().int().min(0).max(86400000)},
 async read({material,location:{frameMs},readBytes,signal}){
  const frame=await extractFrame(await readBytes(),material.mediaType,frameMs,signal);
  const position={requestedFrameMs:frameMs};
  if(frame.unavailable)return {type:'metadata',boundary:frame.unavailable,position};
  return {type:'image',key:'frame-'+frameMs,heading:'视频第 '+frame.frameSeconds+' 秒的单帧',
   position:{...position,frameSeconds:frame.frameSeconds},bytes:frame.bytes,mime:'image/png'};
 }
};

// Readers are trusted modules installed with the application. The host supplies one verified file and its locator.
export function createMaterialReaders(additions=[]){
 const byId=new Map(),builtins=[pdfReader,imageReader,videoReader];
 for(const reader of [...builtins,...additions]){
  if(typeof reader.id!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(reader.id)||byId.has(reader.id))throw Error('材料读取器编号无效或重复：'+reader.id);
  if(!reader.description||!['text','image'].includes(reader.input)||typeof reader.read!=='function'||!reader.location)throw Error('材料读取器缺少输入、定位或读取约定：'+reader.id);
  const version=reader.version??1;
  if(!Number.isSafeInteger(version)||version<1)throw Error('材料读取器需要正整数版本：'+reader.id);
  const locator=z.strictObject(reader.location).describe(reader.id+' · '+reader.description);
  byId.set(reader.id,Object.freeze({...reader,version,legacyRefs:builtins.includes(reader),locator,schema:z.toJSONSchema(locator,{target:'draft-7',io:'input'})}));
 }
 return Object.freeze({get:id=>byId.get(id)});
}
export const materialReaders=createMaterialReaders();
