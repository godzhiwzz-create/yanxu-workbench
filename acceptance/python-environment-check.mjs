// Real Python, venv and pip, with no Internet dependency for the default suite.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, isAbsolute} from 'node:path';
import {inspectPythonHost,normalizeEnvironmentSpec,provisionPythonEnvironment,verifyPythonEnvironment} from '../app/opencode/python-environment.mjs';

const exec = promisify(execFile);
const home = await mkdtemp(join(tmpdir(),'研序 python provision '));
try {
  assert.deepEqual(normalizeEnvironmentSpec({packages:['torchvision','Torch','scikit_Learn==1.5.1'],torchChannel:'cu124'}),
    {packages:['scikit-learn==1.5.1','torch','torchvision'],torchChannel:'cu124'});
  for (const req of ['file:///x','../wheel.whl','-r requirements','torch\n','foo@https://host/x','one;print(1)','torch==*']) {
    assert.throws(()=>normalizeEnvironmentSpec({packages:[req]}));
  }
  assert.throws(()=>normalizeEnvironmentSpec({packages:['pillow','Pillow']}));
  for(const interpreter of ['Python==3.14.3','python3','Python3.14','CPython'])
    assert.throws(()=>normalizeEnvironmentSpec({packages:[interpreter]}),/Python 是解释器/);
  assert.deepEqual(normalizeEnvironmentSpec({packages:[],targetDevice:'cpu'}),{packages:[],torchChannel:'pypi'});
  assert.deepEqual(normalizeEnvironmentSpec({packages:['python-dateutil'],targetDevice:'cpu'}),{packages:['python-dateutil'],torchChannel:'pypi'});
  const torchSpec={packages:['torch'],torchChannel:'cu124'};
  assert.deepEqual(normalizeEnvironmentSpec({...torchSpec,targetDevice:'cuda'}),torchSpec);
  assert.throws(()=>normalizeEnvironmentSpec({...torchSpec,targetDevice:'cpu'}));
  assert.throws(()=>normalizeEnvironmentSpec({...torchSpec,torchChannel:'cpu',targetDevice:'mps'}));
  assert.equal(normalizeEnvironmentSpec({packages:['torch'],targetDevice:'cuda'}).targetDevice,'cuda');
  assert.throws(()=>normalizeEnvironmentSpec({packages:['pip'],targetDevice:'cuda'}));
  assert.throws(()=>normalizeEnvironmentSpec({packages:['torch'],torchChannel:'https://alternate.invalid'}));
  const spec = {packages:['pip']};
  await assert.rejects(provisionPythonEnvironment({home,projectId:'../escape',spec}));
  const host = await inspectPythonHost({home});
  assert.equal(host.available,true);
  assert.equal(host.venvAvailable,true);
  assert.equal(host.environmentRef,'system');
  assert.deepEqual(await readdir(home),[], '探测不会创建目录');
  const statuses = [];
  let second;
  const options = {home,projectId:'no-network',spec};
  const receipt = await provisionPythonEnvironment({...options,onProgress:event=>{
    statuses.push(event.stage);
    if (event.stage === 'create') second = provisionPythonEnvironment(options);
  }});
  assert.equal(receipt.status,'ready',receipt.reason);
  assert.equal(receipt.pythonVersion,host.pythonVersion);
  assert.equal(receipt.packages[0].importName,'pip');
  assert.ok(receipt.packages[0].version);
  assert.equal(receipt.torch,null);
  assert.equal(isAbsolute(receipt.interpreterRef),false);
  assert.equal((await second).stage,'busy');
  assert.deepEqual(statuses,['inspect','create','install','verify']);
  const recheckEvents = [];
  const recheck = await verifyPythonEnvironment({...options,expectedReceipt:receipt,onProgress:e=>recheckEvents.push(e.stage)});
  assert.equal(recheck.status,'ready',recheck.reason);
  assert.deepEqual(recheckEvents,['inspect','verify']);
  const absentId='missing-project';
  const before = await readdir(join(home,'python-environments'));
  const absent = await verifyPythonEnvironment({...options,projectId:absentId});
  assert.equal(absent.status,'blocked');
  assert.deepEqual(await readdir(join(home,'python-environments')),before);
  const oldReceipt = {...receipt,packages:[{name:'pip',version:'0'}]};
  const drift = await verifyPythonEnvironment({...options,expectedReceipt:oldReceipt});
  assert.equal(drift.status,'blocked');
  assert.match(drift.reason,/实测版本/);
  statuses.length=0;
  const repeat = await provisionPythonEnvironment({...options,onProgress:e=>statuses.push(e.stage)});
  assert.equal(repeat.environmentId,receipt.environmentId);
  assert.equal(statuses.includes('create'),false);
  assert.ok(repeat.verifiedAt);
  const priorDir = join(home,'python-environments',receipt.environmentId.slice(3));
  await writeFile(join(priorDir,'install-in-progress'),'pip');
  statuses.length=0;
  const repaired = await provisionPythonEnvironment({...options,onProgress:e=>statuses.push(e.stage)});
  assert.equal(repaired.status,'ready',repaired.reason);
  assert.equal(repaired.environmentId,receipt.environmentId);
  assert.ok(statuses.includes('create'));

  // Stop immediately before pip, then simulate an already-installed set of CPU-only wheels.
  // This exercises both index groups, a fresh pip check, imports and the real CUDA rejection path.
  const gpuOptions = {home,projectId:'cuda-required',spec:{packages:['torch','torchvision','ultralytics'],torchChannel:'cu124'}};
  const controller = new AbortController();
  await assert.rejects(provisionPythonEnvironment({...gpuOptions,signal:controller.signal,onProgress:e=>{
    if (e.stage==='install') controller.abort();
  }}),{name:'AbortError'});
  const [gpuDir] = (await readdir(join(home,'python-environments'))).filter(k=>k!==receipt.environmentId.slice(3));
  const win = process.platform==='win32';
  const python = join(home,'python-environments',gpuDir,'venv',win?'Scripts':'bin',win?'python.exe':'python');
  const {stdout} = await exec(python,['-I','-X','utf8','-B','-c','import sysconfig;print(sysconfig.get_path("purelib"))']);
  const site = stdout.trim();
  const fakeTorch = 'class cuda:\n    @staticmethod\n    def is_available(): return False\nclass version: cuda = None\n__version__ = "1.0"\n';
  for (const name of gpuOptions.spec.packages) {
    const dist = join(site,name+'-1.0.dist-info');
    await mkdir(dist);
    await writeFile(join(dist,'METADATA'),'Metadata-Version: 2.1\nName: '+name+'\nVersion: 1.0\n');
    await writeFile(join(site,name+'.py'),name==='torch'?fakeTorch:'__version__="1.0"\n');
  }
  const events=[];
  const gpu = await provisionPythonEnvironment({...gpuOptions,onProgress:e=>events.push(e.message)});
  assert.equal(gpu.status,'blocked',gpu.reason);
  assert.equal(gpu.stage,'verify',gpu.reason);
  assert.equal(gpu.torch.cudaAvailable,false);
  assert.equal(gpu.torch.smokeDevice,null);
  assert.equal(gpu.torch.smokeValue,null);
  assert.ok(gpu.reason.includes('CUDA'));
  assert.ok(events.some(s=>s.includes('PyTorch cu124')&&s.includes('torchvision')&&!s.includes('ultralytics')));
  assert.ok(events.some(s=>s.includes('PyPI')&&s.includes('ultralytics')&&!s.includes('torch')));
  assert.ok(!events.some(s=>s.includes('正在创建')));
  assert.equal(gpu.packages.length,3);
  assert.equal((await verifyPythonEnvironment(gpuOptions)).status,'blocked');
  for (const targetDevice of ['cuda','mps']) {
    const pypi={home, projectId:'official-pypi', spec:{packages:['torch'],torchChannel:'pypi',targetDevice}};
    const known = new Set(await readdir(join(home,'python-environments')));
    const beforeInstall = new AbortController();
    await assert.rejects(provisionPythonEnvironment({...pypi,signal:beforeInstall.signal,onProgress:e=>{
      if (e.stage==='install') beforeInstall.abort();
    }}),{name:'AbortError'});
    const [key] = (await readdir(join(home,'python-environments'))).filter(k=>!known.has(k));
    const interpreter = join(home,'python-environments',key,'venv',win?'Scripts':'bin',win?'python.exe':'python');
    const {stdout:lib} = await exec(interpreter,['-I','-X','utf8','-c','import sysconfig;print(sysconfig.get_path("purelib"))']);
    const directory = lib.trim(), metadata = join(directory,'torch-1.0.dist-info');
    await mkdir(metadata);
    await writeFile(join(metadata,'METADATA'),'Metadata-Version: 2.1\nName: torch\nVersion: 1.0\n');
    await writeFile(join(metadata,'top_level.txt'),'functorch\ntorch\n');
    await writeFile(join(directory,'torch.py'),fakeTorch);
    const outcome=await verifyPythonEnvironment(pypi);
    assert.equal(outcome.status,'blocked');
    assert.ok(outcome.reason.includes(targetDevice.toUpperCase()),outcome.reason);
    assert.equal(outcome.packages[0].importName,'torch');
    assert.equal(outcome.torch.smokeDevice,null);
  }

  const stdlib = {home,projectId:'stdlib-only',spec:{packages:[],targetDevice:'cpu'}};
  const stages=[];
  const isolated = await provisionPythonEnvironment({...stdlib,onProgress:event=>stages.push(event.stage)});
  assert.equal(isolated.status,'ready',isolated.reason);
  assert.deepEqual(isolated.packages,[]);
  assert.deepEqual(stages,['inspect','create','verify']);
  const program='import json, statistics; print(json.dumps(statistics.median([10, 9, 100])))';
  const measured=await exec(join(home,isolated.interpreterRef),['-I','-B','-c',program]);
  assert.equal(JSON.parse(measured.stdout),10);
  assert.equal((await verifyPythonEnvironment({...stdlib,expectedReceipt:isolated})).status,'ready');

  await rm(join(priorDir,'venv'),{recursive:true});
  const removed = await verifyPythonEnvironment({...options,expectedReceipt:receipt});
  assert.equal(removed.status,'blocked');
  assert.equal((await readdir(priorDir)).includes('venv'),false);
  const rebuilt = await provisionPythonEnvironment(options);
  assert.equal(rebuilt.status,'ready',rebuilt.reason);
  const source = join(home,'bad-home');
  const outside = join(home,'outside');
  await mkdir(source);
  await mkdir(outside);
  await writeFile(join(outside,'original'),'preserve');
  await symlink(outside,join(source,'python-environments'),win?'junction':'dir');
  const escaped = await provisionPythonEnvironment({...options,home:source});
  assert.equal(escaped.status,'blocked');
  assert.deepEqual(await readdir(outside),['original']);
  assert.equal(await readFile(join(outside,'original'),'utf8'),'preserve');
  console.log('通过 · 本机 Python 探测、项目 venv、pip 依赖与导入、重复及并发工单、停止接续、CUDA 缺失回执与项目目录边界。');
} finally {await rm(home,{recursive:true,force:true});}
