// The browser and the local host import the same declarations. Runtime-specific code lives in their adapters.
const builtIns=[
  {id:'png',extensions:['png'],kind:'image',mediaType:'image/png',viewer:'image',reader:'image'},
  {id:'jpeg',extensions:['jpg','jpeg'],kind:'image',mediaType:'image/jpeg',viewer:'image',reader:'image'},
  {id:'gif',extensions:['gif'],kind:'image',mediaType:'image/gif',viewer:'image'},
  {id:'webp',extensions:['webp'],kind:'image',mediaType:'image/webp',viewer:'image'},
  {id:'mp4',extensions:['mp4','m4v'],kind:'video',mediaType:'video/mp4',viewer:'video',reader:'video'},
  {id:'webm',extensions:['webm'],kind:'video',mediaType:'video/webm',viewer:'video',reader:'video'},
  {id:'pdf',extensions:['pdf'],kind:'pdf',mediaType:'application/pdf',viewer:'pdf',reader:'pdf'},
  {id:'markdown',extensions:['md','markdown'],kind:'markdown',mediaType:'text/markdown',viewer:'markdown'},
  {id:'csv',extensions:['csv'],kind:'table',mediaType:'text/csv',viewer:'table'},
  {id:'tsv',extensions:['tsv'],kind:'table',mediaType:'text/tab-separated-values',viewer:'table'},
  {id:'text',extensions:['txt','log'],kind:'text',mediaType:'text/plain',viewer:'text'},
  {id:'json',extensions:['json'],kind:'json',mediaType:'application/json',viewer:'json'},
  {id:'docx',extensions:['docx'],kind:'document',mediaType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}
];
const unknown=Object.freeze({id:'file',kind:'file',mediaType:'application/octet-stream'});
const identifier=/^[a-z][a-z0-9._-]*$/;
const suffix=/^[a-z0-9][a-z0-9_+-]*(?:\.[a-z0-9][a-z0-9_+-]*)*$/;
const mime=/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

// Matches filename suffixes, not file content. A reader or viewer still checks the bytes it can handle.
export function createMaterialFormats(additions=[]){
  const bySuffix=new Map(),ids=new Set([unknown.id]);
  for(const {id,extensions,kind,mediaType,viewer,reader} of [...builtIns,...additions]){
    const names=[id,kind,...(viewer===undefined?[]:[viewer]),...(reader===undefined?[]:[reader])];
    if(names.some(key=>typeof key!=='string'||!identifier.test(key))||typeof mediaType!=='string'||!mime.test(mediaType)||
      !Array.isArray(extensions)||!extensions.length)throw Error('材料格式声明缺少有效标识、MIME 类型或扩展名。');
    if(ids.has(id))throw Error('材料格式标识重复：'+id);
    ids.add(id);
    const entry=Object.freeze({id,kind,mediaType,...(viewer?{viewer}:{}),...(reader?{reader}:{})});
    for(const ext of extensions){
      if(typeof ext!=='string'||!suffix.test(ext))throw Error('材料扩展名须为不带前导点的小写后缀：'+ext);
      if(bySuffix.has(ext))throw Error('材料扩展名重复：'+ext);
      bySuffix.set(ext,entry);
    }
  }
  return Object.freeze({
    resolve(name){
      if(typeof name!=='string')return unknown;
      const base=name.split(/[/\\]/).at(-1).toLowerCase();
      // Prefer the longest registered suffix, e.g. a compound suffix over its compression extension.
      for(let dot=base.indexOf('.',1);dot!==-1;dot=base.indexOf('.',dot+1)){
        const entry=bySuffix.get(base.slice(dot+1));
        if(entry)return entry;
      }
      return unknown;
    }
  });
}

// Install additional source-controlled format declarations here, or inject an isolated catalog when embedding.
export const materialFormats=createMaterialFormats();
