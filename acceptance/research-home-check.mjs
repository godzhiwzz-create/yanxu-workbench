import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {selectResearch} from '../bin/research-home.mjs';
import {loadProject} from '../bin/project-inputs.mjs';

const start=fileURLToPath(new URL('../bin/start.mjs',import.meta.url));
async function runCli(args,env,dialog=[]){
  const child=spawn(process.execPath,args,{env});
  let output='',pending='',step=0;
  if(!dialog.length)child.stdin.end();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{child.kill();reject(Error('研究工作台未完成：'+output.slice(-360)));},12000);
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
      output+=chunk;pending+=chunk;
      if(step<dialog.length && pending.includes(dialog[step][0])){
        child.stdin.write(dialog[step][1]+'\n');pending='';step++;
      }
    });
    child.on('error',err=>{clearTimeout(timer);reject(err);});
    child.on('close',code=>{
      clearTimeout(timer);
      if(code!==0 || step!==dialog.length)reject(Error('研究工作台未完成：'+output.slice(-600)));
      else resolve(output);
    });
  });
}
if(process.argv[1]===start){
  globalThis.fetch=async(_url,opts)=>{
    const {input}=JSON.parse(JSON.parse(opts.body).messages[1].content);
    let data;
    if(input.materials) data={notes:input.materials.map(p=>({id:p.id,claim:'比较不同维护方法',limit:'只适用于本次材料'})),select:[input.materials[0].id],synthesis:'先评估温度解释。'};
    else if(input.notes) data={entries:input.notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'记录',tags:['温度']}))};
    else if(input.requirements)data={question:input.goal,rationale:'分开核对时段。',support:'日内温差变小',oppose:'日内温差增加',uncertain:'缺少同地点对照',expectations:input.requirements.map(r=>({key:r.key,expect:r.question}))};
    else throw Error('未预期的阶段。');
    return Response.json({model:'本地测试',choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]});
  };
}else if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=await mkdtemp(join(tmpdir(),'yanxu-home-'));
  const dataDir=join(root,'user data'),source=join(root,'notes'),goal='教室温度记录能区分通风造成的变化吗？';
  try{
    await mkdir(source);
    await writeFile(join(source,'日间.txt'),'白天每一小时记录教室温度。\n');
    await writeFile(join(source,'夜间.md'),'# 夜间记录\r\n夜间仪表没有校准。\r\n');
    await writeFile(join(source,'图.png'),'非文本材料');
    const log=[],answers=[];
    const interact=async(options,...lines)=>{answers.push(...lines);return selectResearch(options,{ask:async()=>answers.shift()??null,log:m=>log.push(m)});};
    assert.equal(await interact({dataDir},'0'),null);
    assert.match(log[0],/开始自己的研究/);
    assert(!(await readdir(root)).includes('user data'));
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('RESEARCH_')&&!['ANTHROPIC_API_KEY','OPENAI_API_KEY','DEEPSEEK_API_KEY','DASHSCOPE_API_KEY'].includes(k)));
    env.RESEARCH_CONFIG_DIR=join(root,'config');
    const initial=await runCli([start,'--data-dir',dataDir],env,[['选择 › ','0']]);
    assert.doesNotMatch(initial,/选择编号或服务名/);
    const interactive=await interact({dataDir:join(root,'interactive')},'1',goal,join(source,'夜间.md'),'');
    assert.equal((await loadProject(interactive.file)).goal,goal);
    assert.equal(interactive.existing,false);
    const prepared=await runCli([start,'--new',goal,'--paper',source,'--paper',join(source,'夜间.md'),'--prepare-only','--data-dir',dataDir],env);
    const manifest=prepared.match(/^研究清单　(.+)$/m)[1];
    const plannedRun=prepared.match(/^运行文件　(.+)$/m)[1];
    assert.doesNotMatch(prepared,/选择编号或服务名/);
    await assert.rejects(readFile(plannedRun),{code:'ENOENT'});
    const loaded=await loadProject(manifest);
    assert.equal(loaded.papers.length,2);
    assert.equal(loaded.goal,goal);assert.equal(loaded.experiment,null);
    assert.equal(loaded.papers.find(p=>p.title==='夜间').abstract,'# 夜间记录\r\n夜间仪表没有校准。\r\n');
    assert(!(await readFile(manifest,'utf8')).includes(root));
    const session=await interact({dataDir},'2','1');
    assert.equal(session.file,manifest);assert.equal(session.path,plannedRun);assert.equal(session.existing,false);
    await writeFile(join(source,'夜间.md'),'更改过的原文件');
    assert.equal((await loadProject(manifest)).papers.find(p=>p.title==='夜间').abstract,loaded.papers.find(p=>p.title==='夜间').abstract);
    const recovered=await interact({dataDir},'3',manifest);
    assert.deepEqual(recovered,session);
    await assert.rejects(interact({dataDir,newGoal:goal,papers:[join(source,'图.png')]}),/请选择/);
    assert.equal((await readdir(join(dataDir,'projects'))).length,1);
    // Drive the same public entry point with an explicit research manifest and agent-backed test responses.
    const modelEnv={...env,RESEARCH_API_KEY:'local-only-credential',RESEARCH_BASE_URL:'https://research-home.invalid/v1',RESEARCH_MODEL:'fixture'};
    await runCli(['--import',import.meta.url,start,'--project',manifest,'--data-dir',dataDir],modelEnv,[['研究者 › ','/退出']]);
    const cp=JSON.parse(await readFile(session.path));
    assert.equal(cp.goal,goal);assert.equal(cp.phase,'awaiting_data');assert.equal(cp.database.knowledge.length,2);assert.deepEqual(cp.database.experiments,[]);
    const resume=await interact({dataDir},'2','1');
    assert.equal(resume.path,session.path);assert.equal(resume.existing,true);
    const node=cp.database.knowledge.find(p=>p.title==='夜间'),ref=node.id+'@'+node.revision;
    const before=await readFile(plannedRun,'utf8');
    const reopened=await runCli([start,'--resume',plannedRun],env,[
      ['研究者 › ','/状态'],['研究者 › ','/知识库'],['研究者 › ','/证据 ['+ref+'/passage_001]'],
      ['研究者 › ','/证据 '+ref+'/reading_note'],['研究者 › ','/证据 '+ref+'/passage_999'],
      ['研究者 › ','/退出']
    ]);
    assert(reopened.includes(goal));assert.doesNotMatch(reopened,/选择编号或服务名/);
    for(const text of ['2 份已登记材料','夜间　['+ref+']','日间　[','可读范围','passage_001','出处　'+node.source,
      '位置　第 1 行','原件引用　K1#','夜间仪表没有校准。','阅读判断　比较不同维护方法','适用边界　只适用于本次材料','所选时间点没有这份已交付的原件。']){
      assert(reopened.includes(text),'缺少 '+text);
    }
    assert.equal(await readFile(plannedRun,'utf8'),before);
    console.log('通过 · 无密钥建项目与恢复运行、自有材料按版本入库、在会话里查看目录、笔记和带出处位置的原文，读操作完整保留运行记录。');
  }finally{await rm(root,{force:true,recursive:true});}
}
