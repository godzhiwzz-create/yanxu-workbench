import {sampleKnowledge} from './reader-fixture.mjs';
// Exercise the documented single-key entry point as a separate Node process.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const start=fileURLToPath(new URL('../bin/start.mjs',import.meta.url));
if(process.argv[1]===start){
  globalThis.fetch=async(_url,options)=>{
    const {input}=JSON.parse(JSON.parse(options.body).messages[1].content);
    let data;
    if(input.materials)data={notes:input.materials.map(({id})=>({id,claim:'应保留逐查询差异',limit:'仅覆盖该批次'})),select:['PROTOCOL'],synthesis:'用同查询配对比较响应时间。'};
    else if(input.notes)data={entries:input.notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'协议',tags:['配对']}))};
    else if(input.goal)data={question:'候选耗时的均值和逐行变化如何？',rationale:'逐行保留变慢样本。',support:'均值下降',oppose:'均值上升',uncertain:'样本不足',expectations:input.requirements.map(r=>({key:r.key,expect:r.question}))};
    else if(input.directory)data={refs:['PROTOCOL@1/reading_note']};
    else if(input.evidence)data={answer:'证据来自 [PROTOCOL@1/reading_note]。',cited:['PROTOCOL@1/reading_note']};
    else throw Error('意外调用');
    return Response.json({model:'本地验收',choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]});
  };
}else if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const dir=await mkdtemp(join(tmpdir(),'yanxu-start-'));
  function launch(inputs){
    const child=spawn(process.execPath,['--import',import.meta.url,start,'--example','--data-dir',dir],{env:{...process.env,RESEARCH_API_KEY:'',RESEARCH_BASE_URL:'',RESEARCH_PROVIDER:'',DEEPSEEK_API_KEY:'',RESEARCH_PROTOCOL:'',RESEARCH_MODEL:'',RESEARCH_CONFIG_DIR:join(dir,'settings')}});
    let output='',buffer='',next=0;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{child.kill();reject(Error('交互没有完成：'+output.slice(-400)));},10000);
      for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
        output+=chunk;buffer+=chunk;
        const item=inputs[next];
        if(item && buffer.includes(item[0])){
          next++;buffer='';child.stdin.write(item[1]+'\n');
        }
      });
      child.on('error',error=>{clearTimeout(timer);reject(error);});
      child.on('exit',code=>{
        clearTimeout(timer);
        if(code===0 && next===inputs.length)resolve(output);else reject(Error('交互未完成：'+output.slice(-400)));
      });
    });
  }
  try{
    const first=await launch([['选择编号','1'],['API 地址',''],['模型 ID',''],['隐藏输入','local-fixture-credential'],['研究者 ›','能核对哪份依据？'],['研究者 ›','/退出']]);
    assert(!first.includes('local-fixture-credential'));assert(first.includes('PROTOCOL@1/reading_note'));
    const name=(await readdir(dir)).find(f=>f.endsWith('.json'));
    const cp=JSON.parse(await readFile(join(dir,name)));
    assert.equal(cp.phase,'awaiting_approval');assert.equal(cp.discussionLog.length,1);
    assert.equal(cp.database.orders.length,1);
    const resumed=await launch([['研究者 ›','/状态'],['研究者 ›','/退出']]);
    assert(!resumed.includes('隐藏输入'));assert(resumed.includes(cp.outputs.plan.question));
    console.log('通过 · 首次交互选择服务并提供密钥，完成读取、讨论、保存；重启可直接查看原提案。');
  }finally{await rm(dir,{recursive:true,force:true});}
}
