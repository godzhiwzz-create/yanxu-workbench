import '../workflow/model-transport.js';
import {createServer} from 'node:http';
import apiDescription from '../../docs/openapi.json' with {type:'json'};
import {randomUUID} from 'node:crypto';
import {existsSync,createReadStream,statSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join,extname,resolve,sep} from 'node:path';
import {backup,backupOverview,unpack,storeOriginal,restoreResearchGoal} from './backup.mjs';
import {forkResearch} from '../workflow/vault.mjs';
import {includeReaderArticles} from '../storage/shared-knowledge.mjs';
import {workbenchLibrary} from './workbench-library.mjs';
import {experimentBoard} from '../workflow/experiment-board.mjs';
import {jobMaterials} from '../workflow/job-materials.mjs';
import {executionTask} from './execution-task.mjs';
import {decorateProjectJobs} from './workbench-jobs.mjs';
import {validId,WorkbenchError} from './workbench-errors.mjs';

const statuses={
 invalid_request:400,invalid_serial:400,forbidden:403,not_found:404,
 method_not_allowed:405,stale_project:409,project_busy:409,run_incomplete:409,
 payload_too_large:413,unsupported_media:415
};
const staticTypes = {
 '.html': 'text/html',
 '.js': 'text/javascript',
 '.mjs': 'text/javascript',
 '.css': 'text/css',
 '.json': 'application/json',
 '.png': 'image/png',
 '.csv': 'text/csv; charset=utf-8',
 '.txt': 'text/plain; charset=utf-8',
 '.md': 'text/plain; charset=utf-8',
 '.zip': 'application/zip'
};
const reply=(res,status,data)=>{
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
 res.end(JSON.stringify(data));
};

