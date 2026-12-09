import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Derived text is disposable. The original PDF and extractor version identify its pages.
export function pdfPageCache(home, original, version) {
  if (!/^[a-f0-9]{64}$/.test(original) || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) throw Error('无效的原件指纹或 PDF 解析器版本');
  const dir = join(home, 'cache', 'pdf-text-v1', version, original);
  const digest = body => createHash('sha256').update(body).digest('hex');
  function pathFor(page) {
    if (!Number.isSafeInteger(page) || page < 1) throw Error('无效的 PDF 页码');
    return join(dir, page + '.json');
  }
  return {
    async read(page) {
      let raw;
      try { raw = await readFile(pathFor(page), 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      let record;
      try { record = JSON.parse(raw); } catch { return; }
      if (record?.page === page && typeof record.body === 'string' && digest(record.body) === record.hash) return record.body;
    },
    async write(page, body) {
      const path = pathFor(page);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, randomUUID() + '.tmp');
      try {
        await writeFile(tmp, JSON.stringify({ page, body, hash: digest(body) }), { flag: 'wx', mode: 0o600 });
        await rename(tmp, path);
      } finally { await rm(tmp, { force: true }); }
    }
  };
}
