// Host adapter. Only the approved manifest enters pip; the model never supplies a command.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {devNull} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join, dirname, isAbsolute} from 'node:path';
import {lstat, mkdir, realpath, readFile, writeFile, rm} from 'node:fs/promises';
import {validId} from './workbench-errors.mjs';

const supervisor = fileURLToPath(new URL('./scientific-job-supervisor.py',import.meta.url));
const isolatedPython = ['-I','-X','utf8','-B','-u'];
const torchPackages = new Set(['torch', 'torchvision', 'torchaudio']);
const tensorPackages = new Set([...torchPackages,'ultralytics']);
const active = new Map();
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const packageName = req => req.split('==')[0];

export function normalizeEnvironmentSpec(spec) {
  if (!Array.isArray(spec?.packages) || spec.packages.length > 32) {
    throw Error('环境清单须列出至多 32 个 Python 发行包；仅用标准库时传空数组。');
  }
  const names = new Set();
  const packages = spec.packages.map(req => {
    if (typeof req !== 'string' || req.length > 145 ||
      !/^[a-z0-9](?:[a-z0-9._-]{0,70}[a-z0-9])?(?:==[0-9][a-z0-9]*(?:[.+!_-][a-z0-9]+)*)?$/i.test(req) ||
      /\s/.test(req)) throw Error('依赖须填写包名或 包名==版本。');
    const [name, version] = req.toLowerCase().split('==');
    const canonical = name.replace(/[-_.]+/g, '-');
    if (/^c?python(?:[23](?:-\d+)*)?$/.test(canonical))
      throw Error('Python 是解释器。先用 inspect_python_host 核对版本并交付 system；若需独立环境，packages 只填第三方发行包，仅用标准库时传 []。');
    if (names.has(canonical)) throw Error('环境清单重复指定了 ' + canonical);
    names.add(canonical);
    return version ? canonical + '==' + version : canonical;
  }).sort();
  const torchChannel = spec.torchChannel ?? 'pypi';
  if (typeof torchChannel !== 'string' || !/^(?:pypi|cpu|cu[0-9]{2,4})$/.test(torchChannel) || /\s/.test(torchChannel)) {
    throw Error('PyTorch 来源须为 pypi、cpu 或 cu 加 CUDA 版本数字。');
  }
  if (torchChannel !== 'pypi' && !packages.some(req => torchPackages.has(packageName(req)))) {
    throw Error('torchChannel 指定 PyTorch 的 wheel 来源。普通 CPU 程序沿用默认 pypi，纯标准库可使用 system 或空依赖环境。');
  }
  const device = spec.targetDevice;
  if (device !== undefined) {
    if (!['cpu','cuda','mps'].includes(device)) throw Error('设备目标须为 cpu、cuda 或 mps。');
    if (!packages.some(req=>tensorPackages.has(packageName(req)))) {
      if (device === 'cpu') return {packages,torchChannel};
      throw Error('指定张量自检设备时须列出 PyTorch 或相应的依赖包。');
    }
    const implied = torchChannel === 'pypi' ? null : torchChannel === 'cpu' ? 'cpu' : 'cuda';
    if (implied && device !== implied) throw Error('设备目标与选定的 PyTorch 软件源冲突。');
    if (device !== implied) return {packages,torchChannel,targetDevice:device};
  }
  return {packages, torchChannel};
}

export function environmentProbeDevice(spec) {
  if (!spec.packages.some(req=>tensorPackages.has(packageName(req)))) return 'cpu';
  return spec.targetDevice || (spec.torchChannel==='cpu'?'cpu':spec.torchChannel.startsWith('cu')?'cuda':'auto');
}

// One workbench currently schedules a single shared host, including both CUDA and MPS work.
export function acceleratorClaims(device) {
  return ['cuda','mps','auto'].includes(device)?[{key:'host/accelerator',mode:'exclusive'}]:[];
}

// This identity names the on-disk venv as well as its scheduler resource.
export function pythonEnvironmentId(projectId,spec) {
  if (!validId(projectId)) throw Error('项目标识无效。');
  return 'PY-'+digest(JSON.stringify([projectId,normalizeEnvironmentSpec(spec)]));
}

