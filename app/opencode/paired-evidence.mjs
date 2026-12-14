import {createHash} from 'node:crypto';
import {z} from 'zod';
import {keepEvidence} from './evidence-cache.mjs';

const id=z.string().min(1).max(128);
export const pairedQuery=z.object({
 batch:id.optional(), sample:id.optional(), offset:z.number().int().nonnegative().optional()
}).strict().optional().describe('空对象查批次目录，batch 读原行，可指定 sample 或 offset。');
const pageSize=20;

// An input receipt is a fixed snapshot, not a measured result or a mutable row pointer.
export function pairedPage(experiment,{batch,sample,offset=0}){
 if(experiment?.type!=='paired-values')throw Error('当前会话没有配对数据。');
 const {metric,unit,better,batches}=experiment;
 if(!batch){
  if(sample)throw Error('请同时指定对象所在的批次。');
  const items=batches.slice(offset,offset+pageSize).map(b=>({id:b.id,count:b.rows.length}));
  return {metric,unit,better,items,total:batches.length,nextOffset:offset+items.length<batches.length?offset+items.length:null};
 }
 const selected=batches.find(b=>b.id===batch);
 if(!selected)throw Error('未找到此批次，请先查当前批次目录。');
 if(sample&&offset)throw Error('按对象核对原行时请省略偏移量。');
 const start=sample?selected.rows.findIndex(row=>row.id===sample):offset;
 const rows=selected.rows.slice(start,start+(sample?1:pageSize));
 if(start<0||!rows.length)throw Error('该批次没有此对象或行。');
 const hash=createHash('sha256').update(JSON.stringify([metric,unit,better,selected])).digest('hex');
 const ref='X:paired-input/'+hash+'/'+start+'-'+rows.length;
 return {ref,kind:'paired-input',origin:{batch,sha256:hash},data:{
  title:'配对输入 '+batch,metric,unit,better,batch,offset:start,total:selected.rows.length,rows:structuredClone(rows),
  nextOffset:!sample&&start+rows.length<selected.rows.length?start+rows.length:null
 }};
}

export function registerProjectState(server,description,schema,state,{project,save}){
 server.sharedTool('project_state',description,schema,(args={},delivery)=>{
  if(!args.paired)return state(args);
  if(args.turn)throw Error('请分开查委托和配对输入。');
  const receipt=pairedPage(project.cp.experiment,args.paired);
  if(receipt.ref){
   if(!project.cp.archivedEvidence?.[receipt.ref])keepEvidence(project,save,{[receipt.ref]:receipt});
   delivery.afterReply(sent=>{if(sent)server.supplied.add(receipt.ref);});
  }
  return receipt;
 },undefined,{observeDelivery:true});
}
