import {copyFile, mkdir, mkdtemp, readFile, rename, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeHomepage} from './homepage.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'dist');
const {name} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const stage = await mkdtemp(join(dist, '.pages-'));
try {
  await writeHomepage(stage, 'pages');
  const downloads = join(stage, 'downloads');
  await mkdir(downloads);
  await copyFile(join(dist, 'workbench/public/research-team.zip'), join(downloads, 'research-team.zip'));
  await copyFile(join(dist, name + '.zip'), join(downloads, 'yanxu-source.zip'));
  const site = join(dist, 'pages');
  await rm(site, {recursive: true, force: true});
  await rename(stage, site);
  console.log('可托管的项目主页与两个下载包：dist/pages/');
} finally {
  await rm(stage, {recursive: true, force: true});
}
