import {existsSync,realpathSync} from 'node:fs';
import {posix,join,sep} from 'node:path';
import {digest,put,read,requireThat,roles} from './project.mjs';

// A reply lives at the project root in chat but in a nested receipts folder
// on disk. Rebase actual in-project files, not URLs, fragments or code.
export function receiptMarkdown(root,reference,body) {
  const from=posix.dirname(reference);
  const inProject=name=>{
    if(name.startsWith('../') || name==='..' || posix.isAbsolute(name))return false;
    const path=join(root,name);
    try{return existsSync(path)&&realpathSync(path).startsWith(root+sep);}catch{return false;}
  };
  const target=link=>{
    const [,path,suffix]=/^([^?#]*)(.*)$/.exec(link);
    if(!path || /^(?:\/|[\w+.-]+:)/.test(path) || path.includes('\\'))return link;
    let decoded;
    try{decoded=decodeURIComponent(path);}catch{return link;}
    const name=posix.normalize(decoded);
    if(!inProject(name))return link;
    return posix.relative(from,name).split('/').map(encodeURIComponent).join('/')+suffix;
  };
  let fence;
  return body.split('\n').map(line=>{
    const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if(marker){if(!fence)fence=marker;else if(marker.startsWith(fence))fence=null;return line;}
    if(fence)return line;
    return line.replace(/(`+)[^\n]*?\1|(\]\(|^\s*\[[^\]]+\]:\s*)(<[^>]+>|(?:[^\s()]+|\([^()]*\))+)/g,
      (all,code,prefix,to)=>code?all:prefix+(to.startsWith('<')?'<'+target(to.slice(1,-1))+'>':target(to)));
  }).join('\n');
}

// A manually written summary may already occupy the conventional name. Bind
// only the actual host message. Preserve the draft; do not retry or overwrite it.
export function publishReceipt(root,order,role,reply) {
  const prefix='orders/'+order.order+'/receipts/'+order.revision+'-'+role;
  const content='# '+roles[role]+' · '+order.key+'\n\n'+receiptMarkdown(root,prefix+'.md',reply)+'\n';
  const receiptHash=digest(content);
  for(const reference of [prefix+'.md',prefix+'-'+receiptHash+'.md']){
    try{
      put(root,reference,content);
    }catch(error){
      if(error.code!=='EEXIST')throw error;
      if(read(root,reference)!==content)continue;
    }
    requireThat(read(root,reference)===content,'回执内容发生变化，原件已保留');
    return {reference,receiptHash};
  }
  throw Error('本版回执文件与消息指纹冲突，已保留原件');
}
