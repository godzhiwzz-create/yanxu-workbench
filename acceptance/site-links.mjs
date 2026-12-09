import assert from 'node:assert/strict';
import {access, readFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const sections = ['index.html', 'agents.html', 'knowledge.html', 'modules.html', 'case.html'];

// Follow links in the delivered files, including when the user opens a local ZIP.
export async function checkSiteLinks(directory) {
  const documents = new Map();
  for (const name of sections) {
    const path = join(directory, name);
    const html = await readFile(path, 'utf8');
    const ids = [...html.matchAll(/\sid=["']([^"']+)["']/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, '页面锚点不可重复：' + name);
    documents.set(name, {html, ids: new Set(ids), destinations: new Set()});
  }

  const links = new Set();
  for (const [name, document] of documents) {
    const base = pathToFileURL(join(directory, name));
    for (const [, href] of document.html.matchAll(/\s(?:href|src)=["']([^"']+)["']/g)) {
      if (/^(https?:|mailto:|data:)/i.test(href)) continue;
      assert(!href.startsWith('/') && !/^[a-z][a-z\d+.-]*:/i.test(href), '站内地址必须支持子路径和本地文件：' + href);
      const target = new URL(href, base);
      const file = fileURLToPath(target);
      await access(file);
      links.add(href);
      if (!file.endsWith('.html')) continue;
      const next = basename(file);
      assert.equal(file, join(directory, next), name + ' 引用了站外的本地 HTML：' + href);
      assert(documents.has(next), name + ' 缺少站内页面：' + href);
      if (target.hash) {
        const id = decodeURIComponent(target.hash.slice(1));
        assert(documents.get(next).ids.has(id), name + ' 找不到目标锚点：' + href);
      }
      document.destinations.add(next);
    }
  }

  const reachable = new Set(['index.html']);
  for (const name of reachable) {
    for (const next of documents.get(name).destinations) reachable.add(next);
  }
  assert.deepEqual(reachable, new Set(sections), '访问者应能从首页到达全部栏目');
  return links;
}
