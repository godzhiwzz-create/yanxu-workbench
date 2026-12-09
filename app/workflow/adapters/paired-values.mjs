const requiredText=(value,name)=>{
 if(typeof value!=='string' || !value.trim())throw Error(name+' 须为非空文本');
 return value.trim();
};
function identifier(value,name){
 const id=requiredText(value,name);
 if(id.length>128 || id==='.' || id==='..' || /[/\\#?@\u0000-\u001f]/u.test(id))throw Error(name+' 过长或含有不能用于证据位置的字符');
 return id;
}
function distinct(items,name){
 if(new Set(items.map(x=>x.id)).size!==items.length)throw Error(name+' ID 重复');
 return items;
}
function finite(value,name){
 if(!Number.isFinite(value))throw Error(name+' 必须为有限数值，超出数值范围的差量无法核验');
 return value;
}
function mean(rows,field){
 // Sum with compensation before division so tiny values and cancellation retain precision.
 // Scale only when the unscaled intermediate sum is outside the number range.
 function total(scale){
  let sum=0,adjust=0;
  for(const row of rows){
   const term=row[field]/scale,next=sum+term;
   if(!Number.isFinite(next))return next;
   adjust+=Math.abs(sum)>=Math.abs(term)?(sum-next)+term:(term-next)+sum;
   sum=next;
  }
  return sum+adjust;
 }
 const sum=total(1);
 return finite(Number.isFinite(sum)?sum/rows.length:total(rows.length),field+' 的均值');
}
const schema=[
 {key:'means',question:'同一批配对样本数是多少，基线和候选均值、候选减基线的平均差量各是多少？'},
 {key:'direction',question:'按冻结的改善方向，改善、持平及退步的配对各有多少？'},
 {key:'pairs',question:'如何逐项核对每个配对的基线值、候选值、差量与变化方向？'}
];
function pairedBatch(batch){
 const id=identifier(batch?.id,'批次 ID');
 if(!Array.isArray(batch.rows) || !batch.rows.length)throw Error('批次 '+id+' 缺少配对观测');
 return {id,rows:distinct(batch.rows.map(row=>{
  const id=identifier(row?.id,'对象 ID');
  const baseline=finite(row.baseline,'基线值'),candidate=finite(row.candidate,'候选值');
  finite(candidate-baseline,'配对差量');
  return {id,baseline,candidate};
 }),'同批对象')};
}
export function pairedValues(input){
 const metric=requiredText(input.metric,'指标');
 if(typeof input.unit!=='string')throw Error('unit 须为文本，无单位时可留空');
 const unit=input.unit.trim(),better=input.better;
 if(!['higher','lower'].includes(better))throw Error('better 须选择 higher 或 lower');
 if(!Array.isArray(input.batches) || !input.batches.length)throw Error('至少提供一个有实际观测的批次');
 const batches=distinct(input.batches.map(pairedBatch),'批次');
 const config={type:'paired-values',metric,unit,better,batches},hashes=new Map();
 const source='使用者提供的配对数值，本机复算同一对象的基线与候选观测。';
 function appendBatch(input){
  if(!input || Object.keys(input).some(key=>!['id','rows'].includes(key)))throw Error('下一批只接受批次 ID 和配对行，指标条件沿用上一轮冻结协议。');
  const batch=pairedBatch(input),existing=batches.find(b=>b.id===batch.id);
  if(existing){
   const byId=new Map(existing.rows.map(row=>[row.id,row]));
   const same=batch.rows.length===byId.size&&batch.rows.every(row=>{
    const prior=byId.get(row.id);
    return prior&&prior.baseline===row.baseline&&prior.candidate===row.candidate;
   });
   throw Error(same?'该批次已经登记，请查看已有提案或归档。':'批次 ID 已用于不同观测，请核对新批次编号。');
  }
  return {...config,batches:[...batches,batch]};
 }
 async function protocol(round,{better:direction=better}={}){
  if(!['higher','lower'].includes(direction))throw Error('指标方向必须为 higher 或 lower');
  const batch=batches[round-1];
  if(!batch)throw Error('未提供这一轮的配对输入');
  const key=round+'-'+direction;
  if(!hashes.has(key)){
   const bytes=new TextEncoder().encode(JSON.stringify({metric,unit,better:direction,batch}));
   const hash=await crypto.subtle.digest('SHA-256',bytes);
   hashes.set(key,Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join(''));
  }
  return {executor:'paired-values-v1',batch:round,batchId:batch.id,metric,unit,better:direction,...(direction!==better?{configuredBetter:better}:{}),rowCount:batch.rows.length,
   dataSha256:hashes.get(key),source,comparisons:['baseline','candidate'],
   boundary:'按相同 ID 配对，差量为候选减基线。'+(direction==='higher'?'越高越好。':'越低越好。')+'结果描述本批观测；因果、显著性及总体推广需要额外研究设计。'};
 }
 async function inspect(frozen){
  const expected=await protocol(frozen.batch,Object.hasOwn(frozen,'configuredBetter')?{better:frozen.better}:undefined);
  if(frozen.configuredBetter!==expected.configuredBetter)throw Error('配置方向与冻结协议不符');
  for(const k of Object.keys(expected)){
   if(JSON.stringify(expected[k])!==JSON.stringify(frozen[k]))throw Error('数据或比较条件与冻结协议不符：'+k);
  }
  return {ready:true,batch:frozen.batchId,objectCount:frozen.rowCount,metric,unit,better:frozen.better,dataSha256:frozen.dataSha256};
 }
 function run(frozen){
  const batch=batches[frozen.batch-1];
  const rows=batch.rows.map(({id,baseline,candidate})=>{
   const delta=finite(candidate-baseline,'配对差量');
   const outcome=delta===0?'unchanged':((frozen.better==='higher')===(delta>0)?'improved':'worsened');
   return {id,baseline,candidate,delta,outcome};
  });
  const n=rows.length;
  const means={baselineMean:mean(rows,'baseline'),candidateMean:mean(rows,'candidate'),meanDelta:mean(rows,'delta')};
  const counts={improved:0,unchanged:0,worsened:0};
  for(const row of rows)counts[row.outcome]++;
  return {type:config.type,batch:batch.id,source,metrics:{n,metric,unit,better:frozen.better,...means,...counts},rows};
 }
 function measure({question},observation,resource){
  const root=resource+'/observation',m=observation.metrics;
  const value=x=>String(x)+(unit?' '+unit:'');
  switch(question){
   case schema[0].question:return {status:'measured',finding:m.n+' 对，基线均值 '+value(m.baselineMean)+'，候选均值 '+value(m.candidateMean)+'，平均差量 '+value(m.meanDelta)+'。',
    evidenceRefs:['n','baselineMean','candidateMean','meanDelta'].map(k=>root+'/metrics/'+k)};
   case schema[1].question:return {status:'measured',finding:(m.better==='higher'?'越高越好':'越低越好')+'，改善 '+m.improved+' 对，持平 '+m.unchanged+' 对，退步 '+m.worsened+' 对。',
    evidenceRefs:['better','improved','unchanged','worsened'].map(k=>root+'/metrics/'+k)};
   case schema[2].question:return {status:'measured',finding:'逐项原表保留 '+m.n+' 对基线、候选、差量和变化方向。差量采用候选减基线。',evidenceRefs:[root+'/rows']};
  }
  const named={'样本数':'n','基线均值':'baselineMean','候选均值':'candidateMean','平均差量':'meanDelta',
   '改善数':'improved','持平数':'unchanged','退步数':'worsened'};
  const term=question.match(/^(?:请)?(?:报告|回报|给出|核对|列出)?(样本数|基线均值|候选均值|平均差量|改善数|持平数|退步数)(?:是多少)?[？?。]?$/u)?.[1];
  if(term){
   const key=named[term];
   return {status:'measured',finding:term+'为 '+(['baselineMean','candidateMean','meanDelta'].includes(key)?value(m[key]):m[key])+'。',
    evidenceRefs:[root+'/metrics/'+key]};
  }
  const requested=question.match(/^(?:请)?核对配对“(.+)”[。]?$/u)?.[1];
  const row=requested && observation.rows.find(r=>r.id===requested);
  if(row)return {status:'measured',finding:row.id+' 的基线 '+value(row.baseline)+'，候选 '+value(row.candidate)+'，差量 '+value(row.delta)+'。',
   evidenceRefs:[root+'/rows/'+row.id]};
  return {status:'unmeasured',finding:'当前执行器尚未核验此项。原表仅含配对数值及其描述性比较，需补对应数据或计算方法。',evidenceRefs:[root+'/rows']};
 }
 // The worker selects a calculation from typed fields; the question's wording is never parsed here.
 function measureReturn(spec,observation,resource){
  const numbers=['baseline','candidate','delta'];
  const outcomes=['improved','unchanged','worsened'];
  const keysAre=(object,keys)=>object && typeof object==='object' && Object.keys(object).every(key=>keys.includes(key));
  if(!['rows','mean'].includes(spec?.op) || !keysAre(spec,spec.op==='rows'?['op','outcome']:['op','outcome','field','excludeOne']))return;
  if(spec.outcome!==undefined && !outcomes.includes(spec.outcome))return;
  const root=resource+'/observation', all=observation.rows;
  let rows=spec.outcome===undefined?all:all.filter(row=>row.outcome===spec.outcome);
  if(spec.op==='rows'){
   const shown=rows.slice(0,12),tail=rows.length>shown.length?'。此处列前十二行，完整结果可按同一条件查原表':'';
   const values=shown.map(row=>row.id+' '+row.delta+(unit?' '+unit:'')).join('、');
   return {status:'measured',finding:'符合条件 '+rows.length+' 对'+(values?'，候选减基线：'+values:'')+tail+'。',
    evidenceRefs:rows.length&&rows.length<=shown.length?shown.map(row=>root+'/rows/'+row.id):[root+'/rows']};
  }
  if(!numbers.includes(spec.field))return;
  let excluded, ties=0;
  if(spec.excludeOne!==undefined){
   const e=spec.excludeOne;
   if(!keysAre(e,['field','extreme','outcome'])||!numbers.includes(e.field)||!['min','max','maxAbs'].includes(e.extreme)||
     (e.outcome!==undefined&&!outcomes.includes(e.outcome)))return;
   const eligible=e.outcome===undefined?rows:rows.filter(row=>row.outcome===e.outcome);
   if(!eligible.length)return;
   const rank=row=>e.extreme==='maxAbs'?Math.abs(row[e.field]):e.extreme==='min'?-row[e.field]:row[e.field];
   excluded=eligible.reduce((best,row)=>rank(row)>rank(best)?row:best);
   ties=eligible.filter(row=>rank(row)===rank(excluded)).length;
   rows=rows.filter(row=>row!==excluded);
  }
  if(!rows.length)return;
  const label={delta:'平均差量',baseline:'基线均值',candidate:'候选均值'}[spec.field];
  const choice=excluded?'剔除 '+excluded.id+(ties>1?'（同值 '+ties+' 项，按冻结原表取首项）':'')+' 后，':'';
  return {status:'measured',finding:choice+'分母 '+rows.length+'，'+label+' '+mean(rows,spec.field)+(unit?' '+unit:'')+'。',
   evidenceRefs:[root+'/rows',...(excluded?[root+'/rows/'+excluded.id]:[])]};
 }
 return {config,source,goal:'比较'+metric+'在基线与候选条件下的配对差异',requirements:schema,batchCount:batches.length,
  appendBatch,protocol,inspect,run,measure,measureReturn,fields:'baseline、candidate 是同一对象的原始观测，delta 为候选减基线，outcome 使用冻结的指标改善方向。',rowFields:['id','baseline','candidate','delta','outcome']};
}

// The downloadable replay uses the same adapter and verifies the original input hash.
export function pairedReplayScript(protocol){
 return `// 在研序源码根目录运行 node 此脚本.mjs 从完整备份解压的/project.json
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {pairedValues}=await import(pathToFileURL(resolve('app/workflow/adapters/paired-values.mjs')));
if(!process.argv[2])throw Error('请提供完整备份中的 project.json 路径');
const {cp}=JSON.parse(await readFile(process.argv[2],'utf8'));
const adapter=pairedValues(cp.experiment);
const frozen=${JSON.stringify(protocol)};
await adapter.inspect(frozen);
console.log(JSON.stringify(adapter.run(frozen),null,2));
`;
}
