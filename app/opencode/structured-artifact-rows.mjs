import {materialFormats} from '../workflow/material-formats.mjs';
import {decimalNumber} from '../workflow/adapters/decimal.mjs';

// A bad selection can be corrected by the caller. Host and storage failures keep their identity.
export class ArtifactRowError extends Error {}

function pointerValue(document, pointer) {
  if (!pointer.startsWith('/') || /~(?![01])/u.test(pointer)) throw new ArtifactRowError('JSON 的 row 请用原文件的 JSON Pointer，例如 /rows/0。');
  let row = document;
  for (const part of pointer.slice(1).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!row || typeof row !== 'object' || !Object.hasOwn(row, key)) throw new ArtifactRowError('原件没有这个行位置：'+pointer);
    row = row[key];
  }
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new ArtifactRowError('row 必须定位一条对象记录。');
  return row;
}

// JSON.parse validates the document. For partial citations, index the byte-independent
// UTF-16 boundaries of the requested objects, even when several rows have the same value.
function jsonLocations(text, requested) {
  const stack=[], locations=new Map();
  const tokens=/"[^"\\]*(?:\\.[^"\\]*)*"|[\[\]{},]/g;
  for (let match; (match=tokens.exec(text));) {
    const token=match[0], parent=stack.at(-1);
    if (token==='{' || token==='[') {
      const path=parent ? parent.path+'/'+parent.key : '';
      stack.push({path,start:match.index,array:token==='[',key:token==='['?0:null});
    } else if (token==='}' || token===']') {
      const {path,start}=stack.pop();
      if (requested.has(path)) locations.set(path,{start,end:tokens.lastIndex});
    } else if (token===',') {
      parent.key=parent.array?parent.key+1:null;
    } else if (parent && parent.key===null) {
      parent.key=JSON.parse(token).replaceAll('~','~0').replaceAll('/','~1');
    }
  }
  return locations;
}

// One pass over the original file. Keep only the nominated records, never split on
// newlines inside a quoted field, and count CRLF as one physical line.
function csvLocations(text, requested) {
  const records=new Map(), field=/(?:"([^"]*(?:""[^"]*)*)"|([^",\r\n]*))(,|\r\n|\r|\n|$)/y;
  let headers, line=1;
  while (field.lastIndex<text.length) {
    const start=field.lastIndex, first=line, cells=[];
    for (;;) {
      const match=field.exec(text);
      if (!match) throw new ArtifactRowError('CSV 第 '+line+' 行的引号或分隔符无效。');
      const [,quoted,plain,separator]=match;
      if (quoted!==undefined) for (const _ of quoted.matchAll(/\r\n|\r|\n/g)) line++;
      cells.push(plain??quoted.replaceAll('""','"'));
      if (separator===',') continue;
      const end=field.lastIndex-separator.length;
      if (!headers) {
        if (cells.some(cell=>!cell.trim()) || new Set(cells).size!==cells.length)
          throw new ArtifactRowError('CSV 首行列名不能为空或重复。');
        headers=cells;
      } else {
        if (cells.length!==headers.length) throw new ArtifactRowError('CSV 第 '+first+' 行列数与表头不同。');
        const pointer='L'+first;
        if (requested.has(pointer)) records.set(pointer,{start,end,endLine:line,row:Object.fromEntries(headers.map((key,i)=>[key,cells[i]]))});
      }
      line++;
      break;
    }
  }
  return records;
}

function requireVisible(location, from, to) {
  if (!location || location.start<from || location.end>to)
    throw new ArtifactRowError('所引片段未包含完整记录。请用 read_job_artifact 回读对应行，再引用返回的 ref。');
}

export function structuredArtifactRows(text, name, requested) {
  if (materialFormats.resolve(name).id==='csv') {
    const records=csvLocations(text,requested);
    return (pointer,from,to)=>{
      const record=records.get(pointer);
      if (!record) throw new ArtifactRowError('CSV 的 row 请用数据记录起始物理行，如 L2。表头计入行号。');
      requireVisible(record,from,to);
      return {row:record.row,endLine:record.endLine,format:'csv'};
    };
  }
  let doc, locations;
  try {
    // Node's parser supplies each original numeric token even after rounding.
    // Keep a rejected number as NaN so a different row is still usable and
    // an invalid row-level ID cannot silently inherit a document-level ID.
    doc=JSON.parse(text,(_key,value,context)=>typeof value==='number'?decimalNumber(context.source):value);
  } catch { throw new ArtifactRowError('需要可定位对象行的 UTF-8 JSON 或有表头的 .csv 原件。'); }
  return (pointer,from,to)=>{
    const row=pointerValue(doc,pointer);
    if (from>0 || to<text.trimEnd().length) {
      locations??=jsonLocations(text,requested);
      requireVisible(locations.get(pointer),from,to);
    }
    return {doc,row,format:'json'};
  };
}

// CSV carries no types. Match a key only if its exact text or decimal value
// identifies one unambiguous declared member. Never coerce JSON strings.
export function coverageValues(source, columns, values) {
  const key=source.row[columns.field], raw=source.row[columns.observation];
  if (source.format!=='csv') return {member:key,value:raw};
  const number=decimalNumber(key);
  const matches=values.filter(v=>v===key || v===number);
  const value=/^(true|false)$/i.test(raw)?raw.toLowerCase()==='true':decimalNumber(raw);
  return {member:matches.length===1?matches[0]:undefined,value};
}
