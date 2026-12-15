import {digest,requireThat,read} from './project.mjs';
import {localFile,witness} from './papers.mjs';

export const reviewFields={
  key:{type:'string',description:'收到回报的单号与版本，例如 O1@v1'},
  decision:{type:'string',enum:['accept','revise','blocked']},
  reason:{type:'string',description:'实际核对了什么、结论和剩余缺口。退回时指出待核问题。',maxLength:550},
  artifacts:{type:'array',items:{type:'string'},maxItems:16,description:'验收时列出已查过的实际成果相对路径，不能只有回执'},
  checks:{type:'array',maxItems:12,description:'核实数字时逐原页列出关键原值，不跨页拼接。无数字填空数组。',items:{
    type:'object',properties:{file:{type:'string'},page:{type:'integer',minimum:1},
      values:{type:'array',description:'每项只填一个原始数值字符串，保留小数位，可带 %。单位、范围、模型名写入 reason。',items:{type:'string',maxLength:32},minItems:1,maxItems:12}},required:['file','page','values'],additionalProperties:false}}
};
function eligible(root,o,decision){
  requireThat(o?.reported,'尚未通知负责人，请等原回报');
  requireThat(read(root,o.path) && digest(read(root,o.path))===o.hash,'原单内容已变化');
  if(decision==='accept')for(const job of Object.values(o.jobs)){
    requireThat(job.state==='replied' && job.reference,'仍有未正常回报的岗位');
    const receipt=read(root,job.reference);
    requireThat(receipt && (!job.receiptHash || digest(receipt)===job.receiptHash),'回报已变更或不可读');
  }
}

export async function review(team,agent,input,reader,signal){
  const binding=team.requireOwner(agent);
  team.host.writable(agent);
  const {workspace,root}=binding;
  const {key,decision,reason,artifacts,checks}=input;
  requireThat(typeof key==='string' && ['accept','revise','blocked'].includes(decision) &&
    typeof reason==='string' && reason.trim() && reason.length<=550 &&
    Array.isArray(artifacts) && artifacts.length<=16 && Array.isArray(checks) && checks.length<=12,'请填写本版、验收决定、依据和原件引用');
  const initial=team.store.order(workspace,key);
  eligible(root,initial,decision);
  const request=digest(JSON.stringify([decision,reason,artifacts,checks]));
  const existing=initial.review;
  if(existing?.request===request)return existing;
  requireThat(!existing || existing.decision==='blocked','本版已有验收记录，勘误请接续新版');
  requireThat(decision!=='accept' || artifacts.some(p=>typeof p==='string'&&!p.startsWith('orders/')),'验收需要实际成果，不能只引用回执');
  if(decision==='accept'){
    const prior=[...(initial.history??[]),existing].filter(Boolean);
    for(const missing of prior.flatMap(r=>r.conflict??[])){
      requireThat(checks.some(c=>c.file===missing.file && c.page===missing.page),'请回到原来有争议的页核查，无法确认时保留受阻或退回修订');
    }
  }
  const evidence=[];
  for(const c of checks){
    const {file,page,values}=c;
    const {sha,pages}=await reader.open(root,file,signal);
    requireThat(Number.isInteger(page)&&pages[page-1],'页码超出原件');
    const missing=witness(pages[page-1],values);
    evidence.push({file,page,sha,values,missing});
  }
  signal.throwIfAborted();
  requireThat(team.requireOwner(agent).project===binding.project,'项目已改变');
  team.host.writable(agent);
  for(const c of evidence)requireThat(digest(localFile(root,c.file,64*1024*1024))===c.sha,'原件已更换，请重查');
  const conflict=evidence.filter(c=>c.missing.length);
  // Persist an unresolved source discrepancy even if the host restarts.
  const rejected=decision==='accept' && conflict.length>0;
  const files=[...new Set(artifacts)].map(path=>({path,sha:digest(localFile(root,path))}));
  return team.store.edit(workspace,key,o=>{
    eligible(root,o,decision);
    if(o.review?.request===request)return o;
    requireThat(o.review?.request===existing?.request && !team.store.orders(workspace).some(r=>r.parent===key),'状态已变更，请核查最新版本');
    const entry={decision,reason,files,evidence,request,at:Date.now()};
    if(rejected)Object.assign(entry,{decision:'blocked',accepted:false,conflict,
      reason:'原页文本层缺少 '+conflict.map(c=>'p'+c.page+' 读数 '+c.missing.join('/')).join('，').slice(0,340),
      attemptedReason:reason,next:'请核查原页坐标、图例和表头，保留未决差异。勿改页码迁就读数。'});
    return {...o,history:o.review?[...(o.history??[]),o.review]:[],review:entry};
  }).review;
}

// The historical decision is immutable. Do not apply it to a later draft
// silently. Hash each deliverable at most once within a single status call.
export function changedDeliverables(root,record,cache){
  if(record?.decision!=='accept')return [];
  const changed=[];
  for(const {path,sha} of record.files){
    if(!cache.has(path)){
      try{cache.set(path,digest(localFile(root,path)));}
      catch{cache.set(path,null);}
    }
    if(cache.get(path)!==sha)changed.push(path);
  }
  return changed;
}
