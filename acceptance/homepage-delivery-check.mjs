import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkSiteLinks} from './site-links.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'dist');
const pages = join(dist, 'pages');
const workbench = join(dist, 'workbench/public');

const sourceLinks = await checkSiteLinks(join(root, 'docs'));
assert(sourceLinks.has('../README.md'));
const appLinks = await checkSiteLinks(join(workbench, 'about'));
const pageLinks = await checkSiteLinks(pages);
assert(appLinks.has('../') && appLinks.has('../research-team.zip'));
assert(!pageLinks.has('../'));
assert(appLinks.has('yanxu-readme.txt') && pageLinks.has('yanxu-readme.txt'));
const projectGuide = await readFile(join(pages, 'yanxu-readme.txt'), 'utf8');
assert.equal(projectGuide, await readFile(join(workbench, 'about/yanxu-readme.txt'), 'utf8'));
assert(projectGuide.includes('npm run workbench') && projectGuide.includes('源码路径 workflow/README.md'));
assert(!projectGuide.includes(']('), '独立下载的项目说明应保留源码路径或完整网址');
for (const name of ['research-team.zip', 'yanxu-source.zip']) {
  assert(pageLinks.has('downloads/' + name));
}
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
for (const [file, source] of [
  ['research-team.zip', join(workbench, 'research-team.zip')],
  ['yanxu-source.zip', join(dist, manifest.name + '.zip')],
]) {
  assert((await readFile(join(pages, 'downloads', file))).equals(await readFile(source)), file);
}
console.log('通过 · 源码、App 和静态主站的栏目、跨页锚点和资源均可访问，两个下载包与构建产物逐字节一致。');
