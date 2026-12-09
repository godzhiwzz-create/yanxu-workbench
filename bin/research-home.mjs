import {createHash} from 'node:crypto';
import {access,mkdir,mkdtemp,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,extname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {loadProject} from './project-inputs.mjs';

const example=fileURLToPath(new URL('../examples/paired-latency/project.json',import.meta.url));
const textFile=path=>['.md','.txt'].includes(extname(path).toLowerCase());
const hash=value=>createHash('sha256').update(value).digest('hex').slice(0,16);
const runFor=(file,dir)=>join(dir,hash(file)+'.json');
const shellPath=value=>"'"+value.replaceAll("'","'\\''")+"'";
export const usage=[
  'npm start                         新建研究、继续研究、打开项目或体验示例',
  'npm start -- --new "研究问题" --paper 材料目录 [--paper 文件] [--prepare-only]',
  'npm start -- --project 项目.json    从现有材料与目标开始',
  'npm start -- --resume 运行.json     接续已保存的研究',
  'npm start -- --example             打开随附的查询耗时示例'
].join('\n');

function localPath(input){
  const path=input.trim().replace(/^(["'])(.*)\1$/u,'$2');
  if(!path)throw Error('文件路径不能为空。');
  return resolve(path.startsWith('~/')?join(homedir(),path.slice(2)):path);
}
async function exists(path){
  try{await access(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
}
async function directory(path){
  try{return await readdir(path,{withFileTypes:true});}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
}
async function materialFiles(inputs){
  const files=new Set();
  for(const input of inputs){
    const path=await realpath(localPath(input));
    const info=await stat(path);
    if(info.isDirectory()){
      const names=(await directory(path)).filter(e=>e.isFile()&&!e.name.startsWith('.')&&textFile(e.name)).map(e=>e.name).sort();
      if(!names.length)throw Error('目录这一层没有 .md 或 .txt 材料：'+path);
      for(const name of names)files.add(join(path,name));
    }else{
      if(!info.isFile() || !textFile(path))throw Error('请选择 .md、.txt 文件或材料目录：'+path);
      files.add(path);
    }
  }
  if(!files.size)throw Error('请至少添加一份自己的 .md 或 .txt 材料。');
  return [...files];
}
async function importStudy(goal,inputs,projectsDir){
  if(!goal?.trim() || goal.trim().length>2000)throw Error('请输入 1 至 2000 字的研究问题。');
  const files=await materialFiles(inputs);
  await mkdir(projectsDir,{recursive:true,mode:0o700});
  const study=await mkdtemp(join(projectsDir,'study-'));
  try{
    await mkdir(join(study,'materials'),{mode:0o700});
    const papers=[];
    for(const source of files){
      const id='DOC-'+hash(source),ext=extname(source),title=basename(source,ext);
      const file='materials/'+id+ext.toLowerCase();
      const body=await readFile(source);
      let text;
      try{text=new TextDecoder('utf-8',{fatal:true}).decode(body);}
      catch{throw Error('材料须为 UTF-8 文本：'+source);}
      if(!text.trim())throw Error('材料为空：'+source);
      await writeFile(join(study,file),body,{flag:'wx',mode:0o600});
      papers.push({id,title: title||id,coverage:'研究者提供的 '+basename(source)+' 文本',file});
    }
    const project=join(study,'project.json');
    await writeFile(project,JSON.stringify({goal:goal.trim(),papers},null,2)+'\n',{flag:'wx',mode:0o600});
    return project;
  }catch(error){
    await rm(study,{force:true,recursive:true});
    throw error;
  }
}
async function studies(runsDir,projectsDir){
  const saved=new Map();
  for(const entry of await directory(runsDir)){
    if(!entry.isFile() || !entry.name.endsWith('.json'))continue;
    const path=join(runsDir,entry.name);
    try{
      const cp=JSON.parse(await readFile(path,'utf8'));
      if(cp.format==='research-flow/1')saved.set(path,{resume:path,label:cp.goal||'已保存研究',time:(await stat(path)).mtimeMs});
    }catch{/* An unreadable file is not a selectable run. */}
  }
  for(const entry of await directory(projectsDir)){
    if(!entry.isDirectory() || !entry.name.startsWith('study-'))continue;
    const project=join(projectsDir,entry.name,'project.json'),path=runFor(project,runsDir);
    if(saved.has(path))continue;
    try{
      const manifest=JSON.parse(await readFile(project,'utf8'));
      if(manifest.goal)saved.set(path,{project,label:'待阅读 · '+manifest.goal,time:(await stat(project)).mtimeMs});
    }catch{/* Only complete manifests enter the list. */}
  }
  return [...saved.values()].sort((a,b)=>b.time-a.time);
}
async function terminalPrompt(label){
  const io=createInterface({input:process.stdin,output:process.stdout});
  try{return await Promise.race([io.question(label),new Promise(resolve=>io.once('close',()=>resolve(null)))]);}
  finally{io.close();}
}
async function chooseStudy(runsDir,projectsDir,ask,log){
  for(;;){
    log('\n研序 · 研究工作台\n1  开始自己的研究\n2  继续已保存的研究\n3  打开已有项目清单\n4  体验查询耗时示例\n0  退出');
    const choice=(await ask('选择 › '))?.trim();
    if(choice==null || choice==='0' || choice==='/退出')return null;
    if(choice==='1'){
      const goal=await ask('你希望研究什么问题？ › ');
      if(!goal?.trim())continue;
      const papers=[];
      log('逐个输入论文或笔记的文件路径，也可以给一个目录读取该层的 .md、.txt。添加完按回车。');
      for(;;){
        const path=await ask('材料路径 › ');
        if(path===null)return null;
        if(!path.trim())break;
        papers.push(path);
      }
      return {newGoal:goal,papers};
    }
    if(choice==='2'){
      const rows=await studies(runsDir,projectsDir);
      rows.forEach((r,i)=>log((i+1)+'  '+r.label));
      const selected=await ask(rows.length?'输入序号或运行文件路径（回车返回） › ':'这里还没有保存的研究。输入运行文件路径（回车返回） › ');
      if(selected===null)return null;
      if(!selected.trim())continue;
      if(/^\d+$/.test(selected.trim())){
        const row=rows[Number(selected.trim())-1];
        if(row)return row;
        log('找不到这个序号。');continue;
      }
      return {resume:selected};
    }
    if(choice==='3'){
      const project=await ask('项目清单路径（回车返回） › ');
      if(project===null)return null;
      if(project.trim())return {project};
      continue;
    }
    if(choice==='4')return {example:true};
    log('请输入菜单里的序号。');
  }
}

export async function selectResearch(options={}, {ask=terminalPrompt,log=console.log}={}){
  const runsDir=resolve(options.dataDir||join(homedir(),'.yanxu','runs'));
  const projectsDir=options.dataDir?join(runsDir,'projects'):join(homedir(),'.yanxu','projects');
  const targets=[options.newGoal,options.resume,options.project,options.example].filter(v=>v!==undefined && v!==false);
  if(targets.length>1)throw Error('请选择新研究、现有项目、恢复记录或示例中的一项。');
  if((options.papers?.length || options.prepareOnly) && options.newGoal===undefined)throw Error('--paper 和 --prepare-only 与 --new 一起使用。');
  const selected=targets.length?options:await chooseStudy(runsDir,projectsDir,ask,log);
  if(!selected)return null;
  let file;
  if(selected.newGoal!==undefined){
    file=await importStudy(selected.newGoal,selected.papers||[],projectsDir);
    log('研究清单　'+file);
    if(options.prepareOnly){
      const dataOption=options.dataDir?' --data-dir '+shellPath(runsDir):'';
      log('运行文件　'+runFor(file,runsDir));
      log('开始研究　npm start -- --project '+shellPath(file)+dataOption);
      return null;
    }
  }else if(selected.project)file=localPath(selected.project);
  else if(selected.example)file=example;
  if(!file && !selected.resume)throw Error('请选择项目清单或已有运行文件。');
  const path=selected.resume?localPath(selected.resume):runFor(file,runsDir);
  const existing=await exists(path);
  if(selected.resume && !existing)throw Error('找不到要恢复的运行文件。');
  if(file && !existing)await loadProject(file);
  return {file,path,existing};
}
