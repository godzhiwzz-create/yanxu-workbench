// The plugin seeds a blank workspace from the same reviewed files as the portable kit.
// Never load executable code, target session IDs or host configuration from a project.
import {createHash, randomUUID} from 'node:crypto';
import {lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync,
  closeSync, writeFileSync, linkSync, unlinkSync} from 'node:fs';
import {join, dirname} from 'node:path';

export const roles = Object.freeze({knowledge:'知识主管', experiment:'实验主管', resources:'资源主管', maintenance:'项目管理主管'});
export const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
export const digest = text => createHash('sha256').update(text).digest('hex');
const kit = JSON.parse(readFileSync(new URL('./kit.json', import.meta.url), 'utf8'));
const index = 'knowledge/README.md';
const pending = '.yanxu-installing.json';
const manifest = 'yanxu-kit.json';
const hashes = JSON.parse(kit[manifest]).files;
for (const [path, hash] of Object.entries(hashes)) {
  requireThat(digest(kit[path]) === hash, '工作流安装文件校验失败');
}
export function slot(root, name, make = false) {
  const parts = name.split('/');
  let p = root;
  requireThat(realpathSync(root) === root, '项目目录发生变化');
  for (const [i, part] of parts.entries()) {
    requireThat(/^[a-zA-Z0-9_.-]+$/.test(part) && !part.endsWith('.'), '无效文件名');
    p = join(p, part);
    const last = i === parts.length - 1;
    let stat = lstatSync(p, {throwIfNoEntry:false});
    if (!last && make && !stat) {
      mkdirSync(p);
      stat = lstatSync(p);
    }
    requireThat(!stat || (last ? stat.isFile() && stat.nlink === 1 : stat.isDirectory()), '路径冲突，已保留原件');
  }
  return p;
}
export function read(root, name) {
  const path = slot(root, name);
  const stat = lstatSync(path, {throwIfNoEntry:false});
  if (!stat) return null;
  requireThat(stat.size <= 2 * 1024 * 1024, '项目控制文件过大');
  return readFileSync(path, 'utf8');
}
// Publish complete new files only. A failed competing write cannot replace user changes.
export function put(root, name, text) {
  const path = slot(root, name, true);
  if (read(root, name) === text) return;
  const temp = join(dirname(path), '.yx-' + randomUUID());
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, text); } finally { closeSync(fd); }
    linkSync(temp, path);
  } finally { unlinkSync(temp); }
}

// The editable activity page is not a routing table. Its declarations can
// detect a move, but cannot grant a new project, library or session identity.
const descriptor='.yanxu-project.json';
function declaration(page,label) {
  const fields=page.split(/\r?\n/).filter(line=>line.startsWith(label));
  requireThat(fields.length<=1,'当前页声明重复，未改变绑定');
  if(!fields.length)return null;
  const raw=fields[0].slice(label.length).trim();
  const target=raw.replace(/\s*(?:（.*）|\(.*\))$/u,'').trim();
  const markdown=/^\[[^\]]*\]\(([^)]+)\)$/.exec(target);
  return markdown?.[1]??target.replace(/^`([^`]+)`$/,'$1');
}
export function identity(root) {
  const page = read(root, 'handoff.md') ?? '';
  const id=declaration(page,'- 项目标识：');
  const library=declaration(page,'- 论文库入口：');
  const metadata=read(root,descriptor);
  // Old projects retain their original bindings without rewriting research notes.
  const stable=metadata===null ? {schema:1,project:id,index:library} : JSON.parse(metadata);
  requireThat(page.trim() && stable?.schema===1 && typeof stable.project==='string' &&
    /^[a-f0-9]{32}$/.test(stable.project) && (id===null||id===stable.project),'未找到唯一的研序项目标识或绑定已改变');
  requireThat(stable.index===index && (library===null||library===index),
    '此 DSH 插件使用项目内论文库，保留已有外部库绑定，请从原入口接续');
  for (const name of [index, 'experiments/README.md', 'orders/README.md', ...Object.keys(roles).map(r=>'rules/'+r+'/AGENTS.md')]) {
    requireThat(lstatSync(slot(root, name), {throwIfNoEntry:false})?.size, '缺少项目文件 ' + name);
  }
  return stable.project;
}

export function initialize(root) {
  const partial = read(root, pending);
  if (!partial && read(root, manifest)) return identity(root);
  if (!partial) {
    requireThat(readdirSync(root).every(n => ['.git','.DS_Store','desktop.ini','.dsh'].includes(n)),
      '请选择空白目录或已有研序项目，原文件已保留');
  }
  const hash = digest(kit[manifest]);
  const init = partial ? JSON.parse(partial) : {kit:hash, project:randomUUID().replaceAll('-',''), index};
  requireThat(init.kit === hash && init.index === index && /^[a-f0-9]{32}$/.test(init.project), '请用原版工作流续装');
  if (!partial) put(root, pending, JSON.stringify(init));
  for (const name of [...Object.keys(hashes), manifest]) {
    const text = name === 'handoff.md' ? kit[name].replace('项目标识：待分配','项目标识：'+init.project) : kit[name];
    put(root, name, text);
  }
  put(root,descriptor,JSON.stringify({schema:1,project:init.project,index})+"\n");
  const id = identity(root);
  unlinkSync(slot(root, pending));
  return id;
}

export function contract(role) {
  return kit['rules/'+role+'/AGENTS.md'];
}

export function prepareOrder(project, input) {
  const {order, revision, brief} = input;
  requireThat(typeof order==='string' && /^[A-Z][A-Z0-9_-]{0,31}$/.test(order) &&
    !/^(CON|AUX|PRN|NUL|COM[0-9]|LPT[0-9])$/.test(order) &&
    typeof revision==='string' && /^v[1-9][0-9]{0,5}$/.test(revision), '使用 O1、v1 形式的单号和版本');
  requireThat(Array.isArray(input.roles) && input.roles.length > 0 &&
    input.roles.every(r=>typeof r==='string' && Object.hasOwn(roles,r)) &&
    new Set(input.roles).size === input.roles.length, '接手岗位缺失、重复或无效');
  requireThat(typeof brief==='string' && brief.trim() && brief.length <= 12000 && !brief.includes('YX-ORDER'),
    '请填写委托目标、授权范围和交付要求');
  const meta = {project, order, revision, roles:[...input.roles].sort()};
  const body = '<!-- YX-ORDER '+JSON.stringify(meta)+' -->\n\n# '+order+' · '+revision+'\n\n'+brief.trim()+'\n';
  const path = 'orders/'+order+'/'+(revision==='v1'?'order.md':revision+'.md');
  return {...meta, path, hash:digest(body), body};
}
