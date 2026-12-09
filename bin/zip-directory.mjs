import {readdir, readFile, writeFile} from 'node:fs/promises';
import {join, relative, sep} from 'node:path';
import {zipSync} from 'fflate';

// Both the prompt kit and the complete source archive contain regular public files.
// Stable paths, permissions and local calendar time make their checksums reproducible.
export async function zipDirectory(directory, target, prefix = '') {
  const entries = Object.create(null);
  const files = await readdir(directory, {recursive: true, withFileTypes: true});
  const paths = files.filter(entry => entry.isFile())
    .map(entry => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
  for (const path of paths) {
    entries[prefix + path] = await readFile(join(directory, path));
  }
  const archive = zipSync(entries, {mtime: new Date(2000, 0, 1), os: 3, attrs: 0o100644 << 16});
  await writeFile(target, archive);
}
