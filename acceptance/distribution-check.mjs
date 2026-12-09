// Run against a clean unpacking, without inheriting any research configuration or credentials.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {checkSiteLinks} from './site-links.mjs';

const archive = process.argv[2];
assert(archive, '需要一个已打包的源码归档');
const temp = await mkdtemp(join(tmpdir(), 'yanxu-product-'));
try {
  const home = join(temp, 'home');
  await mkdir(home);
  const env = {PATH: process.env.PATH, HOME: home, USERPROFILE: home, RESEARCH_CONFIG_DIR: join(home, 'config')};
  function run(program, args, cwd, input = '') {
    const out = spawnSync(program, args, {cwd, env, input, encoding: 'utf8', timeout: 10000});
    assert.equal(out.status, 0, out.error?.message || out.stderr);
    return out.stdout;
  }
  run('tar', ['-xzf', resolve(archive)], temp);
  const root = join(temp, 'package');
  const contents = await readdir(root);
  for (const name of ['AGENTS.md', 'README.md', '.qoder', 'LICENSE']) assert(contents.includes(name), name);
  for (const name of ['acceptance', 'runs', 'node_modules']) assert(!contents.includes(name), name);
  for (const role of ['experiment', 'resources']) await access(join(root,'.qoder','agents','research-'+role+'.md'));
  assert(!(await readdir(join(root,'.qoder','agents'))).includes('research-knowledge.md'));
  const guide=await readFile(join(root,'README.md'),'utf8');
  assert(guide.includes('npm start')&&!guide.includes('npm run workbench')&&!guide.includes('(workflow/'));
  await checkSiteLinks(join(root, 'docs'));
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.private, true);
  assert(!Object.hasOwn(manifest, 'version'));
  for (const file of [...manifest.files, ...Object.values(manifest.exports)]) await access(join(root, file));
  function invoke(args, input) { return run(process.execPath, args, root, input); }
  assert.match(invoke(['bin/start.mjs'], '0\n'), /开始自己的研究/);
  assert.deepEqual(await readdir(home), []);
  assert.deepEqual(JSON.parse(invoke(['bin/knowledge.mjs','search','尚无材料'])),[]);
  await writeFile(join(temp, 'note.md'), '仓库尚未记录逐单耗时。');
  const out = invoke(['bin/start.mjs', '--new', '如何测量耗时？', '--paper', join(temp,'note.md'), '--prepare-only']);
  const project = out.match(/研究清单\s+([^\n]+)/u)?.[1];
  const session = out.match(/运行文件\s+([^\n]+)/u)?.[1];
  assert(project && session);
  const first = JSON.parse(invoke(['bin/agent.mjs', '--route', '--project', project, '--run', session]));
  assert.equal(first.status, 'needs_role');
  assert.equal(first.request.role, 'director');
  assert(!Object.hasOwn(first.request, 'input'));
  const original = JSON.parse(await readFile(first.request.requestFile, 'utf8'));
  assert.equal(original.input.materials.length, 1);
  assert.match(JSON.stringify(original.input.materials), /仓库尚未记录/);
  const resumed = JSON.parse(invoke(['bin/agent.mjs','--route','--run',session]));
  assert.equal(resumed.request.requestId, first.request.requestId);
  for (const file of original.policyFiles) await access(join(root,file));
  const {projectBoard} = await import(pathToFileURL(join(root, 'app/workflow/board.mjs')));
  const board = projectBoard(JSON.parse(await readFile(session, 'utf8')));
  assert.equal(board.experiments.length,0);
  console.log('开发快照独立解压检查通过，已覆盖自主建项、岗位入口、项目岗位与共享库入口、恢复与看板。');
} finally {
  await rm(temp, {recursive: true, force: true});
}