function childEnvironment(workspace) {
  const env = {PIP_CONFIG_FILE: process.platform === 'win32' ? 'nul' : devNull, PIP_NO_INPUT:'1', PIP_DISABLE_PIP_VERSION_CHECK:'1', PYTHONIOENCODING:'utf-8'};
  for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT', 'LANG',
    'CUDA_VISIBLE_DEVICES','NVIDIA_VISIBLE_DEVICES','LD_LIBRARY_PATH','CUDA_PATH']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // Corporate proxies may be required for wheels. Never forward credential-bearing URLs.
  for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']) {
    try {
      const url = new URL(process.env[key]);
      if (['http:', 'https:', 'socks5:'].includes(url.protocol) && !url.username && !url.password &&
        !url.search && url.pathname === '/') env[key] = url.origin === 'null' ? url.href : url.origin;
    } catch {}
  }
  if (workspace) Object.assign(env, {HOME:workspace, USERPROFILE:workspace, APPDATA:workspace, LOCALAPPDATA:workspace,
    XDG_CONFIG_HOME:workspace, XDG_CACHE_HOME:workspace, MPLCONFIGDIR:workspace, YOLO_CONFIG_DIR:workspace});
  return env;
}

export function runManagedPython(command, args, {cwd, env, signal, timeout = 180000, onLine}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const launcher = args[0]==='-3' ? 1 : 0;
    const guardedArgs=[...args.slice(0,launcher),...isolatedPython,'-S',supervisor,String(timeout/1000),'environment',...args.slice(launcher)];
    const child = spawn(command, guardedArgs, {cwd, env, windowsHide:true, detached:!win, stdio:['pipe','pipe','pipe']});
    child.stdin.on('error',()=>{});
    let stdout = '', stderr = '', pendingLine = '', progressError, timedOut = false;
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout = (stdout + chunk).slice(-24000);
      if (!onLine || progressError) return;
      const lines = (pendingLine + chunk).split(/[\r\n]+/);
      pendingLine = lines.pop().slice(-2000);
      try {for (const line of lines) onLine(line.trim());}
      catch (error) {progressError = error; stop();}
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-16000); });
    let killTimer;
    const terminate = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode) return;
      if (win) {
        const killer = spawn(join(process.env.SystemRoot || 'C:\\Windows','System32','taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'], {windowsHide:true,stdio:'ignore'});
        killer.on('error', () => child.kill());
        killer.on('exit', code => { if (code) child.kill(); });
      } else {
        try {process.kill(-child.pid, 'SIGKILL');} catch {child.kill();}
      }
    };
    const stop = () => {
      child.stdin.destroy();
      killTimer ??= setTimeout(terminate,5000);
      killTimer.unref();
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
    signal?.addEventListener('abort', stop, {once:true});
    child.once('error', error => { clearTimeout(timer); signal?.removeEventListener('abort',stop); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);clearTimeout(killTimer);
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) return reject(signal.reason);
      if (progressError) return reject(progressError);
      if (timedOut) return reject(Error('本阶段超过执行时限。可按原环境清单重试。'));
      resolve({code, stdout, stderr});
    });
  });
}

const hostProbe = `
import sys, json, importlib.util, os
print(json.dumps(dict(executable=os.path.realpath(sys.executable),pythonVersion=sys.version.split()[0],pipAvailable=importlib.util.find_spec('pip') is not None,
                      venvAvailable=importlib.util.find_spec('venv') is not None and importlib.util.find_spec('ensurepip') is not None)))
`;
async function findHost({home,signal}) {
  const candidates = process.platform === 'win32' ? [['py','-3'], ['python'], ['python3']] : [['python3'], ['python']];
  const bundled = process.env.YANXU_BUNDLED_PYTHON;
  if (bundled && isAbsolute(bundled)) candidates.unshift([bundled]);
  let available;
  for (const [command,...prefix] of candidates) {
    try {
      const result = await runManagedPython(command,[...prefix,...isolatedPython,'-c',hostProbe],{cwd:home,env:childEnvironment(),signal,timeout:12000});
      if (result.code === 0) {
        const {executable,...facts} = JSON.parse(result.stdout.trim());
        if (facts.pythonVersion.startsWith('3.')) {
          const candidate = {command,prefix,executable,facts:{available:true,...facts}};
          if (facts.venvAvailable) return candidate;
          available ??= candidate;
        }
      }
    } catch { signal?.throwIfAborted(); }
  }
  return available ?? {facts:{available:false, pythonVersion:null, pipAvailable:false, venvAvailable:false, reason:'本机工作台未找到可运行的 Python 3 解释器。'}};
}
export async function inspectPythonHost(options) {
  const {facts} = await findHost(options);
  return facts.available ? {...facts,environmentRef:'system'} : facts;
}
// Local job adapters use the same discovered interpreter as environment preparation.
export async function resolveHostPython(options) {
  const host = await findHost(options);
  if (!host.facts.available) throw Error(host.facts.reason);
  return host.executable;
}


