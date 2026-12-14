// A publication can have several locations. Fetch original bytes only from recognised archives.
const arxivId=/arxiv(?:\.org\/(?:abs|pdf|html)\/|\.)(\d{4}\.\d{4,5}(?:v\d+)?)/i;
const archives=new Set(['aclanthology.org','proceedings.mlr.press','papers.neurips.cc','proceedings.neurips.cc','openreview.net']);
const maxBytes=24*1024*1024;
async function request(url,limit=maxBytes,timeout=30000,signal){
 let response;
 const deadline=AbortSignal.timeout(timeout);
 const requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
 try{response=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:requestSignal});}
 catch(error){
  requestSignal.throwIfAborted();
  // The local host may have a working system TLS client even when Node fetch fails.
  if(!globalThis.process?.versions?.node)throw error;
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  try{
   const {stdout}=await promisify(execFile)('curl',['--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--max-redirs','4','--max-time',String(timeout/1000),'--max-filesize',String(limit),'--write-out','%{http_code}',String(url)],{encoding:'buffer',maxBuffer:limit+1024,windowsHide:true,signal:requestSignal});
   const status=Number(stdout.subarray(-3).toString());
   response=new Response(stdout.subarray(0,-3),{status});
  }catch{requestSignal.throwIfAborted();throw error;}
 }
 if(!response.ok){
  await response.body?.cancel();
  const error=Error('来源返回 HTTP '+response.status);
  error.status=response.status;
  error.retryAfter=response.headers.get('Retry-After');
  throw error;
 }
 const reader=response.body.getReader(),chunks=[];let size=0;
 for(;;){
  const {done,value}=await reader.read();if(done)break;
  size+=value.byteLength;
  if(size>limit){await reader.cancel();throw Error('原件超过本次读取上限');}
  chunks.push(value);
 }
 return new Blob(chunks);
}
function unpackAbstract(index){
 const words=[];
 for(const [word,positions] of Object.entries(index||{}))for(const i of positions)if(Number.isInteger(i)&&i>=0&&i<5000)words[i]=word;
 return words.join(' ').trim();
}
async function openAlex(query,signal){
 const url=new URL('https://api.openalex.org/works');
 url.search=new URLSearchParams({search:query,per_page:'16',select:'id,title,doi,publication_year,locations,abstract_inverted_index'});
 const response=await request(url,3000000,8000,signal);
 const data=JSON.parse(await response.text());
 return data.results.flatMap(work=>{
  const id=work.id?.match(/\/(W\d+)$/)?.[1];
  if(!id||!work.title)return [];
  const urls=(work.locations||[]).flatMap(l=>[l.pdf_url,l.landing_page_url]).filter(Boolean);
  const arxiv=[work.doi,...urls].map(u=>String(u).match(arxivId)?.[1]).find(Boolean);
  const pdfs=urls.filter(u=>{try{const p=new URL(u);return p.protocol==='https:'&&archives.has(p.hostname)&&(/\.pdf$/i.test(p.pathname)||p.pathname==='/pdf');}catch{return false;}});
  if(arxiv)pdfs.unshift('https://arxiv.org/pdf/'+arxiv);
  const [pdf,...alternatePdfs]=new Set(pdfs);
  return [{id,source:"OpenAlex",title:work.title,year:work.publication_year,url:arxiv?'https://arxiv.org/abs/'+arxiv:work.doi||work.id,pdf,alternatePdfs,abstract:unpackAbstract(work.abstract_inverted_index)}];
 });
}
function arxivPaper(identifier,title,abstract,published,source){
 if(!/^(?:\d{4}\.\d{4,5}|[a-z][\w.-]*\/\d{7})(?:v\d+)?$/i.test(identifier)||!title?.trim())return [];
 const clean=text=>(text||'').trim().replace(/\s+/g,' ');
 return [{id:'ARXIV-'+identifier.replace(/[./]/g,'-'),title:clean(title),year:Number(published?.slice(0,4))||null,
  url:'https://arxiv.org/abs/'+identifier,pdf:'https://arxiv.org/pdf/'+identifier,abstract:clean(abstract),source}];
}
async function searchArxiv(query,signal){
 const words=query.match(/[\p{L}\p{N}]+/gu)||[];
 if(!words.length)return [];
 const url=new URL('https://export.arxiv.org/api/query');
 url.search=new URLSearchParams({search_query:words.map(w=>'all:"'+w+'"').join(' AND '),max_results:'16',sortBy:'relevance'});
 const response=await request(url,3000000,10000,signal);
 const Parser=globalThis.DOMParser||(await import('@xmldom/xmldom')).DOMParser;
 const doc=new Parser().parseFromString(await response.text(),'application/xml');
 if(doc.documentElement.localName!=='feed')throw Error('arXiv 未返回论文目录');
 return Array.from(doc.getElementsByTagName('entry')).flatMap(entry=>{
  const field=key=>entry.getElementsByTagName(key)[0]?.textContent?.trim();
  const id=field('id')?.match(/^https?:\/\/arxiv\.org\/abs\/(.+)$/)?.[1];
  if(!id&&field('title')==='Error')throw Error('arXiv 暂时无法执行检索');
  return arxivPaper(id,field('title'),field('summary'),field('published'),'arXiv');
 });
}
async function searchHuggingFace(query,signal){
 const url=new URL('https://huggingface.co/api/papers/search');
 url.search=new URLSearchParams({q:query,limit:'16'});
 const response=await request(url,3000000,10000,signal);
 return JSON.parse(await response.text()).flatMap(({paper})=>
  paper?arxivPaper(paper.id,paper.title,paper.summary,paper.publishedAt,'Hugging Face Papers'):[]);
}
const retryAt=new Map();
const sources=[['OpenAlex',openAlex],['arXiv',searchArxiv],['Hugging Face Papers',searchHuggingFace]];
export async function searchPapers(query,accept=()=>true,signal,onSource){
 const failures=[];
 let empty=false;
 for(const [name,search] of sources){
  if(retryAt.get(name)>Date.now()){failures.push(name+' 限流冷却中');continue;}
  try{
   onSource?.(name);
   const hits=(await search(query,signal)).filter(accept);
   if(hits.length)return hits;
   empty=true;
  }catch(error){
   signal?.throwIfAborted();
   if(error.status===429){
    const header=error.retryAfter;
    const wait=header&&/^\d+$/.test(header)?Number(header)*1000:Date.parse(header)-Date.now();
    retryAt.set(name,Date.now()+Math.max(1000,Number.isFinite(wait)?wait:60000));
   }
   failures.push(name+' '+error.message);
  }
 }
 if(empty&&!failures.length)return [];
 throw Error('未取得论文候选。'+(empty?'部分来源未命中；':'')+failures.join('；'));
}
export async function loadPdfReader(){
 const onServer=typeof process!=='undefined'&&!!process.versions?.node;
 const pdfjs=onServer?await import('pdfjs-dist/legacy/build/pdf.mjs'):await import('./pdf.mjs');
 if(!onServer)pdfjs.GlobalWorkerOptions.workerSrc=new URL('./pdf.worker.mjs',import.meta.url).href;
 return pdfjs;
}
export async function extractPdf(bytes,signal,cacheForVersion,requestedPages){
 const pdfjs=await loadPdfReader();
 const deadline=AbortSignal.timeout(60000);
 const guard=signal?AbortSignal.any([signal,deadline]):deadline;
 guard.throwIfAborted();
 const cache=cacheForVersion?.(pdfjs.version);
 const loading=pdfjs.getDocument({data:bytes,isEvalSupported:false,useSystemFonts:true,disableFontFace:true});
 const cancelled=Promise.withResolvers();
 let cleanup;
 const destroy=()=>cleanup??=loading.destroy();
 const stop=()=>{cancelled.reject(guard.reason);destroy().catch(()=>{});};
 guard.addEventListener('abort',stop,{once:true});
 async function extract(){
  const doc=await loading.promise;
  const pages=[];
  const selected=requestedPages||Array.from({length:Math.min(doc.numPages,80)},(_,i)=>i+1);
  for(const pageNum of selected){
   if(!Number.isSafeInteger(pageNum)||pageNum<1||pageNum>doc.numPages)throw Error('本份原件找不到 PDF 第 '+pageNum+' 页，原件共 '+doc.numPages+' 页。');
   guard.throwIfAborted();
   let body=await cache?.read(pageNum);
   if(body===undefined){
    guard.throwIfAborted();
    const page=await doc.getPage(pageNum);
    try{
     const content=await page.getTextContent();
     body=content.items.map(item=>item.str?(item.str+(item.hasEOL?'\n':' ')):'').join('').trim();
     await cache?.write(pageNum,body);
    }finally{page.cleanup();}
   }
   if(body)pages.push('# PDF 第 '+pageNum+' 页\n'+body);
  }
  if(!pages.length){
   const error=Error(requestedPages?'指定 PDF 页缺少可提取的文本层':'PDF 缺少可提取的文本层');
   error.code='pdf_no_text';error.pageCount=doc.numPages;error.checkedPages=selected.length;
   throw error;
  }
  const extent=requestedPages?'仅提取指定页 '+selected.join('、')+'（原件共 '+doc.numPages+' 页）':'检查前 '+selected.length+' / '+doc.numPages+' 页';
  return {abstract:pages.join('\n\n'),coverage:'从原 PDF 提取文本，'+extent+'；保留原页码，图像及表格版式需对照 PDF。',sourceKind:'PDF 原文文本',
   pageCount:doc.numPages,textPageCount:pages.length,...(requestedPages?{extractedPages:selected}:{})};
 }
 try{return await Promise.race([extract(),cancelled.promise]);}
 catch(error){
  signal?.throwIfAborted();
  if(deadline.aborted)throw new DOMException('PDF 正文抽取超时','TimeoutError');
  throw error;
 }finally{guard.removeEventListener('abort',stop);if(!guard.aborted)await destroy();}
}
export async function openPaper(item,onPdf,signal,{cached,pageCache,pages,shareDownload}={}){
 const meta={id:item.id,title:item.title,url:item.url};
 let gap='目录未提供可读取的开放 PDF';
 const deadline=AbortSignal.timeout(60000);
 const downloadSignal=signal?AbortSignal.any([signal,deadline]):deadline;
 const urls=[item.pdf,...(Array.isArray(item.alternatePdfs)?item.alternatePdfs:[])].filter(Boolean);
 const attempts=[...new Set([...(cached?[cached.pdf]:[]),...urls])].slice(0,4);
 const retried=new Set();
 for(const pdf of attempts){
 let trusted=false;
 try{const u=new URL(pdf);trusted=u.protocol==='https:'&&(archives.has(u.hostname)||u.hostname==='arxiv.org')&&!u.username&&!u.password&&!u.port;}catch{}
 if(!trusted && !(cached && cached.pdf===pdf))continue;
  let bytes,original;
  if(cached && cached.pdf===pdf)({bytes,original}=cached);
  else{
   async function acquire(){
    let data;
    try{
     const file=await request(pdf,maxBytes,30000,downloadSignal);
     data=new Uint8Array(await file.arrayBuffer());
     if(new TextDecoder().decode(data.slice(0,5))!=='%PDF-')throw Error('返回内容不是 PDF');
    }catch(error){return {error};}
    // A storage failure must reach the caller. Only a source failure can use a mirror.
    return {bytes:data,original:onPdf?await onPdf(data,pdf):null};
   }
   const acquired=await (shareDownload?shareDownload(pdf,acquire):acquire());
   if(acquired.error){
    signal?.throwIfAborted();
    gap=acquired.error.message;
    if(deadline.aborted){gap='本次 PDF 下载超时';break;}
    if(!retried.has(pdf) && !(/HTTP 4|超过|不是 PDF/.test(gap))){
     retried.add(pdf);attempts.push(pdf);
    }
    continue;
   }
   // PDF.js may transfer its input buffer. Readers of different page ranges own their copies.
   bytes=shareDownload?acquired.bytes.slice():acquired.bytes;
   original=acquired.original;
  }
  try{
   const text=await extractPdf(bytes,downloadSignal,original&&pageCache?(version=>pageCache(original,version)):undefined,pages);
   const publicFullText=trusted&&urls.includes(pdf)&&!pages&&text.textPageCount===text.pageCount;
   return {...meta,...text,pdf,...(original?{original}:{}),...(publicFullText?{publicFullText:true}:{})};
  }catch(error){
   signal?.throwIfAborted();
   if(deadline.aborted||error.name==='TimeoutError'){
    throw Error(original&&pageCache?'PDF 正文抽取超时，已保存原件和已完成页。用同一论文 key 再次调用可接续。':'PDF 正文抽取超时。');
   }
   if(pages)throw error;
   gap=error.message;
  }
 }
 if(!item.abstract)throw Error(item.title+'：'+gap+'，也未取得摘要');
 return {...meta,abstract:item.abstract,sourceKind:'论文索引摘要',...(item.pdf?{pdf:item.pdf}:{}),source:item.source||'OpenAlex',coverage:'仅取得 '+(item.source||'OpenAlex')+' 收录的摘要。正文缺口：'+gap};
}
