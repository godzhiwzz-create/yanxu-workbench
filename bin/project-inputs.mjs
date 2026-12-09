import {parsePairedCsv} from '../app/workflow/adapters/paired-csv.mjs';
export {parsePairedCsv};
import {storedMaterial} from './shared-knowledge.mjs';
import {readFile} from 'node:fs/promises';
import {basename,dirname,extname,isAbsolute,relative,resolve,sep} from 'node:path';
import {paperScopes} from '../app/workflow/paper-evidence.mjs';
import {pairedValues} from '../app/workflow/adapters/paired-values.mjs';

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw Error(field + ' 需要填写文本。');
  return value.trim();
}
async function readText(path, label) {
  const bytes = await readFile(path);
  try {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch {throw Error(label+' 需要 UTF-8 编码。');}
}
async function jsonFile(path, label) {
  const body = await readText(path,label);
  try {return JSON.parse(body.replace(/^\uFEFF/, ''));}
  catch {throw Error(label + ' 需要有效的 UTF-8 JSON。');}
}
function uniqueId(value, seen, label) {
  const id = required(value, label);
  if (seen.has(id)) throw Error(label + ' 重复：' + id);
  seen.add(id);
  return id;
}

export async function loadProject(file) {
  const path = resolve(file), directory = dirname(path);
  const project = await jsonFile(path,'项目清单');
  if (!project || Array.isArray(project) || typeof project !== 'object') throw Error('项目清单需要一个对象。');
  const goal = required(project.goal,'goal');
  if (goal.length > 2000) throw Error('研究目标最多 2000 个字符。');
  const items = typeof project.papers === 'string'
    ? await jsonFile(resolve(directory,required(project.papers,'papers')),'论文目录') : project.papers;
  if (!Array.isArray(items) || !items.length) throw Error('papers 需要至少一份材料，或指向包含材料数组的 JSON 文件。');
  const paperIds = new Set();
  const sharedRefs=Object.create(null);
  const paperReads = items.map(async (p,index) => {
    const label = '材料 '+(index+1);
    if(p?.sharedRef!==undefined){
      if(Object.keys(p).length!==1 || typeof p.sharedRef!=='string')throw Error('共享材料仅需填写 sharedRef。');
      const paper=storedMaterial(p.sharedRef);
      uniqueId(paper.id,paperIds,label+' id');
      sharedRefs[paper.id]=p.sharedRef;
      return paper;
    }
    const id = uniqueId(p?.id,paperIds,label+' id');
    if ([...id].length > 128 || /[\/\\\[\]#?@\x00-\x1f\x7f]/.test(id)) {
      throw Error(label+' id 超出 128 字或包含证据地址的保留字符。');
    }
    if (/^(?:P|K|W|R|E|OBS-E)[1-9]\d*$/.test(id)) throw Error(label+' id 与工作流保留编号冲突。');
    const title = required(p.title,label+' title');
    const coverage = required(p.coverage,label+' coverage');
    let abstract, sourceKind, url;
    if (p.file !== undefined) {
      if (p.abstract !== undefined) throw Error(label+' 同时填写了 file 和 abstract，请保留一个来源。');
      const paperFile = required(p.file,label+' file');
      if (!['.md','.txt'].includes(extname(paperFile).toLowerCase())) throw Error(label+' 的 file 需要 UTF-8 .md 或 .txt 文本。');
      const source = resolve(directory,paperFile);
      abstract = await readText(source,label+' 正文');
      required(abstract,label+' 正文');
      sourceKind = '使用者提供的阅读文本';
      const local = relative(directory,source);
      const logical = (local === '..' || local.startsWith('..'+sep) || isAbsolute(local)) ? basename(source) : local.split(sep).join('/');
      url = p.url === undefined ? 'project/'+logical : required(p.url,label+' url');
    } else {
      abstract = required(p.abstract,label+' abstract');
      url = required(p.url,label+' url');
    }
    if (p.paperReading !== undefined) paperScopes(id,p.paperReading);
    return {id,title,url,coverage,abstract,...(sourceKind ? {sourceKind} : {}),
      ...(p.paperReading === undefined ? {} : {paperReading:p.paperReading})};
  });
  const papers = await Promise.all(paperReads);
  const source=Object.keys(sharedRefs).length?{goal,papers,sharedRefs}:{goal,papers};
  if (project.experiment == null) return {...source,experiment:null};
  const exp = project.experiment;
  if (exp.type !== 'paired-values') throw Error('experiment.type 须为 paired-values。');
  if (!Array.isArray(exp.batches) || !exp.batches.length) throw Error('experiment.batches 缺少 CSV 批次。');
  const batchIds = new Set();
  const batches = await Promise.all(exp.batches.map(async b => {
    const id = uniqueId(b?.id,batchIds,'实验批次 id');
    const csv = resolve(directory,required(b.csv,'批次 csv'));
    return {id,rows:parsePairedCsv(await readText(csv,'批次 CSV'))};
  }));
  const {config} = pairedValues({type:exp.type,metric:exp.metric,unit:exp.unit,better:exp.better,batches});
  return {...source,experiment:config};
}
