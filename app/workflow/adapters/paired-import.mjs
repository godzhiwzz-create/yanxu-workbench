import {pairedValues} from './paired-values.mjs';
import {parsePairedCsv} from './paired-csv.mjs';

// A correction changes one complete batch. The analysis protocol and the order
// of all batches are part of its identity, even on projects with legacy IDs.
export function canEditPairedInput(cp){
 if(!cp)return true;
 const protocol=cp.outputs?.plan?.protocol,executor=protocol?.executor;
 if(!['intake','awaiting_data'].includes(cp.phase)||cp.database?.experiments?.length||cp.round>1)return false;
 if(protocol&&executor!=='unconfigured')return false;
 if(cp.phase==='awaiting_data'&&cp.experiment!=null&&executor!=='unconfigured')return false;
 return cp.experiment==null||cp.experiment.type==='paired-values'||executor==='unconfigured';
}

export function pairedImport(cp,{mode,files,metric,unit,better,batchId}){
 const previous=cp?.experiment?.type==='paired-values'?cp.experiment:null;
 if(!files?.length)throw Error('请先选择 CSV。');
 if(mode==='next'){
  if(cp?.phase!=='next_proposal'||!previous||files.length!==1)throw Error('下一轮须沿用已归档协议并提交一个新批次。');
  if(cp.round!==previous.batches.length)throw Error('已有后续批次，请先拟定下一批实验。');
  const nextBatch={id:batchId,rows:parsePairedCsv(files[0].text)};
  pairedValues(previous).appendBatch(nextBatch);
  return {nextBatch};
 }
 if(!canEditPairedInput(cp))throw Error('该实验已有冻结协议或归档，请核对当前方案。');
 if(mode==='correct'){
  if(!previous?.batches.some(b=>b.id===batchId)||files.length!==1)throw Error('请选择要修正的原批次并提交一个完整 CSV。');
  const rows=parsePairedCsv(files[0].text);
  const batches=previous.batches.map(batch=>batch.id===batchId?{id:batchId,rows}:batch);
  return {experiment:pairedValues({...previous,batches}).config};
 }
 if(mode!==(previous?'replace':'initial'))throw Error('请明确选择修正批次或整组替换。');
 const batches=files.map(({name,text})=>({id:name.replace(/\.csv$/i,''),rows:parsePairedCsv(text)}));
 return {experiment:pairedValues({type:'paired-values',metric,unit,better,batches}).config};
}
