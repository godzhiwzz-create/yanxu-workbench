import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {attachmentLimit} from '../workflow/chat-attachments.mjs';
import {WorkbenchError} from './workbench-errors.mjs';

function invalid(){
 throw new WorkbenchError('invalid_request','本轮新文档与附件或原件不符，请重新选择材料。');
}

// A foreground question can interrupt a goal. Accept only a content-addressed
// addition to the live project, never a client copy of its earlier checkpoint.
export function turnDocuments(home,{documents,attachments,action}){
 if(documents===undefined)return [];
 if(action!=='talk'||!Array.isArray(documents)||documents.length>attachmentLimit||
    !Array.isArray(attachments)||attachments.length>attachmentLimit)invalid();
 const attached=new Set(attachments.filter(item=>item?.kind==='document').map(item=>item.id));
 return documents.map(doc=>{
  if(!doc||!attached.delete(doc.id))invalid();
  const {id,title,abstract,coverage,sourceKind,original,pageCount,textPageCount}=doc;
  if(typeof title!=='string'||!title.trim()||typeof abstract!=='string'||typeof coverage!=='string')invalid();
  const item={id,title,abstract,coverage,sourceKind,url:'project/'+encodeURIComponent(title)};
  if(sourceKind==='使用者提供的阅读文本'){
   const hash=createHash('sha256').update(title+'\n'+abstract).digest('hex');
   if(id!=='DOC-'+hash.slice(0,24)||!abstract.trim())invalid();
   return item;
  }
  if(typeof original!=='string'||!/^[a-f0-9]{64}$/.test(original)||id!=='PDF-'+original.slice(0,24)||
     !Number.isSafeInteger(pageCount)||pageCount<1||!existsSync(join(home,'originals',original+'.pdf')))invalid();
  if(sourceKind==='PDF 原页'&&!abstract)return {...item,original,pageCount};
  if(sourceKind!=='PDF 原文文本'||!abstract.trim()||!Number.isSafeInteger(textPageCount)||textPageCount<1||textPageCount>pageCount)invalid();
  return {...item,original,pageCount,textPageCount};
 });
}

export function appendDocuments(papers,documents){
 if(!documents.length)return papers;
 const current=new Map(papers.map(p=>[p.id,p]));
 for(const doc of documents){
  const prior=current.get(doc.id);
  if(!prior)current.set(doc.id,doc);
  else if(prior.original!==doc.original||(!doc.original&&(prior.title!==doc.title||prior.abstract!==doc.abstract)))invalid();
 }
 return [...current.values()];
}
