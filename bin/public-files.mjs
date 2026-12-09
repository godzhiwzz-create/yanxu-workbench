// All release formats share the same reviewed paths.
import {copyFile, lstat, mkdir, readFile, realpath} from 'node:fs/promises';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
export const publicFiles = ['package.json', ...(await readFile(join(root, 'bin/source-files.txt'), 'utf8')).trim().split(/\r?\n/)];

export async function publicPath(file) {
  const path = resolve(root, file);
  if (!publicFiles.includes(file) || path !== root + sep + file.split('/').join(sep)
      || path !== await realpath(path) || !(await lstat(path)).isFile()) {
    throw Error('公开清单只接受项目内的普通文件：' + file);
  }
  return path;
}

export async function copyPublicFile(file, target) {
  const path = await publicPath(file);
  await mkdir(dirname(target), {recursive: true});
  await copyFile(path, target);
}
