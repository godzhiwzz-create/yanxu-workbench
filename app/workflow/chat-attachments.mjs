import './model-transport.js';

export const attachmentLimit=12;
export const imageByteLimit=4*1024*1024;
const signatures={'image/png':'iVBORw0KGgo','image/jpeg':'/9j/','image/webp':'UklGR'};

export function checkedAttachments(items,papers){
 if(items===undefined)return [];
 if(!Array.isArray(items)||items.length>attachmentLimit)throw Error('每次最多添加 12 个附件。');
 for(const item of items){
  if(item?.kind==='document'&&papers.some(p=>p.id===item.id))continue;
  if(item?.kind!=='image'||typeof item.name!=='string'||!item.name.trim()||item.name.length>255||
   !Object.hasOwn(signatures,item.mime)||typeof item.base64!=='string'||!item.base64.startsWith(signatures[item.mime])||
   item.base64.length>4*Math.ceil(imageByteLimit/3)||!/^[a-zA-Z0-9+/]+={0,2}$/.test(item.base64)||
   item.mime==='image/webp'&&atob(item.base64.slice(0,16)).slice(8)!=='WEBP')throw Error('附件无效，请选择可读取的文档或 4 MiB 以内的 PNG、JPEG、WebP 图片。');
 }
 return items;
}
export function documentAttachment(paper){
 return {kind:'document',id:paper.id,name:paper.title,...(paper.sourceKind==='PDF 原页'?{pageCount:paper.pageCount,coverage:paper.coverage,readTool:'read_paper_figure'}:{})};
}
export async function readAttachments(items,papers,model,fallback,question,signal,note){
 const context=[];
 for(const item of checkedAttachments(items,papers)){
  signal.throwIfAborted();
  if(item.kind==='document'){
   context.push(documentAttachment(papers.find(p=>p.id===item.id)));continue;
  }
  note('正在查看「'+item.name+'」');
  const result=await globalThis.ResearchModelTransport.observeImage(model,fallback,item,question,signal);
  context.push({kind:'image',name:item.name,...result});
 }
 return context;
}
