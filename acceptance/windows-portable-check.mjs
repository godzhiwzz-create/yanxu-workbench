// Run the actual Explorer launcher from an extracted ZIP without installed developer tools.
import assert from 'node:assert/strict';
import {checkSiteLinks} from './site-links.mjs';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';

// This branch runs in the ZIP's node.exe. Resolve product modules from the extracted app.
async function checkPackagedJobs(home){
  const load=name=>import(pathToFileURL(join(process.cwd(),'app','opencode',name)).href);
  const {openHostJobs}=await load('host-jobs.mjs');
  const {createScientificPythonJob}=await load('scientific-python-job.mjs');
  await mkdir(home);
  const jobs=openHostJobs({home,adapters:[createScientificPythonJob({getProject:()=>null})]});
  const projectId='portable-science';
  function submit(manifest){
    const job=jobs.request({projectId,role:'experiment',capability:'python.experiment',manifest});
    assert.equal(job.status,'awaiting_approval');
    assert.equal(job.manifest.code,manifest.code);
    return jobs.approve({projectId,id:job.id,fingerprint:job.fingerprint});
  }
  async function waitFor(job,accept){
    const deadline=Date.now()+45_000;
    while(true){
      const current=jobs.get(projectId,job.id);
      if(await accept(current))return current;
      if(current.receiptRef || Date.now()>=deadline)throw Error(current.status+' · '+(current.receipt?.reason||current.title));
      await sleep(75);
    }
  }
  try{
    const code=[
      'import json, os, statistics',
      'from pathlib import Path',
      "values=json.loads(Path('input.json').read_text(encoding='utf-8'))['values']",
      'in_job=False',
      "if os.name=='nt':",
      '    import ctypes',
      '    from ctypes import wintypes as w',
      '    check=ctypes.windll.kernel32.IsProcessInJob',
      '    check.argtypes=[w.HANDLE,w.HANDLE,ctypes.POINTER(w.BOOL)]',
      '    assigned=w.BOOL()',
      '    assert check(w.HANDLE(-1),None,ctypes.byref(assigned))',
      '    in_job=bool(assigned.value)',
      "Path('结果.csv').write_bytes(('average\\n'+str(statistics.mean(values))+'\\n').encode())",
      "Path('result.json').write_text(json.dumps({'average':statistics.mean(values),'samples':len(values),'inJob':in_job}),encoding='utf-8')"
    ].join('\n');
    const job=submit({title:'三次测量的均值',code,input:{values:[2,4,6]},environmentRef:'system',outputs:['结果.csv'],timeoutSeconds:30});
    await waitFor(job,current=>current.status==='succeeded');
    const {receipt}=jobs.readReceipt(projectId,job.id,job.attempt);
    assert.deepEqual(receipt.result,{average:4,samples:3,inJob:process.platform==='win32'});
    assert.equal(receipt.interpreter.platform,process.platform);
    const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
    assert.equal(receipt.interpreter.binarySha256,digest(await readFile(process.env.YANXU_BUNDLED_PYTHON)));
    assert.equal(receipt.sourceSha256,digest(code));
    assert.equal(String(await jobs.readArtifact({projectId,id:job.id,attempt:job.attempt,name:'结果.csv'})),'average\n4\n');

    // Stop a running process with a live descendant. A stopped ledger alone cannot pass this check.
    const marker=join(home,'后代心跳');
    const ticking=[
      'import json,subprocess,sys,time',
      'from pathlib import Path',
      "path=json.loads(Path('input.json').read_text(encoding='utf-8'))['marker']",
      'child="import sys,time; f=open(sys.argv[1],\'ab\',buffering=0)\\nwhile True:f.write(b\'.\');time.sleep(.05)"',
      "subprocess.Popen([sys.executable,'-I','-S','-c',child,path])",
      'time.sleep(60)'
    ].join('\n');
    const running=submit({title:'停止整个实验进程树',code:ticking,input:{marker},timeoutSeconds:60});
    await waitFor(running,async current=>current.status==='running' && (await stat(marker).catch(()=>({size:0}))).size>=4);
    jobs.stop({projectId,id:running.id,expectedAttempt:running.attempt});
    await waitFor(running,current=>current.status==='stopped');
    const finalSize=(await stat(marker)).size;
    await sleep(550);
    assert.equal((await stat(marker)).size,finalSize,'停止实验后子进程仍在写入');
  }finally{await jobs.close();}
}

if(process.argv[2]==='--check-packaged-jobs'){
  await checkPackagedJobs(process.argv[3]);
  process.exit(0);
}

