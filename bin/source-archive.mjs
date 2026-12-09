// Prepare a self-contained source tree from individually reviewed files.
import {mkdir, mkdtemp, readFile, realpath, rename, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

import {copyPublicFile, publicFiles, publicPath} from './public-files.mjs';
import {zipDirectory} from './zip-directory.mjs';
import {writePromptWorkspace} from './prompt-hosts.mjs';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const manifest = JSON.parse(await readFile(await publicPath('package.json'), 'utf8'));
const stage = await mkdtemp(join(tmpdir(), 'yanxu-source-'));
const project = join(stage, manifest.name);
const dist = join(root, 'dist');
await mkdir(dist, {recursive: true});
const output = await mkdtemp(join(dist, '.source-'));
try {
  for (const file of publicFiles) {
    await copyPublicFile(file, join(project, file));
  }
  await writePromptWorkspace(join(project, 'workflow'));
  const archive = join(output, manifest.name + '.zip');
  await zipDirectory(project, archive, manifest.name + '/');
  await rename(archive, join(dist, manifest.name + '.zip'));
  console.log('完整源码：dist/' + manifest.name + '.zip');
} finally {
  await rm(stage, {recursive: true, force: true});
  await rm(output, {recursive: true, force: true});
}