async function safeDirectory(parent, name, create = true) {
  const path = join(parent,name);
  if (create) await mkdir(path,{mode:0o700}).catch(e => {if (e.code !== 'EEXIST') throw e;});
  const stat = await lstat(path);
  if (!stat.isDirectory() || (await realpath(path)) !== path) throw Error('环境目录指向了项目存储以外的位置。');
  return path;
}
async function regularFile(path) {
  try {
    if ((await lstat(path)).isFile() && await realpath(path) === path) return true;
    throw Error('环境文件路径异常。');
  } catch (e) {if (e.code === 'ENOENT') return false; throw e;}
}

const packageProbe = `
import sys, json, importlib, importlib.util, importlib.metadata as meta
from pathlib import Path
from pip._vendor.packaging.requirements import Requirement
packages, channel, target, envpath = json.loads(sys.argv[1])
if sys.prefix == sys.base_prefix or Path(sys.prefix).resolve() != Path(envpath).resolve():
    sys.exit("environment mismatch")
names = [r.split("==")[0] for r in packages]
report = dict(pythonVersion=sys.version.split()[0], packages=[], torch=None)
aliases = {"pillow":"PIL","pyyaml":"yaml","scikit-learn":"sklearn","opencv-python":"cv2","opencv-python-headless":"cv2","beautifulsoup4":"bs4","python-dateutil":"dateutil"}
name = None
try:
    for req, name in zip(packages, names):
        dist = meta.distribution(name)
        tops = (dist.read_text("top_level.txt") or "").splitlines()
        same_name = name.replace("-","_")
        module = aliases.get(name) or (same_name if importlib.util.find_spec(same_name) else None) or next((s for s in tops if s.isidentifier() and not s.startswith("_") and s not in ("tests","test")),name.replace("-","_"))
        importlib.import_module(module)
        report["packages"].append(dict(name=name,version=dist.version,importName=module))
        if "==" in req and not Requirement(req).specifier.contains(dist.version, prereleases=True):
            raise RuntimeError("VERSION_MISMATCH")
    if any(n in ${JSON.stringify([...tensorPackages])} for n in names):
        name = "torch"
        import torch
        gpu = torch.cuda.is_available()
        mps_backend = getattr(getattr(torch,"backends",None),"mps",None)
        mps = bool(mps_backend and mps_backend.is_available())
        device = target or ("cpu" if channel == "cpu" else "cuda" if channel.startswith("cu") or gpu else "cpu")
        t = report["torch"] = dict(version=str(torch.__version__),cudaAvailable=bool(gpu),cudaVersion=torch.version.cuda,
            mpsAvailable=mps,device=torch.cuda.get_device_name(0) if gpu else None,smokeDevice=None,smokeValue=None)
        if device == "cuda" and not gpu: raise RuntimeError("CUDA_UNAVAILABLE")
        if device == "mps" and not mps: raise RuntimeError("MPS_UNAVAILABLE")
        if channel.startswith("cu") and (not gpu or "cu"+str(torch.version.cuda).replace(".","") != channel):
            raise RuntimeError("CUDA_CHANNEL_UNAVAILABLE")
        if channel == "cpu" and torch.version.cuda:
            raise RuntimeError("CPU_CHANNEL_UNAVAILABLE")
        value = torch.tensor([2.,3.],device=device).square().sum().item()
        if value != 13: raise RuntimeError("TENSOR_FAILED")
        t.update(smokeDevice=device,smokeValue=value)
except Exception as e:
    message = str(e)
    missing = getattr(e, "name", None)
    report["error"] = dict(package=name,type=type(e).__name__,
        missing=missing if isinstance(missing,str) and all(part.isidentifier() for part in missing.split(".")) else None,
        native=any(text in message.lower() for text in ("dll load failed","winerror 126","cannot open shared object","library not loaded")),
        marker=message if str(e) in ("CUDA_UNAVAILABLE","MPS_UNAVAILABLE","CUDA_CHANNEL_UNAVAILABLE","CPU_CHANNEL_UNAVAILABLE","TENSOR_FAILED","VERSION_MISMATCH") else None)
print("YANXU_RESULT "+json.dumps(report,ensure_ascii=True))
`;

