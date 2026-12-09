import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {unzipSync} from 'fflate';
import {publicFiles} from '../bin/public-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const archive = unzipSync(await readFile(join(root, 'dist', manifest.name + '.zip')));
const workflow = await readdir(join(root, 'workflow'), {recursive:true, withFileTypes:true});
const files = [...publicFiles, ...workflow.filter(file => file.isFile()).map(file =>
  relative(root, join(file.parentPath, file.name)).split(sep).join('/'))];
assert.deepEqual(Object.keys(archive).sort(), files.map(file => manifest.name + '/' + file).sort());
for (const file of files) {
  const contents = await readFile(join(root, file));
  assert(contents.equals(archive[manifest.name + '/' + file]), '发行文件与项目不同：' + file);
}
console.log('通过 · 源码 ZIP 与项目内的 ' + files.length + ' 个公开文件逐字节一致。');
