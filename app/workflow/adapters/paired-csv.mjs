// The first column is an object identifier; commas and escaped quotes may appear
// inside quoted fields. Identifiers and numbers each occupy a single line.
function csvFields(line, number) {
  const pattern = /[ \t]*(?:"((?:[^"]|"")*)"[ \t]*|([^",]*))(,|$)/gy;
  const fields = [];
  for (;;) {
    const match = pattern.exec(line);
    if (!match) throw Error('CSV 第 ' + number + ' 行引号或字段分隔无效。');
    fields.push(match[1] === undefined ? match[2].trim() : match[1].replaceAll('""','"').trim());
    if (!match[3]) return fields;
  }
}
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
export function parsePairedCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  const headers = csvFields(lines[0] || '', 1);
  const names = ['id','baseline','candidate'];
  if (headers.length !== 3 || !names.every(name => headers.includes(name))) throw Error('CSV 表头需要 id,baseline,candidate 三列。');
  if (lines.length < 2) throw Error('CSV 缺少配对观测数据。');
  const seen = new Set();
  return lines.slice(1).map((line,i) => {
    const cells = csvFields(line,i+2);
    if (cells.length !== headers.length) throw Error('CSV 第 ' + (i+2) + ' 行列数与表头不同。');
    const row = Object.fromEntries(headers.map((header,n)=>[header,cells[n]]));
    const id = row.id;
    if (!id || seen.has(id)) throw Error('CSV 第 '+(i+2)+' 行对象 id 为空或重复。');
    seen.add(id);
    function number(field) {
      const value = Number(row[field]);
      if (!decimal.test(row[field]) || !Number.isFinite(value)) throw Error('CSV 第 '+(i+2)+' 行 '+field+' 需要有限数值。');
      return value;
    }
    return {id,baseline:number('baseline'),candidate:number('candidate')};
  });
}
