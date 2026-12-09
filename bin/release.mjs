// Build a local development snapshot using the same file list as the runnable workspace.
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {copyPublicFile, publicFiles, publicPath} from './public-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(await publicPath('package.json'), 'utf8'));
const dist = join(root, 'dist');
await mkdir(dist, {recursive: true});
const stage = await mkdtemp(join(dist, '.snapshot-'));
try {
  const files = join(stage, 'package');
  for (const file of publicFiles) {
    if (manifest.files.some(entry => file === entry || file.startsWith(entry + '/'))) {
      await copyPublicFile(file, join(files, file));
    }
  }
  await writeFile(join(files,'README.md'), '# 研序命令行工作台\n\n本包使用 Node.js 24.14 或更新版本。解压后在 package 目录运行 `npm start`，按提示新建研究和配置模型。用 `npm start -- --example` 体验配对实验。\n\n命令行接受 Markdown 和纯文本。需要 PDF 对话工作台或四宿主独立工作流时，请下载完整源码包 yanxu-research-workflow.zip，或选用发行附件「研序-跨宿主科研班底.zip」。\n\n[项目主页与研究实录](docs/index.html) · [模块与数据说明](docs/modules.md) · [MIT 许可证](LICENSE)\n');
  const scripts = Object.fromEntries(['start', 'agent', 'research', 'board', 'knowledge'].map(name => [name, manifest.scripts[name]]));
  const {dependencies, ...cliManifest}=manifest;
  await writeFile(join(files, 'package.json'), JSON.stringify({...cliManifest, scripts}, null, 2) + '\n');

  const candidate = join(stage, 'snapshot.tgz');
  const bsdTar = /bsdtar/i.test(execFileSync('tar', ['--version'], {encoding: 'utf8'}));
  const ownership = bsdTar ? ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root']
    : ['--owner=0', '--group=0', '--numeric-owner'];
  execFileSync('tar', ['--format=ustar', ...ownership, '-czf', candidate, '-C', stage, 'package'], {env: {...process.env, COPYFILE_DISABLE: '1'}});
  execFileSync(process.execPath, [join(root, 'acceptance/distribution-check.mjs'), candidate], {stdio: 'inherit'});
  const archive = join(dist, '研序-开发快照.tgz');
  await rename(candidate, archive);
  console.log(archive);
} finally {
  await rm(stage, {recursive: true, force: true});
}
