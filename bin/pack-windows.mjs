// Build a redistributable workbench on Windows x64 after npm ci.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {copyPublicFile, publicFiles} from './public-files.mjs';

if(process.platform !== 'win32' || process.arch !== 'x64'){
  throw Error('请在 Windows x64 上运行此构建，或在仓库启动 Windows portable 工作流。');
}
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const output = join(root,'dist');
for (const script of ['build-channels.mjs','source-archive.mjs','build-pages.mjs']) {
  execFileSync(process.execPath,[join(root,'bin',script)],{cwd:root,stdio:'inherit'});
}
const staging = await mkdtemp(join(tmpdir(),'yanxu-win-package-'));
const publishing = await mkdtemp(join(output,'.windows-'));
try {
  const portable = join(staging,'Yanxu');
  const runtime = join(portable,'runtime');
  const application = join(portable,'app');
  await mkdir(runtime,{recursive:true});
  // setup-node extracts the Node distribution, including its full third-party notices.
  await cp(process.execPath,join(runtime,'node.exe'));
  await cp(join(dirname(process.execPath),'LICENSE'),join(runtime,'LICENSE'));

  // Ship an interpreter with venv/ensurepip so a clean Windows workstation can prepare its first environment offline.
  const python = JSON.parse(execFileSync('python.exe',['-I','-c',
    'import json,sys,struct; print(json.dumps([sys.base_prefix,sys.version.split()[0],struct.calcsize("P")]))'
  ],{encoding:'utf8'}));
  const [base,version,pointerSize] = python;
  if (!version.startsWith('3.12.') || pointerSize !== 8) throw Error('Windows 便携包需要 x64 CPython 3.12。');
  const portablePython = join(runtime,'python');
  await mkdir(portablePython);
  for (const name of await readdir(base)){
    if (/^(?:pythonw?\.exe|python(?:3|312)\.dll|vcruntime[\w]+\.dll|license\.txt)$/i.test(name)){
      await cp(join(base,name),join(portablePython,name));
    }
  }
  for (const name of ['DLLs','Lib']){
    await cp(join(base,name),join(portablePython,name),{recursive:true,filter:path=>{
      const entry = relative(base,path).split(sep);
      return !entry.includes('__pycache__') && entry[1]!=='site-packages';
    }});
  }
  // Ship no packages from the build host. ensurepip supplies pip inside each project venv.
  await mkdir(join(portablePython,'Lib','site-packages'),{recursive:true});
  await readFile(join(portablePython,'LICENSE.txt'));

  for (const name of ['Start-Yanxu.cmd','README.txt']){
    const content = await readFile(join(root,'packaging','windows',name),'utf8');
    await writeFile(join(portable,name),content.replace(/\r?\n/g,'\r\n'));
  }
  await copyPublicFile('LICENSE',join(portable,'LICENSE'));
  await cp(join(output,'pages'),join(portable,'项目介绍'),{recursive:true});
  const entries = ['bin/opencode-workbench.mjs','docs/openapi.json','package.json','package-lock.json'];
  for(const file of publicFiles.filter(file => file.startsWith('app/') || entries.includes(file))){
    await copyPublicFile(file,join(application,file));
  }
  await cp(join(output,'workbench','public'),join(application,'dist','workbench','public'),{recursive:true});

  // Only use the locked dependency tree. Alternate OpenCode platform downloads and
  // the website compiler have already served their purpose in the build.
  const modules = join(root,'node_modules');
  const targetModules = join(application,'node_modules');
  const lock = JSON.parse(await readFile(join(root,'package-lock.json'),'utf8'));
  await cp(modules,targetModules,{recursive:true,filter:path=>{
    const name = relative(modules,path).split(sep).join('/');
    if (!name) return true;
    const [first,second] = name.split('/');
    if (first.startsWith('.') || first==='esbuild' || first==='@esbuild' || first.startsWith('opencode-windows-')) return false;
    if (first.startsWith('@') && !second) return true;
    const pkg = first.startsWith('@') ? first+'/'+second : first;
    return Object.hasOwn(lock.packages,'node_modules/'+pkg) && !name.endsWith('.map')
      && name!=='opencode-ai/bin/opencode.exe';
  }});
  // Ship one baseline binary so the runner CPU's AVX2 support does not constrain the user's PC.
  const baseline = join(modules,'opencode-windows-x64-baseline','bin','opencode.exe');
  const exe = join(targetModules,'opencode-ai','bin','opencode.exe');
  await mkdir(dirname(exe),{recursive:true});
  await cp(baseline,exe);
  const commit = execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  await writeFile(join(portable,'BUILD.txt'),[
    'Source commit: '+commit,'Platform: win32-x64','Node.js: '+process.version,'CPython: '+version+' (x64)',
    'OpenCode: '+lock.packages['node_modules/opencode-ai'].version+' (x64 baseline)','',
  ].join('\r\n'));

  const name = 'Yanxu-Windows-x64.zip';
  const archive = join(publishing,name);
  // The runner's PowerShell 7 writes ZIP entry names with portable '/' separators.
  execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
    "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:YANXU_BUILD_SOURCE, $env:YANXU_BUILD_ARCHIVE, [IO.Compression.CompressionLevel]::Optimal, $true)"
  ],{stdio:'inherit',env:{...process.env,YANXU_BUILD_SOURCE:portable,YANXU_BUILD_ARCHIVE:archive}});
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  await writeFile(join(publishing,'SHA256SUMS.txt'),hash.digest('hex')+'  '+name+'\n');
  await rename(archive,join(output,name));
  await rename(join(publishing,'SHA256SUMS.txt'),join(output,'SHA256SUMS.txt'));
  console.log('Windows x64 portable archive: '+join(output,name));
}finally{
  await rm(staging,{recursive:true,force:true});
  await rm(publishing,{recursive:true,force:true});
}
