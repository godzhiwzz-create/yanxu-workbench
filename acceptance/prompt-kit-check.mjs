// Check the two deliverables a researcher actually opens after building channels.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFile, readdir} from 'node:fs/promises';
import {posix} from 'node:path';
import {unzipSync, strFromU8} from 'fflate';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root));
const archive = await read('dist/研序-跨宿主科研班底.zip');
assert.deepEqual(await read('downloads/yanxu-workflow.zip'),archive,'仓内工作流 ZIP 与构建结果不一致，请运行 npm run channels -- --sync-workflow');
for (const alias of ['dist/研序-Codex提示词.zip', 'dist/workbench/public/research-team.zip', 'dist/workbench/public/codex-prompts.zip']) {
  assert.deepEqual(await read(alias), archive, alias);
}
const files = Object.fromEntries(Object.entries(unzipSync(archive)).map(([path, bytes]) => [path, strFromU8(bytes)]));
async function workspacePaths(directory) {
  const paths = [];
  for (const entry of await readdir(new URL(directory + '/', root), {withFileTypes: true})) {
    const path = directory + '/' + entry.name;
    if (entry.isDirectory()) paths.push(...await workspacePaths(path));
    else paths.push(path.slice('workflow/'.length));
  }
  return paths;
}
assert.deepEqual((await workspacePaths('workflow')).sort(), Object.keys(files).sort(), 'Git 工作流文件清单');
for (const [path, content] of Object.entries(files)) {
  assert.equal((await read('workflow/' + path)).toString(), content, path);
}
const bootstrap = (await read('dist/研序-一份提示词启动班底.txt')).toString();
assert.equal((await read('downloads/yanxu-start.txt')).toString(),bootstrap,'仓内单文件提示词与构建结果不一致，请运行 npm run channels -- --sync-workflow');
const entries = JSON.parse(bootstrap.slice(bootstrap.indexOf('\n\n') + 2));
assert.equal(entries.length, Object.keys(files).length);
assert.deepEqual(Object.fromEntries(entries.map(({path,content}) => [path,content])), files);
const roles = ['knowledge','experiment','resources','maintenance'];
for (const role of roles) {
  const name = 'research-' + role;
  for (const host of ['claude','codebuddy','qoder','codex']) {
    const path = host === 'codex' ? '.codex/agents/' + name + '.toml' : '.' + host + '/agents/' + name + '.md';
    assert.ok(files[path]?.includes('rules/' + role + '/AGENTS.md'), path);
    assert.ok(files[path].includes('handoff.md') && files[path].includes(role + '.md'), path);
    assert.ok(files[path].includes(host === 'codex' ? 'name = "' + name + '"' : '\nname: ' + name + '\n'), path);
  }
}
for (const path of ['AGENTS.md','rules/director/AGENTS.md','knowledge/README.md','experiments/README.md','team.md','rules/knowledge/paper-reading-workflow.md']) {
  assert.ok(files[path], path);
}
assert.equal(files['CLAUDE.md'].trim(), '@AGENTS.md');
assert.ok(files['.codebuddy/CODEBUDDY.md'].includes('AGENTS.md'));
for (const [path, text] of Object.entries(files)) {
  if (!path.endsWith('.md')) continue;
  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(match[1])) continue;
    const [file, anchor] = match[1].split('#');
    const target = file ? posix.join(posix.dirname(path),file) : path;
    assert.ok(Object.hasOwn(files,target), path + ' -> ' + target);
    if (anchor) {
      const headings = [...files[target].matchAll(/^#{1,6} (.+)$/gm)].map(m => m[1].toLowerCase().replaceAll(' ','-'));
      assert.ok(headings.includes(anchor), target + '#' + anchor);
    }
  }
}
console.log('班底 ZIP、文本启动包与本地下载一致；四宿主岗位、双库、交接规约和内部链接完整。');
const windows = process.platform === 'win32';
execFileSync(windows ? 'python' : 'python3', ['-I','-B',fileURLToPath(new URL('acceptance/portable-project-check.py', root))],
  {stdio:'inherit'});

execFileSync(windows ? 'python' : 'python3', ['-I','-B','-X','utf8',fileURLToPath(new URL('acceptance/team-sessions-check.py', root))],
  {stdio:'inherit'});
