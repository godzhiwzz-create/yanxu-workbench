// Return only planning facts from the machine running the workbench.
import * as os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {readFile,statfs} from 'node:fs/promises';
import {memoryFacts} from '../workflow/memory-facts.mjs';

const run=promisify(execFile);
const pressureLevels=new Map([['1','normal'],['2','warning'],['4','critical']]);
export const hardwareDescription='只读查询工作台宿主机的 CPU、内存、GPU 和工作目录磁盘余量。按 memorySummary 报告 GiB，估算实验规模时遵循 memoryGuidance。';

export async function inspectHostMemory({signal,platform=process.platform,osApi=os,read=readFile,execute=run}={}){
 signal?.throwIfAborted();
 const sample={platform,totalMemoryBytes:null,availableMemoryBytes:null,freeMemoryBytes:null,memoryPressure:null};
 try{sample.totalMemoryBytes=osApi.totalmem();}catch{/* Other counters can still be available. */}
 try{
  if(platform==='darwin'){
   sample.freeMemoryBytes=osApi.freemem();
   // XNU exposes dispatch memory pressure flags. Query only the current level.
   const {stdout}=await execute('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level'],{timeout:1500,signal,maxBuffer:1024});
   sample.memoryPressure=pressureLevels.get(stdout.trim())??null;
  }else if(platform==='linux'){
   // Read both counters together. libuv may fall back to MemFree if MemAvailable is absent.
   const info=await read('/proc/meminfo',{encoding:'utf8',signal});
   const free=info.match(/^MemFree:[ \t]+(\d+)[ \t]+kB$/m);
   const available=info.match(/^MemAvailable:[ \t]+(\d+)[ \t]+kB$/m);
   if(free)sample.freeMemoryBytes=Number(free[1])*1024;
   if(available)sample.availableMemoryBytes=Number(available[1])*1024;
  }else if(platform==='win32'){
   sample.availableMemoryBytes=osApi.freemem();
  }
 }catch{/* Leave missing counters unknown, including when a host denies access. */}
 signal?.throwIfAborted();
 return memoryFacts(sample);
}

async function graphics(signal){
 try{
  if(process.platform==='darwin'){
   const {stdout}=await run('/usr/sbin/system_profiler',['SPDisplaysDataType','-json'],{timeout:4500,signal,maxBuffer:1024*1024});
   const devices=JSON.parse(stdout).SPDisplaysDataType.map(d=>({
    model:d.sppci_model||d._name,cores:Number(d.sppci_cores)||null,
    memory: d.spdisplays_vram||d.spdisplays_vram_shared||null,
    ...(process.arch==='arm64'&&/^Apple /.test(d.sppci_model)?{memoryType:'统一内存，与 CPU 共享'}:{})
   })).filter(d=>d.model);
   return {source:'system_profiler',devices};
  }
  const {stdout}=await run('nvidia-smi',['--query-gpu=name,memory.total,memory.free,driver_version','--format=csv,noheader,nounits'],{timeout:3000,signal});
  const devices=stdout.trim().split(/\r?\n/).flatMap(line=>{
   const [model,total,free,driver]=line.split(/,\s*/);
   return model&&total?[{model,totalMiB:Number(total)||null,freeMiB:free?.trim()&&Number.isFinite(+free)?+free:null,
    driverVersion:driver?.trim()||null}]:[];
  });
  return {source:'nvidia-smi（仅 NVIDIA）',devices};
 }catch{
  signal?.throwIfAborted();
  return {source:'图形设备查询不可用',devices:null};
 }
}

export async function inspectLocalHardware(directory,signal){
 const [gpu,disk,memory]=await Promise.all([graphics(signal),statfs(directory).catch(()=>null),inspectHostMemory({signal})]);
 signal?.throwIfAborted();
 const cpus=os.cpus();
 return {capturedAt:new Date().toISOString(),target:'运行本机工作台的计算机',platform:process.platform,
  osRelease:os.release(),architecture:process.arch,cpuModel:cpus[0]?.model?.trim()||null,
  logicalCpus:cpus.length||null,parallelism:os.availableParallelism(),...memory,
  workspaceDiskFreeBytes:disk?disk.bavail*disk.bsize:null,graphics:gpu,
  executionBoundary:'本机配对实验由内置执行器运行。项目 Python 环境可委派资源主管配置和自检。训练是否运行须查对应作业回执。'};
}

// Match the frozen executor to shipped code. Unconfigured proposals carry an explicit gap.
export async function inspectPlanResources(directory,signal,plan){
 const device=await inspectLocalHardware(directory,signal);
 const executor=plan.protocol?.executor||'unconfigured';
 const source={'paired-values-v1':'../workflow/adapters/paired-values.mjs','local-paired-v1':'../workflow/experiment.mjs'}[executor];
 if(typeof source!=='string')return {...device,implementation:{executor,available:false}};
 const text=await readFile(new URL(source,import.meta.url),{encoding:'utf8',signal});
 return {...device,implementation:{executor,available:true,file:source.split('/').at(-1),sha256:createHash('sha256').update(text).digest('hex'),
  excerpt:text.slice(0,1800)}};
}
