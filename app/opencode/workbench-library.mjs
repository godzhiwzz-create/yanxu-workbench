import {createExperimentCatalog} from './experiment-catalog.mjs';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {externalPaperRefs,paperUse,registeredRuns} from '../workflow/vault.mjs';
import {readEdition,vaultCatalog} from '../storage/shared-knowledge.mjs';
import {WorkbenchError} from './workbench-errors.mjs';

export function workbenchLibrary({ref,scope,store,home,hostJobs}){
 if(!ref)return vaultCatalog();
 if(!/^[a-f0-9]{64}$/.test(ref))throw new WorkbenchError('invalid_request','读本版本无效。');
 const note=readEdition(ref,scope,{directory:!scope,entries:createExperimentCatalog({store,hostJobs})?.entries()});
 if(scope)return note;
 const hashes=new Set(),uses=[];
 if(/^[a-f0-9]{64}$/.test(note.original||''))hashes.add(note.original);
 const external=externalPaperRefs(note.origin,ref);
 for(const project of store.projectsWithPaper(note.id,external)){
  const use=paperUse(project,note.origin,external);
  if(!use)continue;
  uses.push(use);
  for(const {origin,run} of registeredRuns(project)){
   if(origin.run!==note.origin.run||origin.id!==note.id||origin.revision!==note.origin.revision)continue;
   const hash=run.database.orders.find(o=>o.id==='K1')?.sourceRefs?.find(p=>p.id===note.id)?.original;
   if(/^[a-f0-9]{64}$/.test(hash||''))hashes.add(hash);
  }
 }
 const hash=hashes.size===1?[...hashes][0]:null;
 const original=hash&&existsSync(join(home,'originals',hash+'.pdf'))?hash:null;
 const pdf=note.directory.some(s=>s.kind==='PDF 原文文本');
 const originalNotice=hash?'本机缺少此版本登记的 PDF 原件。':'此版本缺少可唯一核对的 PDF 原件指纹，可回读已保存的转录。';
 const experiments=note.experiments.map(({runFile,...record})=>{
  if(record.jobId)return {...record,projectId:record.run};
  const local=store.archivedProject(record.run,record.experiment);
  return {...record,projectId:local?.id||null};
 });
 return {...note,scopes:note.directory,directory:undefined,uses,experiments,original,...(pdf&&!original?{originalNotice}:{})};
}
