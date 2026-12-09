import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {loadPdfReader} from '../research/literature.mjs';
import '../workflow/model-transport.js';

export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

export function visionReader(config,signal,fallback){
 if(!config)return;
 return async (mime,bytes,question)=>{
  const result=await globalThis.ResearchModelTransport.observeImage(
   config,fallback,
   {mime,base64:bytes.toString('base64')},question||'描述可见的实验结果，保留可辨认的标签、单位和限制。',signal);
  signal.throwIfAborted();
  return result;
 };
}

export async function paperPageImage(home,original,page,signal){
 if(!/^[a-f0-9]{64}$/.test(original||''))throw Error('尚无可定位的 PDF 原件。请先取得该版原文。');
 let bytes;
 try{bytes=await readFile(join(home,'originals',original+'.pdf'),{signal});}
 catch(error){if(error.code==='ENOENT')throw Error('本机缺少该版 PDF 原件。');throw error;}
 if(digest(bytes)!==original)throw Error('PDF 内容与登记指纹不符。');
 const pdfjs=await loadPdfReader();
 const guard=AbortSignal.any([signal,AbortSignal.timeout(45000)]);
 guard.throwIfAborted();
 const loading=pdfjs.getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:true,disableFontFace:true,maxImageSize:32000000});
 const cancel=()=>{void loading.destroy().catch(()=>{});};
 guard.addEventListener('abort',cancel,{once:true});
 try{
  const doc=await loading.promise;
  if(page>doc.numPages)throw Error('页码超过这份 PDF 的总页数 '+doc.numPages+'。');
  const source=await doc.getPage(page);
  const size=source.getViewport({scale:1});
  const viewport=source.getViewport({scale:Math.min(2,1800/Math.max(size.width,size.height))});
  const surface=doc.canvasFactory.create(Math.max(1,Math.ceil(viewport.width)),Math.max(1,Math.ceil(viewport.height)));
  try{
   await source.render({canvas:surface.canvas,canvasContext:surface.context,viewport}).promise;
   guard.throwIfAborted();
   return surface.canvas.toBuffer('image/jpeg',88);
  }finally{doc.canvasFactory.destroy(surface);}
 }finally{guard.removeEventListener('abort',cancel);await loading.destroy();}
}
