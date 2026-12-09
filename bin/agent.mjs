#!/usr/bin/env node
// Let an agent already talking to the researcher supply the model calls.
// Every scientific action and validation still goes through the research engine.
import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {canConsult} from '../app/workflow/handoff.mjs';
import {createWorkflow,needsResolution} from '../app/workflow/engine.mjs';
import {discussResearch} from '../app/workflow/discuss.mjs';
import {collectLibrary} from '../app/workflow/library-intake.mjs';
import {roles as roleTasks} from '../app/workflow/roles.mjs';
import {loadRolePolicy} from '../app/workflow/role-policy.mjs';
import {loadProject} from './project-inputs.mjs';
import {intakeLibrary,publishKnowledge} from './shared-knowledge.mjs';
import {lockRun} from './run-lock.mjs';

const ACTIONS=['reply','approve','ask','amend','correct','next','resolution','consult'];
const humanPhases=new Set(['awaiting_data','awaiting_approval','next_proposal']);
const isWaiting=phase=>humanPhases.has(phase) || needsResolution(phase);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const help=[
  'node bin/agent.mjs --project 项目.json --run 运行.json  [--library 既有运行.json]',
  'node bin/agent.mjs --run 运行.json   # 恢复当前岗位工作',
  'node bin/agent.mjs --run 运行.json --reply 回单.json   # {requestId,data}',
  'node bin/agent.mjs --run 运行.json [--ask 科研问题 | --amend 追加要求 | --correct 勘误 | --resolution 补件内容 | --consult | --approve | --next]',
  '提案确认、修订与勘误可加 --revision 版本。已有要求的修订可加 --key 要求编号。',
  'Qoder 主会话每个命令加 --route，使用 requestFile、replyFile 调度独立岗位。',
  'director 岗位由主会话处理。知识维护由共享库办理，实验和资源请求按子代理名转交。',
  'needs_role 时阅读 request.policyFiles，按 request.task 和 input 交付 data；waiting 时向研究者汇报并等待决定。'
].join('\n');

async function readJson(path){return JSON.parse(await readFile(path,'utf8'));}
async function save(path,checkpoint){
  const temp=path+'.'+randomUUID()+'.pending';
  try{
    await writeFile(temp,JSON.stringify(checkpoint,null,2)+'\n',{flag:'wx',mode:0o600});
    await rename(temp,path);
  }catch(error){
    if(error.code!=='EEXIST')await rm(temp,{force:true});
    throw error;
  }
}

