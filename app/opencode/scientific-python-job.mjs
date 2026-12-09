import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants,createReadStream} from 'node:fs';
import {lstat, mkdir, open, realpath, rm, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {z} from 'zod';
import {acceleratorClaims, pythonEnvironmentId, resolveHostPython, verifyPythonEnvironment} from './python-environment.mjs';
import {validId, WorkbenchError} from './workbench-errors.mjs';
import {preflightSchema} from './preflight-checks.mjs';
import {scientificReceiptSchema} from './scientific-receipt.mjs';

const supervisor = fileURLToPath(new URL('./scientific-job-supervisor.py',import.meta.url));
const KiB = 1024, jsonLimit = 256*KiB, fileLimit = 16*KiB*KiB;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const invalid = message => new WorkbenchError('invalid_request',message);
const reserved = /^(?:experiment\.py|input\.json|result\.json|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?)$/i;
const nameRule='使用工作目录内的普通文件名，长度 1–100。禁止路径、保留名、隐藏文件、末尾空格或点；名称须为 NFC。';
const outputFile=z.string().min(1).max(100).refine(name=>!name.startsWith('.')&&!/[<>:"/\\|?*\p{C}]/u.test(name)&&
  !/[ .]$/.test(name)&&!reserved.test(name)&&name===name.normalize('NFC'),nameRule).describe(nameRule+' result.json、input.json 和 experiment.py 已由宿主管理。');
export const scientificOutputs=z.array(outputFile).max(16,'最多可声明 16 个附加文件。')
  .refine(files=>new Set(files.map(name=>name.toLowerCase())).size===files.length,'交付文件名重复（不区分大小写）。')
  .describe('最多 16 个附加文件，文件名不区分大小写且须唯一。每个文件最多 16 MiB，合计最多 32 MiB。result.json 单独交付。');
function outputName(name) {
  if(!outputFile.safeParse(name).success)throw invalid(nameRule);
  return name;
}
function jsonBytes(value) {
  function inspect(item,level) {
    if (level>64) throw invalid('JSON 深度超过 64 层。');
    if (item===null || ['string','boolean'].includes(typeof item) || Number.isFinite(item)) return;
    if (Array.isArray(item) || (item && [Object.prototype,null].includes(Object.getPrototypeOf(item)))) {
      for (const child of Object.values(item)) inspect(child,level+1);
      return;
    }
    throw invalid('实验输入和结果只接受有限数值及标准 JSON 数据。');
  }
  inspect(value,0);
  const bytes=Buffer.from(JSON.stringify(value));
  if (bytes.length>jsonLimit) throw invalid('实验 JSON 超过 256 KiB，请将较大结果作为具名文件交付。');
  return bytes;
}
function normalize(manifest,diagnostic) {
  if (!manifest || typeof manifest!=='object' || Array.isArray(manifest)) throw invalid('需要科研作业清单。');
  if (Object.keys(manifest).some(k=>!['title','code','input','environmentRef','environmentReceiptRef','environmentJobId','environmentJobFingerprint','environmentId','accelerator','timeoutSeconds','outputs',...(diagnostic?['preflight']:[])].includes(k))) throw invalid('科研作业清单含无法执行的字段。');
  const {title,code,input=null,environmentRef='system',environmentReceiptRef,environmentJobId,environmentJobFingerprint,environmentId,accelerator='cpu',timeoutSeconds=120,outputs=[]}=manifest;
  if (typeof title!=='string' || !title.trim() || title.length>350) throw invalid('科研作业须提供简明标题。');
  if (typeof code!=='string'|| !code.trim() || code.includes('\0') || Buffer.byteLength(code)>128*KiB) throw invalid('请提供完整的 Python 源码，最多 128 KiB。');
  if (environmentRef!=='system' && (typeof environmentRef!=='string'||!/^ENV[1-9]\d*$/.test(environmentRef))) throw invalid('请选择基础 Python 或本项目的环境单号。');
  const deferred = environmentJobId !== undefined || environmentJobFingerprint !== undefined;
  if (deferred) {
    if (environmentRef==='system' || environmentReceiptRef!=null || !validId(environmentJobId) || !/^[a-f0-9]{64}$/.test(environmentJobFingerprint)) {
      throw invalid('待就绪的项目环境须绑定所属宿主工单和规格指纹。');
    }
  } else if (environmentRef==='system' ? environmentReceiptRef!=null : typeof environmentReceiptRef!=='string'||!environmentReceiptRef||environmentReceiptRef.length>350) {
    throw invalid('项目环境须绑定相应的已验收回执或待就绪工单。');
  }
  if (environmentRef==='system' ? environmentId!=null : !/^PY-[a-f0-9]{32}$/.test(environmentId)) throw invalid('需要对应项目环境的真实身份。');
  const allowedDevices=deferred?['cpu','cuda','mps','auto']:['cpu','cuda','mps'];
  if (!allowedDevices.includes(accelerator) || (environmentRef==='system' && accelerator!=='cpu')) throw invalid('加速器须来自项目环境的实测回执。');
  if (!Number.isSafeInteger(timeoutSeconds)||timeoutSeconds<1||timeoutSeconds>21600) throw invalid('作业时限为 1 秒至 6 小时。');
  const files=scientificOutputs.safeParse(outputs);
  if(!files.success)throw invalid(files.error.issues[0].message);
  const binding={};
  if(manifest.preflight){
    const parsed=preflightSchema.parse(manifest.preflight);
    binding.preflight={...parsed,checks:[...new Set(parsed.checks)].sort()};
  }
  if (deferred) Object.assign(binding,{environmentJobId,environmentJobFingerprint,environmentId});
  else if (environmentReceiptRef) Object.assign(binding,{environmentReceiptRef,environmentId});
  return {title:title.trim(),code,input:JSON.parse(jsonBytes(input)),environmentRef,...binding,...(accelerator==='cpu'?{}:{accelerator}),timeoutSeconds,outputs:files.data};
}

// The portable research archive is user-restorable. Binding comes from host-owned attempts.
async function interpreterFor({projectId,home,manifest,signal,getProject,readEnvironmentReceipt,dependencies=[]}) {
  const requestedDevice=manifest.accelerator||'cpu';
  if (manifest.environmentRef==='system') return {executable:await resolveHostPython({home,signal}),identity:{ref:'system',accelerator:'cpu'}};
  const project=await getProject(projectId);
  const order=project?.environmentOrders?.find(item=>item.id===manifest.environmentRef);
  const dependency=manifest.environmentJobId ? dependencies.find(item=>item.id===manifest.environmentJobId) : null;
  if (manifest.environmentJobId && (!dependency || dependency.fingerprint!==manifest.environmentJobFingerprint ||
      order?.hostJobId!==dependency.id || order.hostFingerprint!==dependency.fingerprint)) {
    throw Error('获得的环境回执与实验等待的配置工单不符。');
  }
  const ref=dependency?.receiptRef || manifest.environmentReceiptRef;
  const authorized=order?.authorization?.source==='resource_control'||(order?.hostJobId&&order.authorization?.source==='director');
  if (project?.id!==projectId || !authorized ||
      !order.fingerprint || order.authorization.fingerprint!==order.fingerprint || pythonEnvironmentId(projectId,order.spec)!==manifest.environmentId) {
    throw Error('该项目环境和已核准的配置回执不匹配，请资源主管复核原单。');
  }
  let expected;
  if(order.hostJobId){
    const number=Number(ref.split('/').at(-1));
    if (!Number.isSafeInteger(number)||number<1||ref!=='X:host-job/'+projectId+'/'+order.hostJobId+'/'+number) throw Error('冻结引用不属于当前环境工单。');
    const record=dependency || await readEnvironmentReceipt?.(projectId,order.hostJobId,number);
    if (record?.status==='succeeded' && record.projectId===projectId && record.id===order.hostJobId && record.attempt===number &&
        record.capability==='python.environment' && record.receiptRef===ref && record.fingerprint===order.hostFingerprint) expected=record.receipt;
  }else if(order.status==='ready' && order.receiptRef===ref){
    expected=order.receipt;
  }
  // A later queued repair can clear the projected receipt while this reader holds the environment lock.
  if (expected?.status!=='ready' || expected.environmentId!==manifest.environmentId) throw Error('本机保存的真实验收与冻结环境引用不匹配。');
  const accelerator=expected.torch?.smokeDevice||'cpu';
  if (requestedDevice!=='auto' && requestedDevice!==accelerator) throw Error('已核准的设备与环境回执不一致，请重新拟单。');
  const checked=await verifyPythonEnvironment({home,projectId,spec:order.spec,expectedReceipt:expected,verifyDevice:accelerator,signal});
  if (checked.status!=='ready') throw Error(checked.reason || '项目解释器复核未通过。');
  if (checked.interpreterRef!==expected.interpreterRef || checked.pythonVersion!==expected.pythonVersion ||
      (checked.torch?.smokeDevice||'cpu')!==accelerator) throw Error('解释器或设备与冻结回执不一致。');
  return {executable:join(home,...checked.interpreterRef.split('/')),identity:{
    ref:order.id,receiptRef:ref,environmentId:checked.environmentId,accelerator,interpreterRef:checked.interpreterRef,
    pythonVersion:checked.pythonVersion,packages:checked.packages,verifiedDevice:checked.torch?.smokeDevice||null}};
}

async function directory(parent,name,create=false) {
  const path=join(parent,name);
  if (create) await mkdir(path,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
  if (!(await lstat(path)).isDirectory()||await realpath(path)!==path) throw Error('作业存储目录已改变。');
  return path;
}
async function attemptDirectory({home,projectId,jobId,attempt},create=false) {
  if (!validId(projectId)||!validId(jobId)||!Number.isSafeInteger(attempt)||attempt<1) throw invalid('本机作业或尝试编号无效。');
  let path=await realpath(home);
  for (const name of ['host-job-artifacts',projectId,jobId]) path=await directory(path,name,create);
  const leaf='attempt-'+attempt;
  // Creating the same attempt twice must never start another process or overwrite a previous output.
  if (create) await mkdir(join(path,leaf),{mode:0o700});
  return directory(path,leaf);
}
async function readRegular(parent,name,limit) {
  const path=join(parent,name);
  const initial=await lstat(path);
  if (!initial.isFile()||initial.nlink!==1 || initial.size>limit || await realpath(path)!==path) throw Error('文件 '+name+' 超出范围、不是独立普通文件或超过大小限制。');
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
  try{
    const actual=await file.stat();
    if(!actual.isFile()||actual.nlink!==1||actual.size!==initial.size||actual.dev!==initial.dev||actual.ino!==initial.ino) throw Error('文件 '+name+' 在验收时发生了变化。');
    const bytes=Buffer.alloc(actual.size);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)throw Error('文件 '+name+' 在验收时被截断。');
      offset+=bytesRead;
    }
    const final=await file.stat();
    if(final.size!==actual.size||final.mtimeMs!==actual.mtimeMs||final.nlink!==1)throw Error('文件 '+name+' 在验收时发生了变化。');
    return bytes;
  }finally{await file.close();}
}

async function readArtifact({home,projectId,jobId,attempt,name,receipt}) {
  outputName(name);
  const entry=receipt?.artifacts?.find(a=>a.name===name);
  if (!entry)throw new WorkbenchError('not_found','这次执行的回执没有该产物。');
  const area=await attemptDirectory({home,projectId,jobId,attempt});
  const data=await readRegular(await directory(area,'published'),name,fileLimit);
  if (data.length!==entry.bytes||hash(data)!==entry.sha256)throw Error('产物与本次回执的内容指纹不符。');
  return data;
}

function runSupervisor({executable,work,manifest,signal,onProgress}) {
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const env={};
    // Project-specific configs and caches. No model credentials or service environment are inherited.
    for(const key of ['PATH','SystemRoot','WINDIR','PATHEXT','LANG','LD_LIBRARY_PATH','CUDA_VISIBLE_DEVICES','NVIDIA_VISIBLE_DEVICES','CUDA_PATH']){
      if(process.env[key])env[key]=process.env[key];
    }
    Object.assign(env,{HOME:work,USERPROFILE:work,APPDATA:work,LOCALAPPDATA:work,TEMP:work,TMP:work,TMPDIR:work,
      XDG_CACHE_HOME:work,XDG_CONFIG_HOME:work,MPLCONFIGDIR:work,YOLO_CONFIG_DIR:work});
    const args=['-I','-S','-B','-u','-X','utf8',supervisor,String(manifest.timeoutSeconds),manifest.environmentRef==='system'?'stdlib':'project'];
    const child=spawn(executable,args,{cwd:work,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
    let completion,pythonVersion,tail='',watchError;
    const stop=()=>child.stdin.destroy();
    signal?.addEventListener('abort',stop,{once:true});
    child.stdin.on('error',()=>{});
    const lines=createInterface({input:child.stdout});
    lines.on('line',line=>{
      try{
        const message=JSON.parse(line);
        if (message.stage==='started'){
          pythonVersion=message.python;
          onProgress?.({stage:'running',message:'已启动 Python '+pythonVersion+' 实验进程'});
        } else if(message.stage==='finished')completion=message;
      }catch(error){watchError=error;stop();}
    });
    child.stderr.setEncoding('utf8').on('data',chunk=>{tail=(tail+chunk).slice(-6000);});
    child.on('error',error=>{watchError=error;});
    child.on('close',()=>{
      lines.close();signal?.removeEventListener('abort',stop);
      if(signal?.aborted)return reject(signal.reason);
      if(watchError||!completion)return reject(Error('本机 Python 进程监护未能完成。'));
      if(completion.status==='timeout')return reject(Error('超过冻结的 '+manifest.timeoutSeconds+' 秒时限，实验进程已停止。'));
      if(completion.status==='quota')return reject(Error('工作目录超过 256 MiB 或 8192 个条目，实验进程已停止。'));
      if(completion.status!=='completed'){
        const position=[...tail.matchAll(/File "([^"\n]*)", line (\d+)/g)].filter(m=>basename(m[1])==='experiment.py').at(-1)?.[2];
        const exception=[...tail.matchAll(/^(\w*(?:Error|Exception|Interrupt))\b/gm)].at(-1)?.[1];
        return reject(Error('Python 退出码 '+completion.exitCode+[position&&'experiment.py 第 '+position+' 行',exception].filter(Boolean).map(s=>' · '+s).join('')));
      }
      resolve(pythonVersion);
    });
  });
}

export function createScientificPythonJob({getProject,readEnvironmentReceipt}, {diagnostic=false}={}) {
  const id=diagnostic?'python.diagnostic':'python.experiment';
  const owner=diagnostic?'resources':'experiment';
  return {id,directionScope:diagnostic?'prepare':'execute',title:diagnostic?'本机 Python 环境诊断':'本机 Python 科研作业',version:'1',owner,requesters:diagnostic?['resources','experiment']:[owner],
    manifestDescription:'冻结 title、完整 Python 源码 code、input（JSON）、timeoutSeconds、outputs（平放工作目录的附加输出文件名）。脚本从 input.json 读输入，写 result.json 交观测。environmentRef 选择 system（仅标准库）或本项目的 ENV 单。已有验收时冻结实际回执，也可绑定宿主配置单及指纹，在同一配置就绪后执行。',
    normalize:manifest=>normalize(manifest,diagnostic),readArtifact,
    dependencies:({manifest})=>manifest.environmentJobId?[{
      id:manifest.environmentJobId,capability:'python.environment',fingerprint:manifest.environmentJobFingerprint
    }]:[],
    resourceClaims:({projectId,manifest})=>{
      if(manifest.environmentRef==='system')return [];
      return [{key:projectId+'/python-environment/'+manifest.environmentId,mode:'shared'},...acceleratorClaims(manifest.accelerator)];
    },
    async execute({projectId,jobId,attempt,manifest,signal,onProgress,home,dependencies}){
      signal?.throwIfAborted();
      const {executable,identity}=await interpreterFor({projectId,home,manifest,signal,getProject,readEnvironmentReceipt,dependencies});
      const binary=createHash('sha256');
      for await(const bytes of createReadStream(executable,{signal})) binary.update(bytes);
      identity.binarySha256=binary.digest('hex');
      identity.platform=process.platform;
      identity.architecture=process.arch;
      const area=await attemptDirectory({home,projectId,jobId,attempt},true);
      const work=await directory(area,'work',true);
      const input=jsonBytes(manifest.input),startedAt=new Date().toISOString();
      let completed=false;
      const published=join(area,'published');
      try{
        await writeFile(join(work,'experiment.py'),manifest.code,{flag:'wx',mode:0o400});
        await writeFile(join(work,'input.json'),input,{flag:'wx',mode:0o400});
        const pythonVersion=await runSupervisor({executable,work,manifest,signal,onProgress});
        signal?.throwIfAborted();
        onProgress?.({stage:'collect',message:'正在验收结果和 '+manifest.outputs.length+' 份约定产物'});
        await directory(area,'work');
        const raw=await readRegular(work,'result.json',jsonLimit);
        let result;
        try{result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));jsonBytes(result);}
        catch{throw Error('result.json 未提交有效的有限 JSON 观测。');}
        const artifacts=[];
        let total=0;
        await mkdir(published,{mode:0o700});
        for(const name of manifest.outputs){
          signal?.throwIfAborted();
          const bytes=await readRegular(work,name,Math.min(fileLimit,2*fileLimit-total));
          total+=bytes.length;
          await writeFile(join(published,name),bytes,{flag:'wx',mode:0o400});
          artifacts.push({name,bytes:bytes.length,sha256:hash(bytes)});
        }
        signal?.throwIfAborted();
        completed=true;
        return {status:'completed',executor:id,startedAt,finishedAt:new Date().toISOString(),exitCode:0,
          interpreter:{...identity,pythonVersion},scientific:{schema:scientificReceiptSchema,execution:{
            environmentRef:identity.ref,runtimeName:'Python',runtimeVersion:pythonVersion,interpreterRef:identity.interpreterRef??null,
            binarySha256:identity.binarySha256??null,environmentReceiptRef:identity.receiptRef??null
          }},sourceSha256:hash(manifest.code),inputSha256:hash(input),resultSha256:hash(raw),result,artifacts};
      }catch(error){
        if(error.code==='ENOENT')throw Error('本次运行缺少约定文件 '+basename(error.path||'result.json')+'。');
        throw error;
      }finally{
        await rm(work,{recursive:true,force:true,maxRetries:3,retryDelay:100});
        if(!completed) await rm(published,{recursive:true,force:true,maxRetries:3,retryDelay:100});
      }
    }
  };
}