function installError(result, names) {
  const log = (result.stderr + '\n' + result.stdout);
  if (/SSL|CERTIFICATE_VERIFY_FAILED|ProxyError|timed out|Network is unreachable|connection refused|NameResolutionError|ConnectionError|Failed to establish a new connection/i.test(log)) return '无法从所选软件源下载依赖。请核对工作台所在机器的网络、代理或证书。';
  if (/No space left|not enough space|磁盘空间/i.test(log)) return '设备剩余磁盘空间不足。';
  if (/No matching distribution|Could not find a version/i.test(log)) return '所选软件源没有匹配当前系统、Python 版本与依赖清单的 wheel。';
  if (/ResolutionImpossible|conflicting dependencies|dependency conflict/i.test(log)) return '所选包版本存在依赖冲突。';
  return names.join('、')+' 的 pip 安装失败（退出码 '+String(result.code)+'）。';
}
function pinTorch(python, settings, names) {
  const program = 'import importlib.metadata as m,json,sys; print(json.dumps([x+"=="+m.version(x) for x in json.loads(sys.argv[1])]))';
  return runManagedPython(python,[...isolatedPython,'-c',program,JSON.stringify(names)],settings).then(result => {
    if (result.code !== 0) throw Error('无法核对已选定的 PyTorch 发行版本。');
    const pins = JSON.parse(result.stdout);
    return normalizeEnvironmentSpec({packages:pins}).packages;
  });
}

function pipProgress(announce) {
  let last = 0, downloading = false;
  return line => {
    const wheel = /^Downloading ([a-z0-9._+-]{1,200}\.whl) \(([0-9.,]+ [kmgt]?b)\)/i.exec(line);
    const collect = /^Collecting ([a-z0-9][a-z0-9._-]*)/i.exec(line);
    if (wheel && (!downloading || Date.now()-last>2000)) {
      downloading = true;
      last = Date.now();
      announce('install','正在下载 '+wheel[1]+'（'+wheel[2]+'）');
    } else if (collect && !downloading && Date.now()-last>2000) {
      last = Date.now();
      announce('install','正在解析依赖 '+collect[1]);
    } else if (line.startsWith('Installing collected packages:')) {
      announce('install','依赖已下载，正在写入项目环境');
    }
  };
}
async function installPackages({spec,python,settings,installing,announce}) {
  const {signal} = settings;
  let torchRequests = [], mainRequests = spec.packages;
  if (spec.torchChannel !== 'pypi') {
    torchRequests = spec.packages.filter(req => torchPackages.has(packageName(req)));
    mainRequests = spec.packages.filter(req => !torchPackages.has(packageName(req)));
  }
  let torchPins = [];
  for (const [requirements,index,group] of [
    [torchRequests,'https://download.pytorch.org/whl/'+spec.torchChannel,'PyTorch '+spec.torchChannel],
    [mainRequests,'https://pypi.org/simple','PyPI'],
  ]) {
    if (!requirements.length) continue;
    announce('install','正在从 '+group+' 核对并安装 '+requirements.join('、'));
    signal?.throwIfAborted();
    await writeFile(installing,'pip\n',{mode:0o600});
    const result = await runManagedPython(python,[...isolatedPython,'-m','pip','--disable-pip-version-check','--no-input',
      'install','--index-url',index,'--only-binary=:all:','--retries','2','--timeout','40',
      ...requirements,...torchPins],{...settings, timeout:45*60*1000,onLine:pipProgress(announce)});
    if (result.code !== 0) throw Error(installError(result,requirements));
    if (requirements === torchRequests && mainRequests.length) {
      const selected = [...new Set(['torch',...torchRequests.map(packageName)])];
      torchPins = await pinTorch(python, settings, selected);
    }
  }
}

