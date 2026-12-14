// Public labels are derived from codes, never from request values, provider errors or documents.
const definitions = {
 invalid_arguments:['参数校验 · 尚未执行','参数与工具声明不一致','按字段名、类型或允许范围修正后再调用。'],
 unavailable_tool:['工具发现 · 尚未执行','该岗位没有这个工具','重新查看本岗的可用工具，选择已登记的名称。'],
 request_withdrawn:['排队 · 尚未执行','等待执行期间调用方已断开','若仍需这项工作，可以重新提交。'],
 read_receipt_session:['阅读已完成 · 岗位会话暂存','断线后阅读已完成，可在本次后台岗位会话找回范围','在原岗位会话用原 key 和 view=receipt 核对阅读范围；岗位交回后以实际提交的证据为准。'],
 read_receipt_saved:['阅读已完成 · 原回执未送达','阅读结束后已保存可回查的范围','科研负责人可用原 key 和 view=receipt 查看断线阅读记录，按所列引用回读。'],
 read_receipt_not_indexed:['阅读已完成 · 恢复目录未写入','断线后未能保存本次阅读的恢复目录','用 list_saved_evidence 查已有原段，按原 key 和 view=receipt 查看原件和精读草稿。'],
 read_incomplete:['阅读未完成 · 原回执未送达','调用方断开后阅读也未完成','用原 key 和 view=receipt 核对已保存的原件和草稿，按缺口接续。'],
 paper_version_required:['题录定位','存在多个版本或已有指定版本的材料','核对来源，用完整论文编号或共享库固定版号重新读取。'],
 paper_key_not_found:['题录定位','未找到与该编号匹配的论文记录','用 search_papers 重新检索并保留完整版本号，或用 lookup 查共享库固定版号。'],
 receipt_disconnected:['执行中 · 送达未确认','调用方在工具开始后断开','先查本项目的工单、作业或阅读记录，再决定是否接续。'],
 transport_timeout:['上游通信 · 回执未确认','等待上游返回时超时','核对已保存的进度，从缺口接续。'],
 transport_disconnected:['上游通信 · 回执未确认','上游连接在返回结果前断开','先查工单或已保存的证据，复用已有回执。'],
 domain_error:['工具执行','处理器未返回成功回执，未记录更细的错误分类','核对当前对象、前置条件以及已保存的进度。'],
 review_target_missing:['方向复核','指定的方向版本或验收项不存在','读取方向版本和验收项目录，按实际编号继续。'],
 review_status_invalid:['方向复核','判断状态与已填依据或缺口不一致','根据已掌握的证据修正状态或缺口。'],
 review_evidence_unread:['方向复核','负责人尚未回读这项判断所引用的证据','先读取相应的证据引用，再复核。'],
 review_evidence_invalid:['方向复核','引用的来源、归属或内容与验收项不匹配','核对条目类型和原始记录，再选择对应的证据。'],
 review_evidence_insufficient:['方向复核','已核查的证据还未覆盖此项要求','可以先汇报已有结果，登记实际覆盖与缺口。'],
 review_turn_conflict:['方向复核','当前发言与已保存的复核记录冲突','回读该项已保存的判断，按当前研究进展接续。'],
 not_found:['工具执行','未找到指定记录','重新查询当前项目中可用的编号。'],
 invalid_request:['工具执行','请求未通过业务规则校验','核对工具声明和对象当前的状态或版次。'],
 stale_project:['工具执行','项目状态已有变化','重新读取项目状态，再接续原任务。'],
 forbidden:['工具执行','当前执行身份无此权限','核对岗位能力和任务范围，再选择可用路径。'],
 storage_error:['持久化','宿主未能完成数据读写','检查本机存储状态，并核对上次写入的记录。'],
 citation_review_failed:['答复核验','引用未通过原文回读核验','重新读取所引证据，修正相应论述。'],
 unread_reference:['答复核验','回答使用了本轮尚未核对的引用','回读对应证据并核对引用。'],
 missing_reference:['答复核验','已读取证据，答复缺少相应引用','将依据与已读的具体引用对应起来。'],
 claim_unverified:['答复核验','论述与可核对的证据未能对应','回查原始记录，调整论述或补齐依据。']
};
const roles={director:'科研负责人',experiment:'实验主管',resources:'资源主管',knowledge:'知识主管',maintenance:'项目维护主管'};
const validation={invalid_type:'类型不符或缺字段',unrecognized_keys:'含有未声明的字段',invalid_value:'取值不在允许范围',too_small:'低于最小值或长度',too_big:'超过最大值或长度',invalid_format:'格式不符'};
const types={string:'文本',number:'数字',integer:'整数',object:'对象',array:'列表',boolean:'布尔值',null:'空值',missing:'缺少字段'};
const legacyStages=new Set(['tool_invalid_arguments','tool_failed','tool_call_withdrawn','tool_receipt_disconnected','tool_receipt_unconfirmed','citation_review_failed']);
const validTool=name=>typeof name==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(name);
const validField=path=>typeof path==='string'&&path.length<=120&&/^(?:\$|[A-Za-z][A-Za-z0-9_]*(?:\.(?:[A-Za-z][A-Za-z0-9_]*|\d+|\*))*)$/.test(path);

