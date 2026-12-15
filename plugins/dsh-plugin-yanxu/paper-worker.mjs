// PDF text layer only. Never install canvas shims in the host process.
import {parentPort,workerData} from 'node:worker_threads';
globalThis.DOMMatrix ??= class { constructor() {} };
const pdf = await import('./pdf.min.mjs');
pdf.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs',import.meta.url).href;
const loading = pdf.getDocument({data:workerData,verbosity:0,disableFontFace:true,isEvalSupported:false,
  useSystemFonts:false,useWorkerFetch:false,enableXfa:false,stopAtErrors:true});
try {
  const doc = await loading.promise;
  if (doc.numPages>600) throw Error('too large');
  const pages=[];
  let size=0;
  for (let n=1; n<=doc.numPages; n++) {
    const page=await doc.getPage(n);
    const {items}=await page.getTextContent();
    const lines=[],labels=[];
    let line='', last;
    const flush=()=>{if(line.trim()) lines.push(line.trim()); line='';};
    for (const item of items) {
      if (!item.transform) continue;
      const [a,b,,,x,y]=item.transform;
      const angle=Math.round(Math.atan2(b,a)*180/Math.PI);
      const str=item.str.trim();
      if (str && (angle || (/^[\d.,%+\-−±]+$/.test(str) && str.length<32))) {
        labels.push([Math.round(x),Math.round(y),angle,str]);
      }
      if (angle) {flush();last=null; continue;}
      if (last && Math.abs(last.y-y)>Math.max(2,item.height*0.45)) flush();
      if (line && str && last && x-last.end>item.height*0.18) line+=' ';
      line+=item.str;
      last={y,end:x+item.width};
      if(item.hasEOL)flush();
    }
    flush();
    labels.sort((a,b)=>a[0]-b[0]||b[1]-a[1]);
    size+=JSON.stringify({lines,labels}).length;
    if(size>7_000_000) throw Error('too large');
    pages.push({lines,labels});
    page.cleanup();
  }
  parentPort.postMessage(pages);
} finally { await loading.destroy(); }
