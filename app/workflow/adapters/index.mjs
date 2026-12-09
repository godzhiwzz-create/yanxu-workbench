import {requirements} from '../roles.mjs';
import {pairedValues} from './paired-values.mjs';
import {reportRequirement} from '../measurements.mjs';

const demo={
 batchCount:2,goal:'检验雾中小目标的定位与排序解释',requirements,source:'合成输入的本机配对实验',
 fields:'bBox/eBox 为原框/替换框与标注的 IoU，bScore/eScore 为替换前后分数，base/box/both 记录该对象是否进入各臂报告。',
 rowFields:['id','fog','bBox','eBox','bScore','eScore','base','box','both'],
 protocol(batch){return {executor:'local-paired-v1',batch,source:'合成候选框与分数，六个对象和两个背景候选',
  comparisons:['基线','只换框','再换分数'],iouMin:0.5,falsePositiveBudget:1,boundary:'只做本机配对评测，固定样本、检测器与截止规则；原始数据与判据不可变更，不使用GPU。'};},
 async inspect(p){
  const {inspectBatch}=await import('../experiment.mjs'), v=inspectBatch(p.batch);
  if(p.executor!=='local-paired-v1'||!v.ready||v.objectCount!==6||v.iouMin!==p.iouMin||v.falsePositiveBudget!==p.falsePositiveBudget)throw Error('本地样本或比较条件与冻结方案不符');
  return v;
 },
 async run(p){const {runExperiment}=await import('../experiment.mjs');return runExperiment(p.batch);},
 measure(req,obs,id){const {status,finding,evidenceRefs}=reportRequirement({id:req.key,text:req.question},obs,id);return {status,finding,evidenceRefs};}
};
const missing={
 config:null,batchCount:0,source:'未提供项目观测',goal:'根据项目读本形成待验证的研究问题',
 requirements:[
  {key:'comparison',question:'要收集哪一比较的配对观测，基线和候选应保持哪些条件一致？'},
  {key:'prediction',question:'何种指标变化会支持或削弱当前判断，在哪些结果下仍无法区分解释？'}
 ],
 protocol:()=>({executor:'unconfigured',source:'当前仅有研究读本',boundary:'只形成事前研究设计。执行前需要实际观测数据、指标和改善方向，由科研负责人核对本版执行口径。'})
};
// Extensions are host-provided JavaScript factories. Project data selects only a registered type.
export function experimentAdapter(config,extensions={}){
 if(config===undefined)return demo;
 if(config===null || config.type==='unconfigured')return missing;
 if(config.type==='paired-values')return pairedValues(config);
 if(!Object.hasOwn(extensions,config.type)||typeof extensions[config.type]!=='function')throw Error('未注册的实验适配器 '+config.type);
 const adapter=extensions[config.type](structuredClone(config));
 if(adapter?.config?.type!==config.type || !Number.isSafeInteger(adapter.batchCount) || adapter.batchCount<1 ||
  !['goal','source','fields'].every(k=>typeof adapter[k]==='string' && adapter[k].trim()) ||
  !adapter.requirements?.length || !Array.isArray(adapter.rowFields) || !adapter.rowFields.includes('id') ||
  !['protocol','inspect','run','measure'].every(k=>typeof adapter[k]==='function'))throw Error('实验适配器合同不完整');
 return adapter;
}
