import {readFile} from 'node:fs/promises';
import {paperScopes} from '../app/workflow/paper-evidence.mjs';

const directory = new URL('../workflow-inputs/', import.meta.url);
const readJson = async path => JSON.parse(await readFile(new URL(path, directory), 'utf8'));

export async function loadPapers(withReadings = true) {
  const papers = await readJson('open-readings.json');
  if (!withReadings) return papers;
  return Promise.all(papers.map(async paper => {
    if (!/^[A-Z0-9_-]+$/.test(paper.id)) throw Error('无效的材料编号');
    const paperReading = await readJson('paper-evidence/' + paper.id + '.json');
    paperScopes(paper.id, paperReading);
    return {...paper, paperReading};
  }));
}
