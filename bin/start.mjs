#!/usr/bin/env node
import {access,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {runResearchCommand} from './research.mjs';
import {configuredModel,resolveModelConfig} from './model-config.mjs';
import {chooseModel,modelLabel} from './provider-setup.mjs';
import {searchLibrary,searchExperiments,readEdition} from './shared-knowledge.mjs';
import {libraryCount,showEvidence,showLibrary} from './knowledge-view.mjs';

import {selectResearch,usage} from './research-home.mjs';

async function exists(path){
  try{await access(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
}
function status(cp){
  const plan=cp.outputs.plan, archive=cp.database.experiments.at(-1);
  console.log('\n研究目标　'+cp.goal+'\n第 '+(cp.round||1)+' 轮　'+cp.phase);
  console.log('研究知识库　'+libraryCount(cp)+' 份已登记材料');
  if(cp.outputs.read?.synthesis)console.log('\n阅读综合\n'+cp.outputs.read.synthesis);
  if(plan){
    console.log('\n'+(plan.id||'提案')+' v'+(plan.revision||1)+'　'+plan.question+'\n'+plan.rationale);
    for(const r of plan.expectations || [])console.log('  · '+r.expect);
    console.log('支持　'+plan.support+'\n反对　'+plan.oppose+'\n不确定　'+plan.uncertain);
  }
  if(archive)console.log('\n'+archive.id+'　'+archive.summary+'\n适用范围　'+archive.limit);
  if(cp.outputs.next)console.log('下一步　'+cp.outputs.next.question);
  if(cp.handoff)console.log('待补充　'+cp.handoff.reason+'\n'+cp.handoff.nextAction);
}
function choices(cp){
  const options=['直接输入科研问题'];
  if(cp.phase==='awaiting_approval')options.push('/修订 要求','/确认');
  else if(cp.phase==='awaiting_data')options.push('/载入 含数据的项目清单');
  else if(cp.phase==='next_proposal'){
    options.push('/勘误 内容');
    if((cp.round||1)<(cp.experiment?.batches?.length??2))options.push('/下一轮');
  }else if(cp.phase.endsWith('_hold'))options.push('/补件 说明');
  else options.push('/继续');
  return [...options,'/状态','/知识库','/共享库 关键词','/查实验 关键词','/共享证据 读本编号 [范围]','/证据 原件引用','/模型','/退出'].join('  ·  ');
}
export async function startWorkspace({project,resume,dataDir,library,newGoal,papers,example,prepareOnly,configure,help}={}){
  if(help){console.log(usage+'\n--configure 选择并保存模型连接。会话内可输入 /模型 切换。');return;}
  if(configure){
    const settings=await chooseModel();
    console.log('已保存模型连接　'+modelLabel(settings));return;
  }
  const selected=await selectResearch({project,resume,dataDir,newGoal,papers,example,prepareOnly});
  if(!selected)return;
  const {file,path,existing}=selected;
  if(existing && library?.length)throw Error('论文库在新运行首次登记材料时选定。请使用新的 --data-dir 创建运行。');
  let model=await configuredModel();
  if(!model && !process.stdin.isTTY && process.env.RESEARCH_API_KEY)model=resolveModelConfig();
  if(!model && !existing)model=await chooseModel();
  const options={modelConfig:model,log:()=>{}};
  console.log('研序 · 科研负责人\n模型　'+modelLabel(model)+'\n运行文件　'+path);
  let cp;
  if(existing)cp=JSON.parse(await readFile(path,'utf8'));
  else ({state:cp}=await runResearchCommand({project:file,out:path,...(library?.length?{library}:{})},options));
  status(cp);
  for(;;){
      console.log('\n'+choices(cp));
      const io=createInterface({input:process.stdin,output:process.stdout});
      let line;
      try{line=await Promise.race([io.question('研究者 › '),new Promise(resolve=>io.once('close',()=>resolve(null)))]);}
      finally{io.close();}
      if(line===null)break;
      line=line.trim();
      if(!line)continue;
      if(line==='/退出' || line==='/quit')break;
      if(line==='/状态'){status(cp);continue;}
      let temp;
      try{
        if(/^\/共享库(?:\s|$)/u.test(line)){console.log(searchLibrary(line.slice(4).trim()).map(r=>r.title+'　'+r.ref).join('\n') || '无匹配读本。');continue;}
        if(/^\/共享证据(?:\s|$)/u.test(line)){const [ref,scope]=line.slice(5).trim().split(/\s+/u);console.log(JSON.stringify(readEdition(ref,scope),null,2));continue;}
        if(/^\/查实验(?:\s|$)/u.test(line)){console.log(JSON.stringify(searchExperiments(line.slice(4).trim()),null,2));continue;}
        if(line==='/知识库'){showLibrary(cp);continue;}
        if(/^\/证据(?:\s|$)/u.test(line)){showEvidence(cp,line.slice(3));continue;}
        if(line==='/模型'){
          model=await chooseModel({previous:model});options.modelConfig=model;
          console.log('当前模型　'+modelLabel(model));continue;
        }
        const values={resume:path};
        if(line==='/确认'){values.approve=true;values.revision=String(cp.outputs.plan?.revision||1);}
        else if(line==='/下一轮')values.next=true;
        else if(line==='/继续'){
          if(['awaiting_data','awaiting_approval','next_proposal'].includes(cp.phase) || cp.phase.endsWith('_hold'))throw Error('请选择当前阶段的操作。');
        }else if(line.startsWith('/载入 '))values.project=resolve(line.slice(4).trim());
        else if(/^\/(修订|勘误|补件)\s+/u.test(line)){
          const [,name,body]=line.match(/^\/(修订|勘误|补件)\s+([\s\S]+)$/u);
          temp=await mkdtemp(join(tmpdir(),'yanxu-note-'));
          const note=join(temp,'input.txt');await writeFile(note,body,{mode:0o600});
          values[{修订:'amend',勘误:'correct',补件:'resolution'}[name]]=note;
          if(name==='修订')values.revision=String(cp.outputs.plan?.revision||1);
        }else if(line.startsWith('/'))throw Error('未识别的命令。可直接输入科研问题。');
        else values.ask=line;
        if(!options.modelConfig){model=await chooseModel();options.modelConfig=model;}
        const result=await runResearchCommand(values,options);
        cp=result.state;
        if(values.ask)console.log('\n科研负责人\n'+cp.discussionLog.at(-1).answer);
        else status(cp);
      }catch(error){
        console.error(error.message);
        if(await exists(path))cp=JSON.parse(await readFile(path,'utf8'));
      }finally{if(temp)await rm(temp,{recursive:true,force:true});}
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const {values}=parseArgs({options:{configure:{type:'boolean'},new:{type:'string'},paper:{type:'string',multiple:true},example:{type:'boolean'},'prepare-only':{type:'boolean'},project:{type:'string'},resume:{type:'string'},'data-dir':{type:'string'},library:{type:'string',multiple:true},help:{type:'boolean'}}});
    await startWorkspace({configure:values.configure,newGoal:values.new,papers:values.paper,example:values.example,prepareOnly:values['prepare-only'],project:values.project,resume:values.resume,dataDir:values['data-dir'],library:values.library,help:values.help});
  }catch(error){console.error(error.message);process.exitCode=1;}
}
