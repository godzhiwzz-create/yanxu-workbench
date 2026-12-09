// Exercise the same native supervisor used for project environments and scientific work.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,stat,rm,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {createScientificPythonJob} from '../app/opencode/scientific-python-job.mjs';
import {provisionPythonEnvironment,resolveHostPython,runManagedPython} from '../app/opencode/python-environment.mjs';

const projectId='science-project';
const spec={packages:['pip'],torchChannel:'pypi'};
const source=`
import json, os, sys, math
from pathlib import Path
data=json.loads(Path('input.json').read_text(encoding='utf-8'))
assert 'YANXU_SYNTHETIC_SECRET' not in os.environ
values=[math.sqrt(v) for v in data['squares']]
Path('result.json').write_text(json.dumps({'observations':values,'scale':data['unit']}),encoding='utf-8')
Path('curve.csv').write_text('sqrt\\n'+'\\n'.join(map(str,values)),encoding='utf-8')
`;
const heartbeat=`
import json, subprocess, sys, time
from pathlib import Path
path=json.loads(Path('input.json').read_text())['marker']
helper="import sys,time; p=open(sys.argv[1],'ab',buffering=0)\\nwhile True:p.write(b'.');time.sleep(.05)"
subprocess.Popen([sys.executable,'-I','-S','-c',helper,path])
time.sleep(120)
`;
async function until(check,timeout=15000){
  const deadline=Date.now()+timeout;
  while(!await check()){
    if(Date.now()>deadline)throw Error('等待科研工作进程超时');
    await sleep(50);
  }
}
function makeManifest(adapter,options={}) {
  const {jobId='batch',...extra}=options;
  return adapter.normalize({title:'误差分布',code:source,input:{squares:[4,9,49],unit:'mm'},timeoutSeconds:15,outputs:['curve.csv'],...extra});
}

