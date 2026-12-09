import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {copyPublicFile, publicFiles, publicPath} from './public-files.mjs';

export async function writeHomepage(directory, channel) {
  const assets = publicFiles.filter(file => file.startsWith('docs/assets/'));
  for (const file of ['docs/home.css', 'docs/home.js', 'docs/cpu-trial.md', 'docs/openapi.json', ...assets]) {
    await copyPublicFile(file, join(directory, file.slice('docs/'.length)));
  }
  await copyPublicFile('LICENSE', join(directory, 'license.txt'));
  const readme = await readFile(await publicPath('README.md'), 'utf8');
  // Keep references useful when the downloaded text is opened outside the source tree.
  const guide = readme.replace(/!?\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, target) => {
    if (target.startsWith('#')) return label;
    if (/^https?:\/\//.test(target)) return label + '（' + target + '）';
    return label + '（源码路径 ' + target + '）';
  });
  await writeFile(join(directory, 'yanxu-readme.txt'), guide);

  const pages = channel === 'pages';
  const team = pages ? 'downloads/research-team.zip' : '../research-team.zip';
  const documents = publicFiles.filter(file => /^docs\/[^/]+\.html$/.test(file));
  for (const file of documents) {
    const template = await readFile(await publicPath(file), 'utf8');
    const html = template
      .replaceAll('href="../LICENSE"', 'href="license.txt"')
      .replaceAll('href="../README.md"', 'href="yanxu-readme.txt"')
      .replaceAll('<!-- team-download -->', `<a class="delivery-link" href="${team}" download>下载工作流 ZIP</a>`)
      .replaceAll('<!-- workbench-link -->', pages ? '' : '<a class="delivery-link" href="../">打开个人工作台</a>')
      .replaceAll('<!-- source-download -->', pages ? '<a class="delivery-link" href="downloads/yanxu-source.zip" download>下载完整源码 ZIP</a>' : '');
    await writeFile(join(directory, file.slice('docs/'.length)), html);
  }
}
