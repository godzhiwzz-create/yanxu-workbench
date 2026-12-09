#!/usr/bin/env node
import {readFile,writeFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {runAgentCommand} from './agent.mjs';
import {callRole} from '../app/workflow/model.mjs';
import {configuredModel,connectModel,resolveModelConfig} from './model-config.mjs';
import {searchQuestions,acceptQuestionUnits,missingUnits,acceptReaderArticle,readerAssignment,missingArticles,searchLibrary,searchExperiments,readEdition,publishKnowledge,reviseReading} from './shared-knowledge.mjs';
import {authorKnowledge} from '../app/workflow/reader-article.mjs';
import {lockRun} from './run-lock.mjs';

// Pull the current knowledge assignment from the run, keeping research dialogue outside the request.
export async function handleKnowledgeWork(run,invoke){
  const path=resolve(run),unlock=lockRun(path+'.knowledge.lock');
  try{
    const state=await runAgentCommand({run:path,route:true});
    const request=state.request;
    if(request?.service!=='shared-knowledge')throw Error('这份运行当前没有待处理的知识维护请求。');
    const packet=JSON.parse(await readFile(request.requestFile,'utf8'));
    const generate=invoke || (async assignment=>{
      const config=await configuredModel() || resolveModelConfig();
      return callRole(assignment,await connectModel(config));
    });
    const response=await generate({role:'knowledge',task:packet.task,input:packet.input});
    const temporary=request.replyFile+'.'+randomUUID()+'.pending';
    try{
      await writeFile(temporary,JSON.stringify({requestId:request.requestId,data:response.data}),{flag:'wx',mode:0o600});
      await rename(temporary,request.replyFile);
    }finally{await rm(temporary,{force:true});}
    return await runAgentCommand({run:path,route:true,reply:request.replyFile},
      {workerReceipt:{model:response.model || 'knowledge-worker',usage:response.usage || {}}});
  }finally{unlock();}
}
async function writeMissing(refs){
  let model;
  for(const ref of refs){
    const edition=readEdition(ref,null,{directory:true});
    if(edition.article&&edition.questionUnits?.length&&!edition.correction?.pendingQuestions.length)continue;
    model??=await connectModel(await configuredModel()||resolveModelConfig());
    const {article,units,articleRanges}=await authorKnowledge(readerAssignment(ref),task=>callRole(task,model),edition.article,edition.questionUnits);
    acceptQuestionUnits(ref,units);
    if(!edition.article)acceptReaderArticle(ref,{article},articleRanges);
  }
}
const help='知识库 · write-notes [版本编号] | questions 科研问题 | search [关键词] | experiments [关键词] | read 读本编号 [范围] | revise 原读本编号 更正.json | import 已有运行.json | work 待办理运行.json';
export async function knowledgeCommand(argv){
  const {positionals}=parseArgs({args:argv,allowPositionals:true});
  const [action,arg,scope]=positionals;
  if(!action)return help;
  if(action==='questions')return searchQuestions(positionals.slice(1).join(' '));
  if(action==='write-notes'){const refs=arg?[arg]:[...new Set([...missingUnits(),...missingArticles()])];await writeMissing(refs);return {remaining:new Set([...missingUnits(),...missingArticles()]).size};}
  if(action==='search')return searchLibrary(positionals.slice(1).join(' '));
  if(action==='experiments')return searchExperiments(positionals.slice(1).join(' '));
  if(action==='read' && arg && positionals.length<=3)return readEdition(arg,scope);
  if(action==='revise' && arg && scope && positionals.length===3){const ref=reviseReading(arg,JSON.parse(await readFile(scope,'utf8')));await writeMissing([ref]);return {ref};}
  if(action==='work' && arg && positionals.length===2)return handleKnowledgeWork(arg);
  if(action==='import' && arg && positionals.length===2){
    const path=resolve(arg),cp=JSON.parse(await readFile(path,'utf8'));
    if(cp.format!=='research-flow/1' || !cp.database?.orders?.some(o=>o.id==='K1' && o.status==='accepted' && o.report?.materials?.length))throw Error('运行中没有可导入的已验收读本。');
    publishKnowledge(cp,path);
    return {imported:true,run:cp.runId??cp.audit?.[0]?.at};
  }
  throw Error(help);
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(await knowledgeCommand(process.argv.slice(2)),null,2));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