if(process.argv[2]==='worker'){
  const [, , ,home,mode,marker]=process.argv;
  if(mode==='science'){
    const job=createScientificPythonJob({getProject:()=>null});
    await job.execute({home,projectId,jobId:'host-lost',attempt:1,manifest:makeManifest(job,{code:heartbeat,input:{marker},timeoutSeconds:120,outputs:[]})});
  }else{
    const python=await resolveHostPython({home});
    const code=heartbeat.replace("path=json.loads(Path('input.json').read_text())['marker']","path=sys.argv[1]");
    await runManagedPython(python,['-I','-S','-c',code,marker],{cwd:home,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot},timeout:120000});
  }
}else{
  const home=await mkdtemp(join(tmpdir(),'研序实验 '));
  const previous=process.env.YANXU_SYNTHETIC_SECRET;process.env.YANXU_SYNTHETIC_SECRET='private-test-only';
  try{
    const data={id:projectId,cp:{archivedEvidence:{}},environmentOrders:[]};
    const attempts=new Map();
    const job=createScientificPythonJob({getProject:()=>data,readEnvironmentReceipt:(project,jobId,n)=>attempts.get([project,jobId,n].join('/'))});
    const run=(jobId,options={},context={})=>job.execute({projectId,jobId,attempt:1,home,manifest:makeManifest(job,options),...context});
    const progress=[];
    const receipt=await run('batch',{}, {onProgress:event=>progress.push(event.stage)});
    assert.deepEqual(progress,['running','collect']);
    assert.deepEqual(receipt.result,{observations:[2,3,7],scale:'mm'});
    assert.equal(receipt.interpreter.accelerator,'cpu');
    assert.equal(receipt.interpreter.ref,'system');assert.match(receipt.interpreter.binarySha256,/^[a-f0-9]{64}$/);assert.match(receipt.interpreter.pythonVersion,/^3\./);
    assert.equal(receipt.exitCode,0);assert.match(receipt.sourceSha256,/^[a-f0-9]{64}$/);
    const key={home,projectId,jobId:'batch',attempt:1,receipt};
    assert.equal(String(await job.readArtifact({...key,name:'curve.csv'})),'sqrt\n2.0\n3.0\n7.0');
    await assert.rejects(job.readArtifact({...key,name:'extra.csv'}));
    await assert.rejects(job.readArtifact({...key,projectId:'unknown',name:'curve.csv'}));
    const copy=join(home,'host-job-artifacts',projectId,'batch','attempt-1','published','curve.csv');
    await chmod(copy,0o600);await writeFile(copy,'different');
    await assert.rejects(job.readArtifact({...key,name:'curve.csv'}),/指纹/);
    await assert.rejects(run('batch'),/EEXIST/);
    for(const outputs of [['../wrong.csv'],['data','Data'],['inputs/a.csv'],['result.json']])assert.throws(()=>makeManifest(job,{outputs}));
    await assert.rejects(run('missing',{code:'print(1)',outputs:[]}),/result\.json/);
    await assert.rejects(run('failure',{code:'raise TypeError("synthetic")',outputs:[]}),/TypeError/);
    await assert.rejects(run('timeout',{code:'import time;time.sleep(30)',timeoutSeconds:1,outputs:[]}),/时限/);
    await assert.rejects(run('oversize',{code:"open('result.json','wb').write(b'0'*300000)",outputs:[]}),/大小限制/);
    await assert.rejects(run('infinite',{code:"open('result.json','w').write('1e999')",outputs:[]}),/有限 JSON/);
    await assert.rejects(run('link',{code:"import os;os.link('input.json','result.json')",outputs:[]}),/普通文件/);
    const controller=new AbortController();
    await assert.rejects(run('stop',{code:'import time;time.sleep(30)',outputs:[]},{signal:controller.signal,
      onProgress:()=>controller.abort()}),{name:'AbortError'});

    const env=await provisionPythonEnvironment({home,projectId,spec});assert.equal(env.status,'ready',env.reason);
    const ref='X:environment/'+projectId+'/ENV1/1';
    data.environmentOrders=[{id:'ENV1',status:'ready',fingerprint:'local-approved',authorization:{source:'resource_control',fingerprint:'local-approved'},spec,receipt:env,receiptRef:ref}];
    data.cp.archivedEvidence[ref]={origin:{projectId,resource:'ENV1'},data:{receipt:env,spec}};
    const environmentArgs={environmentRef:'ENV1',environmentReceiptRef:ref,environmentId:env.environmentId,outputs:[],
      code:"import pip, json;open('result.json','w').write(json.dumps({'package':pip.__version__}))"};
    assert.deepEqual(makeManifest(job,environmentArgs),makeManifest(job,{...environmentArgs,accelerator:'cpu'}));
    assert.deepEqual(job.resourceClaims({projectId,manifest:makeManifest(job,environmentArgs)}),[{key:projectId+'/python-environment/'+env.environmentId,mode:'shared'}]);
    for(const accelerator of ['cuda','mps']){
      const gpu=makeManifest(job,{...environmentArgs,accelerator});
      assert.equal(gpu.accelerator,accelerator);
      assert.deepEqual(job.resourceClaims({projectId,manifest:gpu}).at(-1),{key:'host/accelerator',mode:'exclusive'});
      await assert.rejects(run('wrong-device-'+accelerator,{...environmentArgs,accelerator}),/设备与环境回执不一致/);
      assert.throws(()=>makeManifest(job,{accelerator}),/实测回执/);
    }
    const concurrent=await Promise.all(['venv','venv-2'].map(id=>run(id,environmentArgs)));
    for(const measured of concurrent){
      assert.equal(measured.result.package,env.packages[0].version);assert.equal(measured.interpreter.receiptRef,ref);
    }
    await assert.rejects(run('wrong-ref',{...environmentArgs,environmentReceiptRef:'unbound'}),/不匹配/);
    data.environmentOrders[0].status='interrupted';
    await assert.rejects(run('unavailable',environmentArgs),/不匹配/);
    const hostRef='X:host-job/'+projectId+'/env-job/1';
    const hostOrder=Object.assign(data.environmentOrders[0],{hostJobId:'env-job',hostFingerprint:'frozen',status:'running',receipt:null});
    const record={id:hostOrder.hostJobId,projectId,attempt:1,capability:'python.environment',fingerprint:'frozen',status:'succeeded',receiptRef:hostRef,receipt:env};
    data.cp.archivedEvidence[hostRef]={origin:{projectId,resource:'ENV1'},data:{receipt:env,spec}};
    await assert.rejects(run('portable-only',{...environmentArgs,environmentReceiptRef:hostRef}),/真实验收/);
    attempts.set([projectId,hostOrder.hostJobId,1].join('/'),record);
    const native=await run('ledger',{...environmentArgs,environmentReceiptRef:hostRef});
    assert.equal(native.interpreter.environmentId,env.environmentId);assert.equal(native.interpreter.receiptRef,hostRef);
    await assert.rejects(run('drift',{...environmentArgs,environmentReceiptRef:hostRef,environmentId:'PY-'+'0'.repeat(32)}),/不匹配/);
    const deferred={...environmentArgs,environmentReceiptRef:undefined,
      environmentJobId:hostOrder.hostJobId,environmentJobFingerprint:'a'.repeat(64),accelerator:'auto'};
    hostOrder.hostFingerprint=deferred.environmentJobFingerprint;
    const dependency={...record,fingerprint:hostOrder.hostFingerprint};
    assert.deepEqual(job.dependencies({manifest:makeManifest(job,deferred)}),[{
      id:hostOrder.hostJobId,fingerprint:hostOrder.hostFingerprint,capability:'python.environment'
    }]);
    assert.deepEqual(job.resourceClaims({projectId,manifest:makeManifest(job,deferred)}).at(-1),{key:'host/accelerator',mode:'exclusive'});
    await assert.rejects(run('no-receipt',deferred),/等待的配置工单/);
    await assert.rejects(run('wrong-spec',deferred,{dependencies:[{...dependency,fingerprint:'b'.repeat(64)}]}),/配置工单/);
    await assert.rejects(run('foreign-project',deferred,{dependencies:[{...dependency,projectId:'other'}]}),/真实验收/);
    await assert.rejects(run('wrong-target',{...deferred,accelerator:'cuda'},{dependencies:[dependency]}),/设备与环境回执不一致/);
    assert.throws(()=>makeManifest(job,{...deferred,environmentReceiptRef:hostRef}),/指纹/);
    assert.throws(()=>makeManifest(job,{...deferred,environmentJobFingerprint:'unverified'}),/指纹/);
    const measured=await run('resolve-probe',deferred,{dependencies:[dependency]});
    assert.equal(measured.interpreter.accelerator,'cpu');assert.equal(measured.interpreter.receiptRef,hostRef);
    for(const mode of ['science','environment']){
      const marker=join(home,mode+'.pulse');
      const host=spawn(process.execPath,[fileURLToPath(import.meta.url),'worker',home,mode,marker],{stdio:'ignore'});
      try{
        await until(async()=>host.exitCode===null&&(await stat(marker).catch(()=>({size:0}))).size>=3);
        const exit=new Promise(resolve=>host.once('exit',resolve));host.kill('SIGKILL');await exit;
        await sleep(650);
        const size=(await stat(marker)).size;await sleep(400);
        assert.equal((await stat(marker)).size,size,'宿主被强制终止后 '+mode+' 子树必须停止');
      }finally{if(host.exitCode===null&&!host.signalCode)host.kill('SIGKILL');}
    }
    console.log('通过 · 基础 Python 与项目解释器执行、冻结输入、独立科学结果和指纹产物、取消超时及宿主丢失时科学与环境子树停止。');
  }finally{
    if(previous===undefined)delete process.env.YANXU_SYNTHETIC_SECRET;else process.env.YANXU_SYNTHETIC_SECRET=previous;
    await rm(home,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  }
}