const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(join(tmpdir(),'yanxu-win-check-'));
const destination=join(temp,'测试 Windows App');
let workbench;
let calls=0;
const modelServer=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req) chunks.push(chunk);
  const request=JSON.parse(Buffer.concat(chunks));
  const answer=request.messages.at(-1)?.role==='tool';
  const name=request.tools?.find(tool=>tool.function?.name==='yanxu_project_state')?.function.name;
  const call=name&&!answer;
  if(call) calls++;
  const delta=call?{role:'assistant',tool_calls:[{index:0,id:'call_state',type:'function',function:{name,arguments:'{}'}}]}:{role:'assistant',content:'已核对项目状态。'};
  const reason=call?'tool_calls':'stop';
  const packet={id:'test',model:'test',created:1};
  if(request.stream){
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const [part,finish] of [[delta,null],[{},reason]]){
      res.write('data: '+JSON.stringify({...packet,object:'chat.completion.chunk',choices:[{index:0,delta:part,finish_reason:finish}]})+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  }else{
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({...packet,object:'chat.completion',choices:[{index:0,message:delta,finish_reason:reason}]}));
  }
});
try{
  await mkdir(destination);
  // System.IO.Compression uses Windows Unicode paths on all system locales.
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem;",
    "$zip = [IO.Compression.ZipFile]::OpenRead($env:YANXU_BUILD_ARCHIVE);",
    "try { if (!$zip.GetEntry('Yanxu/Start-Yanxu.cmd')) { throw 'Missing portable ZIP entry' } } finally { $zip.Dispose() };",
    "[IO.Compression.ZipFile]::ExtractToDirectory($env:YANXU_BUILD_ARCHIVE, $env:YANXU_BUILD_DESTINATION)"
  ],{stdio:'inherit',env:{...process.env,YANXU_BUILD_ARCHIVE:join(root,'dist','Yanxu-Windows-x64.zip'),YANXU_BUILD_DESTINATION:destination}});
  const site=join(destination,'Yanxu','项目介绍');
  const links=await checkSiteLinks(site);
  for (const file of ['assets/workbench-composer.png','assets/workbench-models.png','downloads/research-team.zip','downloads/yanxu-source.zip']) {
    assert(links.has(file), 'Missing offline site link: '+file);
    assert.deepEqual(await readFile(join(site,file)),await readFile(join(root,'dist','pages',file)));
  }
  const windows=process.env.SystemRoot;
  const system=join(windows,'System32');
  const exe=join(system,'cmd.exe');
  const env={
    SystemRoot:windows,ComSpec:exe,PATH:[system,windows].join(';'),TEMP:temp,TMP:temp,USERPROFILE:temp,
    PORT:'0',YANXU_OPENCODE_HOME:join(temp,'新课题'),YANXU_LIBRARY_DIR:join(temp,'论文库'),
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1'
  };
  const portablePython=join(destination,'Yanxu','runtime','python','python.exe');
  const isolated=join(temp,'课题 环境');
  execFileSync(portablePython,['-I','-m','venv',isolated],{env,windowsHide:true,timeout:120_000});
  const identity=JSON.parse(execFileSync(join(isolated,'Scripts','python.exe'),['-I','-c',
    'import sys,pip,ssl,sqlite3,json; print(json.dumps([sys.version_info[:2],sys.base_prefix,sys.prefix,pip.__version__]))'
  ],{env,encoding:'utf8',windowsHide:true}));
  assert.deepEqual(identity[0],[3,12]);
  assert.equal(identity[1].toLowerCase(),join(destination,'Yanxu','runtime','python').toLowerCase());
  assert.equal(identity[2].toLowerCase(),isolated.toLowerCase());
  assert.ok(identity[3]);
  execFileSync(join(destination,'Yanxu','runtime','node.exe'),[
    fileURLToPath(import.meta.url),'--check-packaged-jobs',join(temp,'科研作业 数据')
  ],{cwd:join(destination,'Yanxu','app'),env:{...env,YANXU_BUNDLED_PYTHON:portablePython},stdio:'inherit',timeout:120_000,windowsHide:true});
  workbench=spawn(exe,['/d','/c','Start-Yanxu.cmd','--no-browser'],{
    cwd:join(destination,'Yanxu'),env,stdio:['ignore','pipe','inherit'],windowsHide:true
  });
  const origin=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Portable workbench startup timed out')),35_000);
    let output='';
    workbench.once('error',error=>{clearTimeout(timer);reject(error);});
    workbench.once('exit',code=>{clearTimeout(timer);reject(Error('Portable launcher exited '+code));});
    workbench.stdout.on('data',data=>{
      output=(output+data).slice(-1500);
      const match=output.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/);
      if(match){clearTimeout(timer);resolve(match[0]);}
    });
  });
  assert.match(await (await fetch(origin)).text(),/data-host="opencode"/);
  modelServer.listen(0,'127.0.0.1');
  await once(modelServer,'listening');
  const model={protocol:'chat-completions',model:'test',token:'portable-test-only',base:'http://127.0.0.1:'+modelServer.address().port+'/v1'};
  const response=await fetch(origin+'/api/run',{
    method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(120_000),
    body:JSON.stringify({id:randomUUID(),op:randomUUID(),serial:0,action:'talk',model,question:'检查我的项目状态'})
  });
  const project=await response.json();
  assert.equal(response.status,200,project.error);
  assert(calls>0 && project.cp.discussionLog.at(-1).toolLog.includes('project_state'));
  assert(project.hostSessions.director);
  const steps = project.cp.discussionLog.at(-1).activity;
  assert(steps.some(event => event.stage === 'project_state'));
  assert(steps.some(event => event.stage === 'synthesize' && event.text.includes('检查我的项目状态')));
  console.log('Portable ZIP passed: offline venv and pip, approved science job on bundled Python, verified result and file, Job Object descendant stop, extracted launcher, UI, and saved OpenCode director turn (loopback model).');
}finally{
  if(workbench?.pid && workbench.exitCode===null){
    execFileSync('taskkill.exe',['/pid',String(workbench.pid),'/T','/F'],{stdio:'ignore'});
  }
  modelServer.closeAllConnections();
  modelServer.close();
  await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