export function provisionPythonEnvironment(options) {return processEnvironment(options,true);}
export function verifyPythonEnvironment(options) {return processEnvironment(options,false);}

async function processEnvironment({home,projectId,spec,signal,onProgress,expectedReceipt,verifyDevice},provision) {
  if (!validId(projectId)) throw Error('项目标识无效。');
  spec = normalizeEnvironmentSpec(spec);
  if (verifyDevice!==undefined && (provision || verifyDevice!==(expectedReceipt?.torch?.smokeDevice||'cpu'))) throw Error('复核设备必须与本次科学作业的已验收环境一致。');
  signal?.throwIfAborted();
  const environmentId = pythonEnvironmentId(projectId,spec);
  const key = environmentId.slice(3);
  const base = await realpath(home);
  const lock = join(base,key);
  const access=active.get(lock) || {writer:false,readers:0};
  if (access.writer || (provision && access.readers)) return {status:'blocked',environmentId,stage:'busy',reason:'相同项目的这份环境清单正在办理。'};
  if (provision) access.writer=true; else access.readers++;
  active.set(lock,access);
  let stage = 'inspect', evidence = {};
  const announce = (next,message) => {stage = next; onProgress?.({stage,message});};
  try {
    announce('inspect','正在核对本机 Python 与 venv');
    const host = await findHost({home:base,signal});
    if (!host.facts.available) throw Error(host.facts.reason);
    evidence.pythonVersion = host.facts.pythonVersion;
    if (provision && !host.facts.venvAvailable) throw Error('本机 Python 缺少 venv 或 ensurepip，无法创建隔离环境。');
    const root = await safeDirectory(base,'python-environments',provision);
    const workspace = await safeDirectory(root,key,provision);
    const scratch = await safeDirectory(workspace,'user',provision);
    const env = childEnvironment(scratch);
    const settings = {cwd:scratch,env,signal};
    const envdir = await safeDirectory(workspace,'venv',provision);
    const marker = join(workspace,'venv-ready');
    const installing = join(workspace,'install-in-progress');
    const baseIdentity = digest(JSON.stringify([host.executable,host.facts.pythonVersion]));
    const win = process.platform === 'win32';
    const python = join(envdir,win?'Scripts':'bin',win?'python.exe':'python');
    const pythonExists = await lstat(python).catch(e=>{if(e.code!=='ENOENT') throw e; return null;});
    const recordedBase = await regularFile(marker) ? (await readFile(marker,'utf8')).trim() : null;
    if (!pythonExists || recordedBase !== baseIdentity || await regularFile(installing) || !await regularFile(join(envdir,'pyvenv.cfg'))) {
      if (!provision) throw Error('原项目环境缺失、宿主解释器变化或上次安装中断，需要按原工单重新配置。');
      announce('create','正在创建本项目的独立 Python 环境');
      // A killed pip can leave metadata for a half-installed wheel. Rebuild from the project cache.
      await rm(marker,{force:true});
      await rm(envdir,{recursive:true,force:true});
      await safeDirectory(workspace,'venv');
      const result = await runManagedPython(host.command,[...host.prefix,...isolatedPython,'-m','venv',...(process.platform === 'darwin' ? [] : ['--copies']),envdir],settings);
      if (result.code !== 0) throw Error('Python 创建 venv 或引导 pip 失败，请核对解释器组件和磁盘空间。');
      await writeFile(marker,baseIdentity+'\n',{flag:'wx',mode:0o600});
      await rm(installing,{force:true});
    }
    const pythonIsOriginal = process.platform === 'darwin' && await realpath(python) === await realpath(host.executable);
    if (await realpath(dirname(python)) !== dirname(python) || (!pythonIsOriginal && !await regularFile(python)) ||
      !await regularFile(join(envdir,'pyvenv.cfg')) || !/^include-system-site-packages\s*=\s*false\s*$/mi.test(await readFile(join(envdir,'pyvenv.cfg'),'utf8'))) {
      throw Error('原项目的隔离解释器或配置不完整。');
    }
    const bootstrapCheck = 'import sys, pathlib, pip; sys.exit(0 if sys.prefix!=sys.base_prefix and pathlib.Path(sys.prefix).resolve()==pathlib.Path(sys.argv[1]).resolve() else 1)';
    if ((await runManagedPython(python,[...isolatedPython,'-c',bootstrapCheck,envdir],settings)).code !== 0) throw Error('无法验证项目解释器和 pip。');
    if (provision) await installPackages({spec,python,settings,installing,announce});
    announce('verify','正在核对包依赖、执行导入和适用的张量自检');
    const check = await runManagedPython(python,[...isolatedPython,'-m','pip','check'],settings);
    if (check.code !== 0) throw Error('pip check 检测到依赖缺失或版本冲突。');
    if (provision) await rm(installing,{force:true});
    const result = await runManagedPython(python,[...isolatedPython,'-c',packageProbe,JSON.stringify([spec.packages,spec.torchChannel,verifyDevice||spec.targetDevice||null,envdir])],settings);
    const line = result.stdout.trim().split(/\r?\n/).findLast(s=>s.startsWith('YANXU_RESULT '));
    if (result.code !== 0 || !line) throw Error('项目解释器未完成导入与设备自检。');
    const {error,...report} = JSON.parse(line.slice('YANXU_RESULT '.length));
    evidence = report;
    if (error?.marker === 'CUDA_UNAVAILABLE') throw Error('指定 CUDA 张量自检，但当前项目解释器未发现可用的 CUDA 设备。');
    if (error?.marker === 'MPS_UNAVAILABLE') throw Error('指定 MPS 张量自检，但当前项目解释器未发现可用的 MPS 设备。');
    if (error?.marker === 'CUDA_CHANNEL_UNAVAILABLE') throw Error('实测 CUDA 不可用或 CUDA 运行时与选定的 '+spec.torchChannel+' 不匹配，GPU 张量自检未通过。');
    if (error?.marker === 'VERSION_MISMATCH') throw Error(error.package+' 的实测安装版本与清单不符。');
    if (error?.marker === 'CPU_CHANNEL_UNAVAILABLE') throw Error('实测 PyTorch 版本与 CPU 软件源不匹配。');
    if (error?.native) throw Error(error.package+' 导入失败，当前机器缺少兼容的动态运行库或驱动。');
    if (error?.type === 'ModuleNotFoundError' && error.missing) throw Error(error.package+' 导入时找不到模块 '+error.missing+'。');
    if (error) throw Error(error.package + ' 的导入或张量自检失败（'+error.type+'）。');
    if (expectedReceipt?.environmentId && expectedReceipt.environmentId !== environmentId) throw Error('已登记回执属于另一份项目环境。');
    for (const previous of expectedReceipt?.packages ?? []) {
      const current = report.packages.find(pkg=>pkg.name===previous.name);
      if (current?.version !== previous.version) throw Error(previous.name+' 的实测版本与上次就绪回执不一致。');
    }
    if (expectedReceipt?.torch?.smokeDevice === 'cuda' && report.torch?.smokeDevice !== 'cuda') {
      throw Error('上次通过的 GPU 张量自检在当前设备无法复现。');
    }
    const interpreterRef = ['python-environments',key,'venv',win?'Scripts':'bin',win?'python.exe':'python'].join('/');
    return {status:'ready',environmentId,interpreterRef,...evidence,verifiedAt:new Date().toISOString()};
  } catch (error) {
    signal?.throwIfAborted();
    const reason = error.code === 'ENOENT' ? '工作台数据目录里没有可复用的原项目环境或解释器。' : error.code ? '项目环境受阻（'+error.code+'），请核对数据目录与本机解释器。' : error.message;
    return {status:'blocked',environmentId,stage,...evidence,reason};
  } finally {
    if (provision) access.writer=false; else access.readers--;
    if (!access.writer && !access.readers) active.delete(lock);
  }
}
