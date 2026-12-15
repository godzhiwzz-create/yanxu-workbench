// Only untrusted document bytes enter the bounded text worker. No server paths,
// credentials, executable payloads or application objects are passed to it.
import {Worker} from 'node:worker_threads';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {digest,put,read,requireThat} from './project.mjs';

export function localFile(root,name,max=8*1024*1024) {
  requireThat(typeof name==='string' && name.length<=512 && realpathSync(root)===root,'需项目相对路径');
  let p=root;
  const parts=name.split('/');
  for(const [i,s] of parts.entries()){
    requireThat(/^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*$/u.test(s) && !/[. ]$/.test(s),'不能跨目录或访问隐藏文件');
    p=join(p,s);
    const stat=lstatSync(p,{throwIfNoEntry:false});
    requireThat(stat && (i===parts.length-1 ? stat.isFile() && stat.nlink===1 && stat.size<=max : stat.isDirectory()),'文件缺失、过大或为链接，请核对项目相对路径');
  }
  requireThat(realpathSync(p)===p,'不是项目原件');
  return readFileSync(p);
}

function extract(bytes,signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./paper-worker.mjs',import.meta.url),{workerData:new Uint8Array(bytes),
      execArgv:[],env:{},stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:320}});
    worker.stdout.resume(); worker.stderr.resume();
    const abort=()=>{void worker.terminate();};
    const timer=setTimeout(abort,45000);
    signal.addEventListener('abort',abort,{once:true});
    worker.once('message',pages=>{resolve(pages);abort();});
    const fail=()=>reject(Error('无法提取 PDF 文本层，按原页核对或使用宿主提供的阅读工具'));
    worker.once('error',fail);
    worker.once('exit',()=>{clearTimeout(timer); signal.removeEventListener('abort',abort); fail();});
  });
}

export function pageText({lines,labels},n){
  const vertical=labels.filter(x=>x[2]);
  const strip=vertical.length ? ['旋转文本及邻近数值（PDF 左下原点 x,y,角度,文本。位置相近不证明对应关系）',
    ...labels.filter(([x,,angle])=>angle || vertical.some(([left])=>Math.abs(left-x)<=5)).map(row=>row.join(','))]:[];
  return ['[p'+n+']',...strip,...lines].join('\n');
}

export function projectPages(pages, numbers, query='') {
  requireThat(Array.isArray(numbers) && numbers.length<=600 && numbers.every(n=>Number.isInteger(n)&&n>0&&n<=pages.length),'页码从 1 开始，不能超出原件页数');
  requireThat(typeof query==='string' && query.length<=100,'检索词过长');
  const needle=query.trim().toLowerCase(), hits=[];
  requireThat(needle || numbers.length<=6,'一次最多直接读六页，可改用关键词查全文');
  const selection=numbers.length?[...new Set(numbers)]:pages.map((_,i)=>i+1);
  for(const n of selection){
    const page=pages[n-1], lines=pageText(page,n).split('\n');
    if(needle) {
      const rows=new Set();
      for(let i=1;i<lines.length;i++) if(lines[i].toLowerCase().includes(needle))
        for(let j=Math.max(1,i-2);j<=Math.min(i+2,lines.length-1);j++) rows.add(j);
      if(rows.size)hits.push([lines[0],...Array.from(rows,i=>lines[i])].join('\n'));
    } else if(numbers.length) hits.push(lines.join('\n'));
    else {
      const sections=page.lines.filter(s=>/^(?:table|fig(?:ure)?\.?|[0-9]+(?:\.[0-9]+)*\.?)\s+[^0-9]/i.test(s)&&s.length<150);
      hits.push('p'+n+' '+(sections.join(' · ')||page.lines.find(s=>s.length>15)||'请看原页').slice(0,135));
    }
  }
  const body=hits.join('\n');
  const limit=numbers.length||needle?7600:2700;
  return {excerpt:body.slice(0,limit),truncated:body.length>limit};
}

// A page-level negative test, never a claim of semantic equivalence.
export function witness(page,values) {
  requireThat(Array.isArray(values)&&values.length>0&&values.length<=12,'请列出本页要核对的原值');
  const tokens=s=>s.match(/[+\-−]?\d+(?:[.,]\d+)*/g)??[];
  const visible=new Set([...page.lines,...page.labels.map(l=>l[3])].flatMap(tokens));
  return values.filter(v=>{
    requireThat(typeof v==='string' && v.length<=32 && tokens(v).length===1 && /^[+\-−]?\d+(?:[.,]\d+)*%?$/.test(v),'每项填写一个原始数字，可带百分号');
    return !visible.has(tokens(v)[0]);
  });
}

export class Reader {
  #cache=new Map();
  async open(root,file,signal) {
    requireThat(typeof file==='string' && /\.pdf$/i.test(file),'请使用项目内 PDF 相对路径');
    const bytes=localFile(root,file,64*1024*1024);
    const sha=digest(bytes), key=root+'\0'+sha;
    if(!this.#cache.has(key)){
      const pending=extract(bytes,signal);
      this.#cache.set(key,pending);
      if(this.#cache.size>8)this.#cache.delete(this.#cache.keys().next().value);
      pending.catch(()=>{if(this.#cache.get(key)===pending)this.#cache.delete(key);});
    }
    const pages=await this.#cache.get(key);
    signal.throwIfAborted();
    return {sha,pages};
  }
  async lookup(root,{file,pages:numbers,query},signal,authorize) {
    const {sha,pages}=await this.open(root,file,signal);
    const result=projectPages(pages,numbers,query);
    const path='knowledge/sources/'+sha+'/pages.txt';
    const content=pages.map((p,i)=>pageText(p,i+1)).join('\n\n')+'\n';
    authorize();
    requireThat(digest(localFile(root,file,64*1024*1024))===sha,'原件已变更，请重新查页');
    let source=null;
    if(Buffer.byteLength(content)<=2*1024*1024){
      const old=read(root,path);
      if(old===null)put(root,path,content);
      if(old===null||old===content)source=path;
    }
    return {file,sha,source,pageCount:pages.length,...result,
      note:'仅文本层。图表以原页及坐标为准，摘录截断时按页或关键词细查。'+(source?' 同一原件共用此提取稿。':' 提取稿过大或有冲突，未覆盖原文件。')};
  }
}