export const isReviewDiagnostic=code=>typeof code==='string'&&code.startsWith('review_')&&Object.hasOwn(definitions,code);
export const isPaperDiagnostic=code=>typeof code==='string'&&code.startsWith('paper_')&&Object.hasOwn(definitions,code);
const count=n=>Number.isSafeInteger(n)&&n>=0;
// Only contract limits and collection lengths may enter the public diagnostic record.
function fieldSize(item){
 if(!count(item.actualLength))return;
 const bound=item.code==='too_big'?'max':item.code==='too_small'?'min':null;
 if(!bound)return;
 const unit={array:'Items',string:'Length'}[item.expected?.type];
 if(!unit)return;
 const limit=item.expected[bound+unit];
 if(count(limit))return {bound,unit,limit,actual:item.actualLength};
}

const validReceipt = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

export function hasToolDiagnostic(event){return !!event?.diagnostic || legacyStages.has(event?.stage);}

export function toolDiagnostic(stage,info){
 if(!legacyStages.has(stage))return;
 const citation=stage==='citation_review_failed';
 const tool=citation?'verify_citations':info.tool;
 if(!validTool(tool))return;
 const code=citation?(['unread_reference','missing_reference','claim_unverified'].includes(info.reason)?info.reason:stage):info.code;
 if(!Object.hasOwn(definitions,code))return;
 const issues=[];
 for(const item of (Array.isArray(info.issues)?info.issues:[]).slice(0,5)){
  if(!validField(item.path))continue;
  const issue={path:item.path,kind:Object.hasOwn(validation,item.code)?item.code:'invalid'};
  if(item.code==='invalid_type'){
   if(Object.hasOwn(types,item.received))issue.received=item.received;
   if(Object.hasOwn(types,item.expected?.type))issue.expected=item.expected.type;
  }
  const size=fieldSize(item);
  if(size)issue.size=size;
  issues.push(issue);
 }
 const reading = tool === 'read_paper' && stage === 'tool_receipt_disconnected' && validReceipt(info.receiptId)
  ? {receiptId:info.receiptId,...(info.readingStorage==='session'?{storage:'session'}:{})} : {};
 return {role:Object.hasOwn(roles,info.role)?info.role:'director',tool,code,...reading,...(issues.length?{issues}:{})};
}

export function describeDiagnostic(event){
 const d=event?.diagnostic;
 if(!d||!validTool(d.tool)||!Object.hasOwn(definitions,d.code)||!Object.hasOwn(roles,d.role))return;
 const [phase,reason,next]=definitions[d.code];
 const fields=(Array.isArray(d.issues)?d.issues:[]).filter(i=>validField(i?.path)).slice(0,5).map(i=>{
  const message=i.kind==='invalid_type' && Object.hasOwn(types,i.received) && Object.hasOwn(types,i.expected)
   ? types[i.received]+'，需要'+types[i.expected]
   : Object.hasOwn(validation,i.kind)?validation[i.kind]:'约束未满足';
  const size=i.size;
  if(size&&count(size.actual)&&count(size.limit)&&['Items','Length'].includes(size.unit)&&['max','min'].includes(size.bound)){
   const unit=size.unit==='Items'?' 项':' 字符';
   return i.path+'（提交 '+size.actual+unit+'，'+(size.bound==='max'?'最多':'至少')+' '+size.limit+unit+'）';
  }
  return i.path+'（'+message+'）';
 });
 const resume = d.tool === 'read_paper' && d.code === 'receipt_disconnected'
  ? '用原 key 和 view=receipt 核对本地阅读进度，已保存的原段可按引用回读。' : next;
 const locator = d.tool === 'read_paper' && validReceipt(d.receiptId)
  ? (d.storage==='session'?' 本次岗位会话':' 本次')+' receiptId '+ d.receiptId : '';
 return {role:roles[d.role],tool:d.tool,code:d.code,phase,reason,next:resume+locator,fields};
}
