// Inspect the actual OpenCode request sent to an isolated model endpoint, including binary image parts.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {visionReader} from '../app/opencode/visual-reading.mjs';
import {storeOriginal} from '../app/opencode/backup.mjs';
import {openHostJobs} from '../app/opencode/host-jobs.mjs';
import {projectTools} from '../app/opencode/research.mjs';
import {openRuntime} from '../app/opencode/runtime.mjs';
import {createScientificPythonJob} from '../app/opencode/scientific-python-job.mjs';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {z} from 'zod';
import {createMaterialFormats} from '../app/workflow/material-formats.mjs';
import {gridFormat,gridText} from './material-fixture.mjs';
import {createMaterialReaders} from '../app/opencode/material-readers.mjs';
import {calibrationPdf} from './reader-fixture.mjs';

const home=await mkdtemp(join(tmpdir(),'yanxu-media-'));
process.env.YANXU_LIBRARY_DIR=join(home,'library');
const project={id:'material-delivery',papers:[],cp:createWorkflow({experiment:null}).snapshot()};
const signal=AbortSignal.timeout(120000);
const jobs=openHostJobs({home,adapters:[createScientificPythonJob({getProject:()=>project})]});
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGP4L8xJEmIY1TCqYfhqAABqfhsQrPIF4gAAAABJRU5ErkJggg==','base64');
const fileMap={'pixel.png':image,'paper.pdf':Buffer.from(calibrationPdf(['First page.','Second page only.']))};
// A generated four-frame, 4 fps WebM; portable tests do not require a video encoder.
fileMap['clip.webm']=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggER7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjAuMy4xMDBXQYxMYXZmNjAuMy4xMDAWVK5rwa4BAAAAAAAAONeBAXPFiDjdiK93E/UanIEAIrWcg3VuZIiBAIaFVl9WUDmDgQEj44OEDuaygOCJsIEQuoEQmoECElTDZ9pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYwLjMuMTAwc3O1Y8CLY8WION2Ir3cT9RpnyKRFo4dFTkNPREVSRIeXTGF2YzYwLjMuMTAwIGxpYnZweC12cDkfQ7Z15OeBAKOggQAAgIJJg0IAAPAA9gA4JBwYQgAAMGAAABC///1mQACjk4EA+gCGAECSnABJQAADIAAAQkCjk4EB9ACGAECSnABKwAADIAAAQkCjk4EC7gCGAECSnABJwAADIAAAQkA=','base64');
let hasFfmpeg=true;
try{execFileSync('ffmpeg',['-version'],{stdio:'ignore'});}catch(error){if(error.code!=='ENOENT')throw error;hasFfmpeg=false;}
const routes={};
// Test-only format. Neither the job host nor either MCP tool contains a branch for it.
const formats=createMaterialFormats([
 gridFormat,
 {id:'trial-report',extensions:['labreport'],kind:'report',mediaType:'application/pdf',reader:'pdf'}
]);
const gridReader={id:'grid',description:'试用格点数据集切片',input:'text',
 location:{dataset:z.enum(['control','trial']),slice:z.number().int().min(0).max(2)},
 async read({readBytes,location}){
  const grid=JSON.parse(Buffer.from(await readBytes()).toString('utf8'));
  const value=grid[location.dataset][location.slice];
  return {type:'text',key:'grid-'+location.dataset+'-'+location.slice,heading:'格点观测',
   position:location,text:String(value),boundary:'仅所选数据集的一个格点。'};
 }
};
const readers=createMaterialReaders([gridReader]);
assert.throws(()=>createMaterialReaders([gridReader,gridReader]),/重复/);
fileMap['series.lab.grid']=Buffer.from(gridText);
fileMap['trial.labreport']=fileMap['paper.pdf'];
let byteReads=0;
const watchedJobs={...jobs,readArtifact(...args){byteReads++;return jobs.readArtifact(...args);}};
const common={home,project,hostJobs:watchedJobs,save(){},note(){},signal};
const calls=[],visualRequests=[];
let args,expectTool=true,rejectImage=false;
async function body(req){
 const chunks=[];for await(const part of req)chunks.push(part);
 return chunks.length?JSON.parse(Buffer.concat(chunks)):undefined;
}
const endpoint=createServer(async(req,res)=>{
 if(req.url.startsWith('/mcp/')){await routes[req.url.slice(5)].serve(req,res,await body(req));return;}
 const request=await body(req);
 if(req.url.startsWith('/vision/')){
  visualRequests.push({request,headers:req.headers});
  const content=JSON.stringify({observation:'图中可辨识的观察。'});
  const reply=req.url.endsWith('messages')?{content:[{type:'text',text:content}],stop_reason:'end_turn'}:{choices:[{message:{content},finish_reason:'stop'}]};
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(reply));return;
 }
 calls.push(request);
 if(rejectImage&&pixels(request).length){
  res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:{message:'Invalid API key'}}));return;
 }
 const name='yanxu_read_job_material';
 const delta=expectTool?{role:'assistant',tool_calls:[{index:0,id:'call_'+randomUUID().replaceAll('-',''),type:'function',function:{name,arguments:JSON.stringify(args)}}]}:{role:'assistant',content:'已收到回执。'};
 const reason=expectTool?'tool_calls':'stop';expectTool=false;
 res.writeHead(200,{'Content-Type':'text/event-stream'});
 for(const [d,finish_reason] of [[delta,null],[{},reason]])
  res.write('data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta:d,finish_reason}]})+'\n\n');
 res.end('data: [DONE]\n\n');
});
const pixels=request=>request.messages.flatMap(m=>(Array.isArray(m.content)?m.content:[]).filter(x=>x.type==='image_url').map(x=>x.image_url.url));
let runtime;
try{
 await new Promise(ok=>endpoint.listen(0,'127.0.0.1',ok));
 const base='http://127.0.0.1:'+endpoint.address().port;
 const text={model:'fixture',base:base+'/v1',token:'local-fixture-only',protocol:'chat-completions'};
 const vision={...text,imageInput:{projectId:project.id,session:randomUUID()}};
 const other={...project,id:'unrelated-project'};
 const custom=projectTools({...common,formats,readers,question:'核对实验指定格点的已观察值。'});
 Object.assign(routes,{custom,worker:custom.experimentServer,registryOnly:projectTools({...common,formats}),visual:projectTools({...common,imageInput:true}),text:projectTools(common),other:projectTools({...common,project:other,imageInput:true})});
 const manifest={title:'导出可核验的实验材料',environmentRef:'system',input:Object.fromEntries(Object.entries(fileMap).map(([k,v])=>[k,v.toString('base64')])),
  code:"import base64,json\nfrom pathlib import Path\nfor name,data in json.loads(Path('input.json').read_text()).items():\n    Path(name).write_bytes(base64.b64decode(data))\nPath('result.json').write_text('{}')",
  outputs:Object.keys(fileMap),timeoutSeconds:20};
 const job=jobs.request({projectId:project.id,capability:'python.experiment',role:'experiment',manifest});
 jobs.approve({projectId:project.id,id:job.id,fingerprint:job.fingerprint,expectedAttempt:0});
 let actual;
 do{signal.throwIfAborted();await wait(30);actual=jobs.get(project.id,job.id);}while(!actual.receiptRef);
 assert.equal(actual.status,'succeeded',JSON.stringify(actual.receipt));
 const locator={id:job.id,attempt:1};
 async function read(route,params){
  const response=await fetch(base+'/mcp/'+route,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'read_job_material',arguments:{...locator,...params}}})});
  const {result}=await response.json();return {error:result.isError,blocks:result.content,metadata:JSON.parse(result.isError?'null':result.content[0].text)};
 }
 async function call(route,name,args){
  const response=await fetch(base+'/mcp/'+route,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:name?'tools/call':'tools/list',params:name?{name,arguments:args}:{}})});
  return (await response.json()).result;
 }
 const materialName={name:'series.lab.grid'};
 const discovery=(await call('custom')).tools.find(t=>t.name==='read_job_material');
 const ordinary=(await call('text')).tools.find(t=>t.name==='read_job_material');
 assert.deepEqual(discovery.inputSchema,ordinary.inputSchema);
 assert.match(discovery.inputSchema.properties.location.description,/describeOnly/);
 const description=await read('custom',{...materialName,describeOnly:true});
 assert.deepEqual(description.metadata.reader.location.required,['dataset','slice']);
 assert.equal(description.metadata.formatId,'trial-grid');assert.equal(description.metadata.reader.input,'text');
 assert.equal((await read('registryOnly',materialName)).metadata.read,'metadata');
 assert.equal((await read('registryOnly',{...materialName,describeOnly:true})).metadata.reader,null);
 assert.equal((await read('custom',{...materialName,location:{dataset:'trial',slice:9}})).error,true);
 assert.equal((await read('custom',{name:'paper.pdf',location:{dataset:'trial',slice:1}})).error,true);
 assert.equal((await read('custom',{...materialName,page:2,location:{dataset:'trial',slice:1}})).error,true);
 assert.equal(byteReads,0);
 const chosen={...materialName,location:{dataset:'trial',slice:1}};
 const got=await read('custom',chosen),evidence=got.metadata.evidence;
 assert.equal(got.metadata.read,'text');assert.equal(got.blocks.length,1);assert.equal(evidence.data.body,'7');
 assert.equal(evidence.origin.reader,'grid');assert.equal(evidence.origin.slice,1);
 assert.deepEqual(evidence.origin.location,chosen.location);assert.match(evidence.data.coverage,/一个格点/);
 assert.equal(evidence.origin.projectId,project.id);assert.equal(evidence.origin.jobId,job.id);assert.equal(evidence.origin.attempt,1);
 assert.equal(evidence.origin.sha256,createHash('sha256').update(fileMap[materialName.name]).digest('hex'));
 assert.equal((await read('worker',chosen)).metadata.evidence.ref,evidence.ref);
 assert.equal((await read('other',chosen)).error,true);
 const direction=await call('custom','record_direction',{direction:'核验格点观测',mode:'proceed',requirements:['取试验组第二个值']});
 assert(!direction.isError);
 const review=await call('custom','review_direction_requirement',{revision:1,item:1,status:'supported',finding:'该格点观测为 7。',refs:[evidence.ref]});
 assert(!review.isError,JSON.stringify(review.content));
 assert.deepEqual(JSON.parse(review.content[0].text).refs,[evidence.ref]);
 // A corrected adapter can produce a different reading without overwriting what an old paper cited.
 const corrected={...gridReader,async read(context){
  const part=await gridReader.read(context);return {...part,text:part.text+' counts'};
 }};
 for(const version of [1,2]){
  routes.upgrade=projectTools({...common,formats,readers:createMaterialReaders([{...corrected,version}])});
  const updated=await read('upgrade',chosen);
  assert.match(updated.metadata.evidence.ref,new RegExp('/reader/grid/v'+version+'/'));
  assert.notEqual(updated.metadata.evidence.ref,evidence.ref);
  assert.equal(updated.metadata.evidence.data.body,'7 counts');
  const original=await call('upgrade','read_evidence',{refs:[evidence.ref]});
  assert.equal(JSON.parse(original.content[0].text)[0].data.body,'7');
 }

 const alias=await read('custom',{name:'trial.labreport',location:{page:2}});
 assert.equal(alias.metadata.read,'page_text');assert.match(alias.metadata.evidence.data.body,/Second page only/);
 const pdf=await read('text',{name:'paper.pdf',page:2});
 assert.match(pdf.metadata.evidence.data.body,/Second page only/);assert.doesNotMatch(pdf.metadata.evidence.data.body,/First page/);
 assert.equal(pdf.metadata.evidence.origin.page,2);
 assert((await read('other',{name:'paper.pdf',page:1})).error);
 assert((await read('visual',{name:'pixel.png',attempt:99})).error);
 assert.equal((await read('text',{name:'pixel.png'})).blocks.length,1);
 assert.equal((await read('text',{name:'pixel.png'})).metadata.read,'metadata');
 if(hasFfmpeg){
  const at=await read('visual',{name:'clip.webm',frameMs:251});
  assert.equal(at.metadata.read,'image_attachment',JSON.stringify(at.metadata));
  assert.equal(at.metadata.evidence.origin.frameSeconds,0.5);
  const frameBytes=Buffer.from(at.blocks[1].data,'base64');
  assert.equal(createHash('sha256').update(frameBytes).digest('hex'),at.metadata.evidence.origin.imageSha256);
  assert.equal((await read('visual',{name:'clip.webm',frameMs:2000})).metadata.read,'metadata');
 }
 const original=await storeOriginal(home,fileMap['paper.pdf']);
 project.papers.push({id:'figure-test',title:'Figure fixture',original,sourceKind:'PDF 原文文本',abstract:'Synthetic paper'});
 const readerToken='isolated-vision-credential';
 for(const protocol of ['chat-completions','anthropic-messages']){
  const config={base:base+'/vision/v1',model:'fixture-vision',token:readerToken,protocol};
  routes.relay=projectTools({...common,imageInput:true,readImage:visionReader(config,signal)});
  const material=await read('relay',{name:'pixel.png',question:'图中可见什么？'});
  assert.equal(material.blocks.length,1);assert.equal(material.metadata.read,'visual_observation');
  assert.equal(material.metadata.evidence.origin.visionModel,config.model);
  const {request,headers}=visualRequests.at(-1);
  const block=request.messages.at(-1).content[1];
  assert.equal(protocol==='anthropic-messages'?block.source.data:block.image_url.url.split(',')[1],image.toString('base64'));
  assert.equal(headers['x-api-key']||headers.authorization?.slice(7),readerToken);
  const page=await call('relay','read_paper_figure',{key:'figure-test',page:2,question:'第二页写了什么？'});
  assert(!page.isError,JSON.stringify(page.content));assert.equal(page.content.length,1);
  const {evidence}=JSON.parse(page.content[0].text);
  assert.equal(evidence.origin.original,original);assert.equal(evidence.origin.page,2);
  const recovered=await call('relay','read_evidence',{refs:[evidence.ref]});
  assert(!recovered.isError,JSON.stringify(recovered.content));assert(recovered.content[0].text.includes('图中可辨识的观察'));
  const count=visualRequests.length;
  const missing=await call('relay','read_paper_figure',{key:'figure-test',page:90,question:'哪里？'});
  assert(missing.isError);assert.equal(visualRequests.length,count);
 }
 assert(!(await call('text')).tools.some(t=>t.name==='read_paper_figure'));
 const originalPath=process.env.PATH;
 try{
  process.env.PATH=home;
  const unavailable=await read('visual',{name:'clip.webm',frameMs:0});
  assert.equal(unavailable.metadata.read,'metadata');assert.match(unavailable.metadata.boundary,/FFmpeg/);
  assert.deepEqual(unavailable.blocks.map(b=>b.type),['text']);
 }finally{process.env.PATH=originalPath;}
 args={...locator,name:'pixel.png'};
 async function chat(model,route,prompt){
  const start=calls.length;
  runtime=await openRuntime({home,project,model,endpoint:base+'/mcp/'+route,bearer:'local-fixture',signal,mark(){}});
  try{await runtime.prompt('director',prompt);}finally{await runtime.close();runtime=null;}
  return calls.slice(start);
 }
 const denied={...vision,base:base+'/denied/v1'};
 runtime=await openRuntime({home,project,model:denied,endpoint:base+'/mcp/visual',bearer:'local-fixture',signal,mark(){}});
 try{
  rejectImage=true;
  await assert.rejects(runtime.prompt('director','查看附图。',undefined,undefined,[{name:'denied.png',mime:'image/png',base64:image.toString('base64')}]),/401/);
  rejectImage=false;expectTool=false;
  const start=calls.length;
  await runtime.prompt('director','撤下图片，只讨论文字。');
  assert.equal(calls.slice(start).flatMap(pixels).length,0,'撤下的失败图片不能随下一问重发');
 }finally{rejectImage=false;expectTool=true;await runtime.close();runtime=null;}
 const visual=await chat(vision,'visual','读取本次实验产物 pixel.png。');
 const delivered=visual.flatMap(pixels);
 assert.equal(delivered.length,1,'OpenCode must deliver an image part; received '+JSON.stringify(visual.map(r=>r.messages.map(m=>[m.role,Array.isArray(m.content)?m.content.map(x=>x.type):'text']))));
 assert.equal(delivered[0],'data:image/png;base64,'+image.toString('base64'));
 const publicFiles=JSON.stringify(project);
 assert(!publicFiles.includes(image.toString('base64')));
 const visualSession=project.hostSessions.director;
 const alternate=await chat({...vision,base:base+'/alternate/v1'},'visual','此服务仅收到本轮文字。');
 assert.notEqual(visualSession,project.hostSessions.director);
 assert.deepEqual(alternate.flatMap(pixels),[]);assert(!JSON.stringify(alternate).includes(image.toString('base64')));
 const plain=await chat({...text,model:'different-text-model'},'text','本轮仅文字。');
 assert.notEqual(visualSession,project.hostSessions.director);
 assert.deepEqual(plain.flatMap(pixels),[]);
 assert(!JSON.stringify(plain).includes(image.toString('base64')));
 expectTool=true;
 const relayed=await chat(text,'relay','实验图显示什么？');
 assert.deepEqual(relayed.flatMap(pixels),[]);assert(JSON.stringify(relayed).includes('图中可辨识的观察'));
 for(const output of [JSON.stringify(project),JSON.stringify(relayed)]){
  assert(!output.includes(readerToken));assert(!output.includes(image.toString('base64')));
 }
 console.log('通过 · 独立视觉服务经两种协议收到像素，指定论文页可回引。文字模型只收到观察。');
 console.log('通过 · 真正的 OpenCode 将 PNG 原字节作为图片送达选定服务；切换文字模型隔离历史。PDF 页和视频帧保持独立定位；测试读取器按实际原件的字段取证、被方向验收使用，不增加岗位工具目录的内容。');
}finally{
 await runtime?.close();await jobs.close();await new Promise(ok=>endpoint.close(ok));await rm(home,{recursive:true,force:true});
}
