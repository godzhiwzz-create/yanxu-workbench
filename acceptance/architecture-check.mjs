import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const {metafile} = await build({
  absWorkingDir:root, entryPoints:['bin/opencode-workbench.mjs','bin/research.mjs'],
  // The sibling PDF.js asset is emitted by the browser build.
  external:['./pdf.mjs'], platform:'node', format:'esm', bundle:true, packages:'external',
  outdir:'build-check', write:false, metafile:true,
});
for (const [file, metadata] of Object.entries(metafile.inputs)) {
  if (!file.startsWith('app/')) continue;
  for (const item of metadata.imports.filter(edge => !edge.external)) {
    assert(!item.path.startsWith('bin/'), file + ' 反向导入启动入口 ' + item.path);
    if (file.startsWith('app/workflow/')) {
      assert(!/^app\/(opencode|storage)\//.test(item.path), file + ' 领域逻辑依赖宿主或存储 ' + item.path);
    }
    if (file.startsWith('app/storage/')) {
      assert(!item.path.startsWith('app/opencode/'), file + ' 存储依赖宿主 ' + item.path);
    }
  }
}
assert(Object.hasOwn(metafile.inputs,'app/storage/shared-knowledge.mjs'));
console.log('通过 · 工作台与命令行的实际模块依赖符合领域、宿主和存储边界。');