async function readBytes(req,limit){
 const chunks=[];
 let size=0;
 function check(length){
  if(length<=limit)return;
  req.resume();
  throw new WorkbenchError('payload_too_large','请求超过 '+limit/(1024*1024)+' MiB。');
 }
 check(Number(req.headers['content-length']||0));
 for await(const chunk of req.iterator({destroyOnReturn:false})){
  size+=chunk.length;check(size);chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}
async function readJson(req,limit){
 const bytes=await readBytes(req,limit);
 try{return JSON.parse(bytes.toString('utf8'));}
 catch{throw new WorkbenchError('invalid_request','请求正文需要有效的 JSON。');}
}
function projectId(value){
 if(!validId(value))throw new WorkbenchError('invalid_request','需要有效的项目 id。');
 return value;
}
function rejectMethod(res,allowed){
 res.setHeader('Allow',allowed);
 throw new WorkbenchError('method_not_allowed','此接口需要 '+allowed+' 请求。');
}
export function createWorkbenchHttp({home,web,store,runs,getOrigin,hostJobs,formats}){
 let lastBoard;
 function getProject(url,options){
  const project=store.get(projectId(url.searchParams.get('id')));
  if(!project)throw new WorkbenchError('not_found','项目不存在。');
  return hostJobs?decorateProjectJobs(project,hostJobs,options):project;
 }
 function owner(id){
  projectId(id);if(!store.serial(id))throw new WorkbenchError('not_found','项目不存在。');return id;
 }
 function attempt(value,minimum=1){
  const n=typeof value==='number'||(typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value))?Number(value):NaN;
  if(!Number.isSafeInteger(n)||n<minimum)throw new WorkbenchError('invalid_request','需要有效的作业尝试编号。');return n;
 }
 const handlers={
  getApiDescription:()=>apiDescription,
  testModelConnection:({body})=>globalThis.ResearchModelTransport.testConnection(body),
  listHostJobs:({url})=>hostJobs.list(owner(url.searchParams.get('id'))),
  listConversationReceipts:({url})=>hostJobs.conversationReceipts(owner(url.searchParams.get('id'))),
  confirmConversationReceiptVisible({body}){
   if(Object.keys(body).some(key=>!['projectId','id','attempt','operation'].includes(key)))
    throw new WorkbenchError('invalid_request','展示确认只接收项目、作业、尝试和操作编号。');
   const {projectId,id,attempt,operation}=body;
   return hostJobs.confirmReceiptVisible({projectId:owner(projectId),id,attempt,operation});
  },
  readConversationResult:({body})=>{
   const {projectId,model,...ticket}=body;
   return runs.reviewReceipt({...ticket,projectId:owner(projectId)},model);
  },
  getHostJob:({url})=>{
   const id=owner(url.searchParams.get('id'));
   const job=hostJobs.get(id,projectId(url.searchParams.get('job')));
   const dependencies=(job.dependencies||[]).map(dep=>dep.capability==='python.environment'
    ? {...dep,manifest:hostJobs.get(id,dep.id).manifest} : dep);
   return {...job,dependencies,materials:jobMaterials(job,formats)};
  },
  readHostJobReceipt:({url})=>{
   const receipt=hostJobs.readReceipt(owner(url.searchParams.get('id')),projectId(url.searchParams.get('job')),attempt(url.searchParams.get('attempt')));
   return {...receipt,materials:jobMaterials(receipt,formats)};
  },
  async downloadHostArtifact({url,res}){
   const name=url.searchParams.get('name');
   const bytes=await hostJobs.readArtifact({projectId:owner(url.searchParams.get('id')),id:projectId(url.searchParams.get('job')),attempt:attempt(url.searchParams.get('attempt')),name});
   res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name),'Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(bytes);
  },
  approveHostJob:({body})=>{
   const ticket={projectId:owner(body.projectId),id:projectId(body.id),fingerprint:body.fingerprint};
   return Object.hasOwn(body,'dependencies')
    ? hostJobs.approveWithDependencies({...ticket,expectedAttempt:body.expectedAttempt,dependencies:body.dependencies})
    : hostJobs.approve(ticket);
  },
  retryHostJob:({body})=>hostJobs.retry({projectId:owner(body.projectId),id:projectId(body.id),fingerprint:body.fingerprint,expectedAttempt:attempt(body.expectedAttempt,0)}),
  stopHostJob:({body})=>hostJobs.stop({projectId:owner(body.projectId),id:projectId(body.id),expectedAttempt:attempt(body.expectedAttempt,0)}),
  getSidebar:()=>store.sidebar.read(),
  updateSidebar:({body})=>store.sidebar.update(body),
  listProjects:({url})=>url.searchParams.get('view')==='list'?store.list(true):store.list(false).map(p=>decorateProjectJobs(p,hostJobs)),
  getProject:({url})=>getProject(url),
  getExecutionTask:({url})=>{
   const turn=url.searchParams.get('turn');
   if(!/^(current|Q[1-9]\d*)$/.test(turn||''))throw new WorkbenchError('invalid_request','需要研究者发言编号，如 Q1。');
   return executionTask(store.get(owner(url.searchParams.get('id'))),hostJobs,turn);
  },
  getExperimentBoard:({url})=>{
   const id=projectId(url.searchParams.get('id')),activity=runs.workerActivity(id);
   // Polling an unchanged board must not re-read the project's papers or research transcript.
   const jobs=hostJobs?.list(id)||[];
   const key=JSON.stringify([id,store.serial(id),activity,jobs]);
   if(lastBoard?.key!==key)lastBoard={key,view:experimentBoard(getProject(url,{evidence:false}),activity)};
   return lastBoard.view;
  },
  getReplyFeedback:({url})=>store.getFeedback(projectId(url.searchParams.get('id'))),
  setReplyFeedback:({body})=>store.setFeedback(projectId(body.id),body.turnId,body.rating),
  readLibrary:({url})=>workbenchLibrary({ref:url.searchParams.get('ref'),scope:url.searchParams.get('scope'),store,home,hostJobs}),
  getResearchGoal:({url})=>runs.goalStatus(owner(url.searchParams.get('id'))),
  controlResearchGoal:({body})=>{
   if(Object.keys(body).some(k=>!['id','action','model','objective'].includes(k)))
    throw new WorkbenchError('invalid_request','目标操作含有未声明字段。');
   return runs.controlGoal({...body,id:owner(body.id)});
  },
  getRunStatus:({url})=>runs.status(projectId(url.searchParams.get('id'))),
  getBackupOverview:({url})=>backupOverview(home,getProject(url,{evidence:false})),
  async exportProject({url,res}){
   const project=getProject(url,{history:true});
   const bytes=await backup(home,includeReaderArticles(project),store.getGoal(project.id));
   res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="yanxu-project.zip"','Cache-Control':'no-store'});
   res.end(Buffer.from(bytes));
  },
  readOriginal({originalHash,res}){
   const file=join(home,'originals',originalHash+'.pdf');
   if(!existsSync(file))throw new WorkbenchError('not_found','本机没有这份原件，备份仍可回读已登记的分段。');
   res.writeHead(200,{'Content-Type':'application/pdf','X-Content-Type-Options':'nosniff'});
   createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  },
  async storePdf({body}){
   if(body.subarray(0,5).toString()!=='%PDF-')throw new WorkbenchError('invalid_request','无效 PDF。');
   return {hash:await storeOriginal(home,body)};
  },
  async restoreProject({body}){
   const id=randomUUID();
   const restored=await unpack(home,body,p=>store.validate({...p,id}));
   const project={id,goal:restored.goal,papers:restored.papers,cp:forkResearch(restored.cp,id)};
   store.persistProject(project,undefined,restoreResearchGoal(restored.researchGoal),restored.readingHistory);
   return project;
  },
  saveProject:({body})=>runs.saveProject(body),
  async runOperation({url,body,res}){
   if(url.searchParams.get('background')!=='1')return runs.run(body);
   reply(res,202,await runs.admit(body));
  },
  stopPaperBatch({body}){runs.stopBatch(projectId(body.id));return {};},
  stopDelegation({body}){
   if(typeof body.ref!=='string'||!/^X:delegation\/[a-f0-9]{64}$/.test(body.ref)||Object.keys(body).some(key=>!['id','ref'].includes(key)))
    throw new WorkbenchError('invalid_request','需要项目 id 和目标岗位委托的完整回执引用。');
   return runs.stopDelegation(owner(body.id),body.ref);
  },
  stopOperation({body}){
   if(body.op!==undefined&&!validId(body.op))throw new WorkbenchError('invalid_request','停止操作需要有效的 op。');
   runs.stop(projectId(body.id),body.op);return {};
  }
 };
 // Public methods, request media types and byte limits come from the published contract.
 const routes=new Map();
 for(const [path,methods] of Object.entries(apiDescription.paths)){
  const operations=new Map();
  for(const [method,operation] of Object.entries(methods)){
   if(!operation.operationId)continue;
   const handler=handlers[operation.operationId];
   if(!handler)throw Error('公共接口缺少实现：'+operation.operationId);
   const request=operation.requestBody;
   operations.set(method.toUpperCase(),{handler,media:request&&Object.keys(request.content)[0],limit:request?.['x-max-bytes']});
  }
  routes.set(path,operations);
 }
 return createServer(async(req,res)=>{
  try{
   const origin=getOrigin();
   if(req.headers.host!==new URL(origin).host)throw new WorkbenchError('forbidden','主机地址无效。');
   const url=new URL(req.url,origin),path=url.pathname;
   if(path==='/internal/tools'){
    const tools=runs.tools((req.headers.authorization||'').replace(/^Bearer /,''));
    if(!tools)throw new WorkbenchError('forbidden','需要本次运行的工具身份。');
    if(req.method!=='POST')rejectMethod(res,'POST');
    await tools.serve(req,res,await readJson(req,96*1024*1024));return;
   }
   if(req.headers.origin&&req.headers.origin!==origin)throw new WorkbenchError('forbidden','请求来源与工作台不一致。');
   const originalHash=/^\/originals\/([a-f0-9]{64})\.pdf$/.exec(path)?.[1];
   if(path.startsWith('/api/')||originalHash){
    const route=routes.get(originalHash?'/originals/{hash}.pdf':path);
    if(!route)throw new WorkbenchError('not_found','工作台接口不存在。');
    const operation=route.get(req.method);
    if(!operation)rejectMethod(res,[...route.keys()].join(', '));
    const {media,limit,handler}=operation;
    let body;
    if(media){
     const received=req.headers['content-type']?.split(';')[0].trim().toLowerCase();
     if(received!==media)throw new WorkbenchError('unsupported_media','接口需要 '+media+'。');
     if(media==='application/json'){
      body=await readJson(req,limit);
      if(body===null||typeof body!=='object'||Array.isArray(body))throw new WorkbenchError('invalid_request','请求正文需要 JSON 对象。');
     }else body=await readBytes(req,limit);
    }
    const result=await handler({res,url,body,originalHash});
    if(!res.headersSent)reply(res,200,result);
    return;
   }
   if(req.method!=='GET'&&req.method!=='HEAD'){reply(res,405,{});return;}
   const file=resolve(web,'.'+decodeURIComponent(path.endsWith('/')?path+'index.html':path));
   if(!file.startsWith(web+sep)||!existsSync(file)||!statSync(file).isFile()){reply(res,404,{});return;}
   res.setHeader('Content-Type',staticTypes[extname(file)]||'application/octet-stream');
   res.setHeader('X-Content-Type-Options','nosniff');
   if(['index.html','workbench.html'].includes(file.slice(web.length+1))){
    res.end((await readFile(file,'utf8')).replace('<html lang="zh-CN">','<html lang="zh-CN" data-host="opencode">'));return;
   }
   createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  }catch(error){
   if(res.headersSent){res.end();return;}
   if(['ERR_SQLITE_ERROR','EACCES','EEXIST','ENOSPC','EROFS','ENOTDIR','EISDIR','EIO','ENOENT'].includes(error.code)){
    reply(res,500,{code:'storage_error',error:'工作台数据读写失败。'});return;
   }
   const code=error instanceof WorkbenchError?error.code:'invalid_request';
   reply(res,statuses[code]||400,{code,error:error.message});
  }
 });
}