async function routeRequest(path,state) {
  if(state.status!=='needs_role')return state;
  const {requestId,role,policyFiles,task,input}=state.request;
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))throw Error('运行记录中的回单身份格式无效。');
  const folder=path+'.roles';
  try{await mkdir(folder,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const info=await lstat(folder);
  if(!info.isDirectory() || (process.platform!=='win32' && (info.mode & 0o077)!==0)){
    throw Error('岗位交接目录需要为当前用户专用的普通目录：'+folder);
  }
  const requestFile=join(folder,requestId+'.request.json');
  const replyFile=join(folder,requestId+'.reply.json');
  const agent=['director','knowledge'].includes(role)?null:'research-'+role;
  await save(requestFile,{requestId,role,policyFiles,task,input,replyFile});
  return {...state,request:{requestId,role,agent,...(role==='knowledge'?{service:'shared-knowledge'}:{}),requestFile,replyFile}};
}

function describe(cp,discussion) {
  const archived=cp.database.experiments.at(-1);
  return {status:'waiting',runId:cp.runId ?? null,phase:cp.phase,round:cp.round ?? 1,
    reading:cp.outputs.read?.synthesis ?? null,plan:cp.outputs.plan ?? null,
    archive:archived?{id:archived.id,summary:archived.summary,limit:archived.limit}:null,
    next:cp.outputs.next ?? null,handoff:cp.handoff ?? null,...(discussion?{discussion}:{} )};
}
function validate(options){
  if(!options.run?.trim())throw Error('请用 --run 指定运行记录的文件位置。');
  const chosen=ACTIONS.filter(name=>options[name]!==undefined && options[name]!==false);
  if(chosen.length>1 || (chosen.length && options.project))throw Error('请单独提交一次回单、研究决定或项目清单。');
  for(const name of ['ask','amend','correct','resolution']){
    if(options[name]!==undefined && !options[name].trim())throw Error('请填写 '+name+' 的具体内容。');
  }
  if(options.revision!==undefined && (!/^[1-9]\d*$/.test(options.revision) || !Number.isSafeInteger(Number(options.revision)) ||
    !chosen.some(name=>['approve','amend','correct'].includes(name))))throw Error('--revision 需要与确认、修订或勘误配合，填写正整数。');
  if(options.key!==undefined && (!options.amend || !options.key.trim()))throw Error('--key 需要与 --amend 配合。');
  return chosen[0];
}
async function newOperation(cp,options,action,hasRun){
  if(options.library && hasRun)throw Error('在新研究首次登记材料时指定可复用的 --library。');
  if(!hasRun && !options.project)throw Error('新研究需要 --project 项目清单。');
  if(options.project){
    const project=await loadProject(options.project);
    if(!hasRun){
      const sources=await Promise.all((options.library||[]).map(readJson));
      for(const item of sources)if(item.format!=='research-flow/1')throw Error('用于复用的材料库需要指定研究运行记录。');
      return {cp:createWorkflow({experiment:project.experiment}).snapshot(),
        operation:{step:{goal:project.goal,papers:project.papers,library:intakeLibrary(project,collectLibrary(sources))}}};
    }
    // A host can export a fresh ordinary checkpoint before its first model call.
    if(cp.phase==='intake'){
      if(!Object.hasOwn(cp,'experiment') || !isDeepStrictEqual(cp.experiment,project.experiment) ||
        (cp.goal && cp.goal!==project.goal) || (cp.intakeMaterials && !isDeepStrictEqual(cp.intakeMaterials,project.papers))){
        throw Error('清单的目标、材料或实验输入与原运行不同。');
      }
      return {cp,operation:{step:{goal:project.goal,papers:project.papers,library:intakeLibrary(project)}}};
    }
    if(cp.phase!=='awaiting_data' || !project.experiment)throw Error('恢复请仅用 --run；待数据阶段可指定带实验数据的原项目清单。');
    const issued=cp.database.orders.find(order=>order.id==='K1');
    if(cp.goal!==project.goal || !isDeepStrictEqual(issued?.sourceRefs,project.papers))throw Error('补入的数据须属于原运行的研究目标及材料。');
    return {cp,operation:{step:{experiment:project.experiment}}};
  }
  if(!action){
    if(cp.phase==='intake' && !cp.intakeMaterials)throw Error('初始运行尚未保存材料，请用 --project 提供原项目清单。');
    if(needsResolution(cp.phase) && cp.handoff?.consultation?.resolved)return {cp,operation:{step:{}}};
    return {cp,operation:isWaiting(cp.phase)?null:{step:{}}};
  }
  const revision=options.revision?{expectedRevision:Number(options.revision)}:{};
  if(action==='ask')return {cp,operation:{question:options.ask.trim()}};
  if(action==='consult' && (!needsResolution(cp.phase)||!canConsult(cp.handoff)))throw Error('当前没有可转交岗位的补件。');
  if(action==='resolution' && !needsResolution(cp.phase))throw Error('当前没有等待补件的岗位。');
  const operations={
    consult:{consult:true},approve:{approve:true,...revision},next:{nextRound:true},resolution:{resolution:options.resolution},
    amend:{amendment:{text:options.amend,...(options.key?{key:options.key}:{}),...revision}},
    correct:{correction:{text:options.correct,...revision}}
  };
  return {cp,operation:{step:operations[action]}};
}

class RoleRequested extends Error {
  constructor(request,fingerprint){super('需要岗位交付');this.request=request;this.fingerprint=fingerprint;}
}
class StaleOperation extends Error {
  constructor(){super('岗位输入或规约已变化。仅用 --run 重新读取当前工作。');}
}

// An interrupted multi-call step replays accepted answers from this step only.
// Their input and policy fingerprint must match before any answer can be used.
async function advance(path,cp,operation,bridge,reply,workerReceipt){
  let answers=bridge?.answers ?? [];
  let ticket=bridge?.ticket;
  let consumed=false;
  for(;;){
    let position=0;
    async function invoke({role,task,input}){
      const {receipt:policy}=await loadRolePolicy(role,task===roleTasks.director.closeRead||task===roleTasks.director.extract);
      const fingerprint=digest({role,task,input,policy});
      let data,receipt;
      if(position<answers.length){
        const previous=answers[position];
        if(previous.fingerprint!==fingerprint)throw new StaleOperation();
        data=previous.data;receipt=previous.receipt;
      }else if(ticket && !consumed && reply){
        if(ticket.fingerprint!==fingerprint)throw new StaleOperation();
        data=reply.data;
        receipt=role==='knowledge'?workerReceipt:undefined;
        answers=[...answers,{fingerprint,data,...(receipt?{receipt}:{})}];
        consumed=true;
      }else{
        const same=ticket && !consumed && ticket.fingerprint===fingerprint;
        const requestId=same?ticket.requestId:randomUUID();
        throw new RoleRequested({requestId,role,task,input,policyFiles:[
          'app/workflow/roles/AGENTS.md','app/workflow/roles/'+role+'/AGENTS.md',...(policy.readingGuideSha256?['app/workflow/roles/knowledge/paper-reading-workflow.md']:[])
        ]},fingerprint);
      }
      position++;
      return {data,model:receipt?.model || 'host-agent',usage:receipt?.usage || {},policy};
    }
    try{
      let updated,discussion;
      if(operation.question){
        updated=await discussResearch(cp,{question:operation.question,invoke});
        discussion=updated.discussionLog.at(-1);
      }else{
        const flow=createWorkflow({checkpoint:cp,invoke});
        await flow.step(operation.step);
        updated=flow.snapshot();
      }
      if((reply && !consumed) || position!==answers.length)throw new StaleOperation();
      cp=updated;
      await save(path,cp);
      publishKnowledge(cp,path);
      if(discussion || isWaiting(cp.phase))return describe(cp,discussion);
      operation={step:{}};
      answers=[];ticket=null;reply=null;consumed=false;
    }catch(error){
      if(error instanceof StaleOperation && !reply){
        // A program upgrade may change the request between turns.
        if(answers.length){answers=[];ticket=null;continue;}
      }
      if(!(error instanceof RoleRequested))throw error;
      const {request,fingerprint}=error;
      if(reply && !consumed)throw new StaleOperation();
      const next={version:1,basis:digest(cp),operation,answers,ticket:{requestId:request.requestId,fingerprint}};
      if(!bridge || !isDeepStrictEqual(next,bridge))await save(path,{...cp,agentSession:next});
      return {status:'needs_role',runId:cp.runId ?? null,phase:cp.phase,round:cp.round ?? 1,request};
    }
  }
}

export async function runAgentCommand(options,{workerReceipt}={}) {
  const action=validate(options),path=resolve(options.run);
  await mkdir(dirname(path),{recursive:true});
  const release=lockRun(path+'.lock');
  try{
    const proceed=async(cp,operation,bridge,reply)=>{
      const state=await advance(path,cp,operation,bridge,reply,workerReceipt);
      return options.route?routeRequest(path,state):state;
    };
    const stored=await readJson(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(stored && stored.format!=='research-flow/1')throw Error('指定文件不属于正式研究运行。');
    const {agentSession:bridge,...cp}=stored || {};
    publishKnowledge(cp,path);
    const current=bridge?.version===1 && bridge.basis===digest(cp);
    if(action==='reply'){
      const reply=await readJson(options.reply);
      if(!current || !bridge.ticket || reply?.requestId!==bridge.ticket.requestId)throw Error('回单请求身份已过期或属于另一份运行。请用 --run 查看当前岗位请求。');
      if(!reply.data || typeof reply.data!=='object' || Array.isArray(reply.data) ||
        Object.keys(reply).some(key=>!['requestId','data'].includes(key)))throw Error('岗位回单只应包含 requestId 和对象形式的 data。');
      return await proceed(cp,bridge.operation,bridge,reply);
    }
    if(current){
      if(action || options.project || options.library)throw Error('当前岗位仍待回单，请先用 --run 取回原请求。');
      return await proceed(cp,bridge.operation,bridge);
    }
    const prepared=await newOperation(cp,options,action,!!stored);
    if(!prepared.operation){
      if(bridge)await save(path,prepared.cp);
      return describe(prepared.cp);
    }
    return await proceed(prepared.cp,prepared.operation);
  }finally{release();}
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const text={type:'string'},flag={type:'boolean'};
    const {values}=parseArgs({options:{run:text,project:text,reply:text,ask:text,amend:text,correct:text,
      resolution:text,revision:text,key:text,approve:flag,next:flag,consult:flag,route:flag,library:{type:'string',multiple:true},help:flag}});
    if(values.help)console.log(help);
    else console.log(JSON.stringify(await runAgentCommand(values),null,2));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
