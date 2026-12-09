// A request is marked measured only when this executor can answer its complete specification.
import {requirements as scientificQuestions} from './roles.mjs';
import {executionArtifacts,artifactRequest,matchesArtifactRequest} from './return-artifacts.mjs';

const exactMeasures = new Map([
  [scientificQuestions[0].question, 'localization'],
  [scientificQuestions[1].question, 'ranking'],
  [scientificQuestions[2].question, 'scope'],
  ['按轻雾和浓雾分别报告检出数', 'fog'],
  ['分别报告轻雾和浓雾的检出数', 'fog'],
  ['列出换分后掉出的对象和分数', 'lostScores']
]);

// These readings cover only the fields and operations implemented below. Leave other words visible
// after matching so an extra request for occlusion, training or a new threshold stays unmeasured.
const objectVocabulary = [
  /[AB]\d+|IoU|交并比|得分|分数|原分|新分|阈值|误报|预算|三种条件|三个比较臂|三组|三臂/giu,
  /背景候选|背景|基线|截止|截断|排序|排名|名次|先后|触发|原表|原框|新框|换框|换分|框|位置/gu,
  /已达标|达标|间接|进入|退出|进出|掉出|挤出|入选|检出|漏检|变化|名单|状态|情况|是否|怎样|为什么|为何|何时|哪里|哪个|哪一步/gu,
  /优先|分别|单独|核查|复核|核对|回查|检查|追查|对照|对比|统计|说明|分析|列出|给出|回报|汇报|报告|确认|查一下|查询|补充|请/gu,
  /各自|两者|个体|目标|对象|以及|已经|指出|分步|标出|当时|能否|在哪|里的|条件|对|只|再|就|和|与|及|在|的|时|后|下|前|已|甲|乙|新|原|[\s，。、；：,;:/()?（）？]/gu
];
function fullyCovered(text, vocabulary) {
  for (const terms of vocabulary) text = text.replace(terms, '');
  return text === '';
}

function measureFor(text) {
  const clean = text.trim().replace(/[。？！!?]+$/u, '');
  for (const [wording, measure] of exactMeasures) {
    if (wording.replace(/[。？！!?]+$/u, '') === clean) return measure;
  }
  const fogTerms = /轻雾|浓雾|雾况|雾浓度|检出数量|检出数|漏检数量|漏检数|三种条件|各条件|三个比较臂|比较臂|三组|三臂|各组|逐组|分层|分组|分别|单独|对比|每种|单列|汇报|列出|报告|统计|回报|优先|给出|需要|只看|请|按|与|和|及|组|下|的|[、，,\s]/gu;
  if (/轻雾|浓雾|雾况|雾浓度/u.test(clean) && /检出数|漏检数/u.test(clean) && !clean.replace(fogTerms,'')) return 'fog';
  // Require coverage of the entire text. A compound request can introduce a metric absent from the table.
  if (/[AB]\d+/iu.test(clean) && /框|分数|换分|得分|入选|检出|排序|截止|截断|IoU|掉出|进入/iu.test(clean) &&
      fullyCovered(clean,objectVocabulary)) return 'objects';
  return null;
}

function list(ids) {
  return ids.length ? ids.join('、') : '无';
}

export function summarizeObservation(observation) {
  const {counts, boxChange, scoreChange} = observation.metrics;
  return '原框原分、换框保留原分、再换分三组分别检出 ' + counts.base + '、' + counts.box + '、' + counts.both +
    ' 个对象。换框后进入 ' + list(boxChange.gained) + '，退出 ' + list(boxChange.lost) +
    '；固定新框换分后进入 ' + list(scoreChange.gained) + '，退出 ' + list(scoreChange.lost) + '。';
}

const armFields = [['原框原分','base','bBox','bScore'],['新框原分','box','eBox','bScore'],['新框新分','both','eBox','eScore']];
export function replayCutoffs(observation) {
  const {rows,metrics,arms}=observation;
  return armFields.map(([name,arm,box,score])=>{
    const ordered = rows.map(row=>({id:row.id,score:row[score],correct:row[box]>=metrics.iouMin}))
      .concat(metrics.backgroundCandidates.map(row=>({...row,correct:false})))
      .sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id));
    let index=0;
    const errors=[];
    const hits=[];
    for (;index<ordered.length;index++) {
      if (ordered[index].correct) hits.push(ordered[index].id);
      else {
        errors.push({id:ordered[index].id,score:ordered[index].score,rank:index+1});
        if (errors.length>metrics.falsePositiveBudget) break;
      }
    }
    if (JSON.stringify(hits)!==JSON.stringify(arms[arm])) throw Error('重建排序与封存名单不符，无法交付对象归因。');
    return {arm,label:name,errors,cutoff:index<ordered.length?errors.at(-1):null};
  });
}

function objectFinding(ids, observation) {
  const {rows, metrics} = observation;
  const rowsById = new Map(rows.map(row=>[row.id,row]));
  const overview = ids.map(id=>{
    const row=rowsById.get(id);
    const facts=id+' 的 IoU 为 '+row.bBox+' → '+row.eBox+'，分数为 '+row.bScore+' → '+row.eScore+
      '，三组依次为 '+armFields.map(([,arm])=>row[arm]?'检出':'漏检').join('、')+'。';
    if (!row.base && row.box && row.bBox>=metrics.iouMin) return facts+'原框已经达到定位门槛。保留原分时，该对象因截止位置后移而进入。';
    if (!row.base && row.box && row.bBox<metrics.iouMin && row.eBox>=metrics.iouMin) return facts+'换框后跨过定位门槛，并进入该组的报告。';
    return facts;
  });
  const cutoff=replayCutoffs(observation).map(({label,cutoff})=>label+'：'+(cutoff?
    '第 '+cutoff.rank+' 位的 '+cutoff.id+'（'+cutoff.score+'）触发截止':'全部候选走完仍未超过误报预算'));
  return overview.join(' ')+' 按资源单原表、IoU 阈值和误报预算重建排序。'+cutoff.join('；')+'。';
}

export function reportRequirement(requirement, observation, resourceId) {
  const {metrics, rows} = observation;
  const root = resourceId + '/observation';
  const measure = measureFor(requirement.text);
  const item = (finding, evidenceRefs, status='measured') => ({id:requirement.id, text:requirement.text, status, finding, evidenceRefs});
  switch (measure) {
    case 'localization':
      return item('保持原分数，只换框后检出数从 ' + metrics.counts.base + ' 变为 ' + metrics.counts.box +
        '。新增 ' + list(metrics.boxChange.gained) + '，掉出 ' + list(metrics.boxChange.lost) +
        '。名单变化含截止位置移动的间接影响，个体定位归因仍需回查该对象原框。',
        [root + '/arms/base', root + '/arms/box', root + '/metrics/boxChange']);
    case 'ranking':
      return item('固定新框，再换分数使检出数从 ' + metrics.counts.box + ' 变为 ' + metrics.counts.both +
        '。新增 ' + list(metrics.scoreChange.gained) + '，掉出 ' + list(metrics.scoreChange.lost) + '。',
        [root + '/arms/box', root + '/arms/both', root + '/metrics/scoreChange']);
    case 'scope':
      return item('该批仅含 ' + rows.length + ' 个合成标注对象、' + metrics.backgroundCandidates.length +
        ' 个背景候选。三步比较只能定位这批对象在固定顺序和误报预算下的进出；真实雾天性能仍需独立场景验证。',
        [root + '/rows', root + '/metrics/backgroundCandidates']);
    case 'fog': {
      const named = ['轻雾','浓雾'].filter(name=>requirement.text.includes(name));
      const groups = (named.length ? named : [...new Set(rows.map(row=>row.fog))]).map(fog=>{
        const group = rows.filter(row=>row.fog===fog);
        const counts = ['base','box','both'].map(arm=>group.filter(row=>row[arm]).length);
        const missed = counts.map(n=>group.length-n);
        return fog + '共 ' + group.length + ' 个对象，依次检出 ' + counts.join(' → ') + '，漏检 ' + missed.join(' → ');
      });
      return item('按原框原分、只换框、再换分排列。' + groups.join('；') + '。', [root + '/rows']);
    }
    case 'lostScores': {
      const lost = rows.filter(row=>row.box && !row.both);
      const values = lost.map(row=>row.id + '（' + row.bScore + ' → ' + row.eScore + '）');
      return item('固定新框后换分，掉出对象及各自原分、新分为 ' + list(values) + '。', [root + '/rows', root + '/metrics/scoreChange']);
    }
    case 'objects': {
      const ids=[...new Set(requirement.text.toUpperCase().match(/[AB]\d+/gu))];
      const missing=ids.filter(id=>!rows.some(row=>row.id===id));
      if (missing.length) return item('本批原表未收录 '+list(missing)+'，需要这些对象的配对记录。',[root+'/rows'],'unmeasured');
      return item(objectFinding(ids,observation),[root+'/rows',root+'/arms',root+'/metrics/backgroundCandidates']);
    }
    default: {
      const gap = /遮挡/u.test(requirement.text) ? '原表没有遮挡标签，无法按遮挡程度分组。'
        : '本机执行器只交付雾况、对象 IoU 与分数、三臂检出记录；尚无与整条要求对应的已核验计算。';
      return item(gap + '保留原要求，待补充对应标注或核验方法。', [root + '/rows'], 'unmeasured');
    }
  }
}

// Resource receipts answer each return requirement with the shipped measurement or artifact.
export function measuredRequirement(requirement,observation,adapter,resourceId){
 const item=adapter.measure(requirement,observation,resourceId);
 const valid=typeof item?.finding==='string'&&item.finding.trim()&&Array.isArray(item.evidenceRefs)&&item.evidenceRefs.length&&
  item.evidenceRefs.every(ref=>typeof ref==='string'&&(ref===resourceId+'/observation'||ref.startsWith(resourceId+'/observation/')));
 if(valid&&['measured','unmeasured'].includes(item.status))return {status:item.status,finding:item.finding,evidenceRefs:item.evidenceRefs};
 return {status:'unmeasured',finding:'执行器没有返回这项要求的有效核验结果及原件引用。',evidenceRefs:[resourceId+'/observation/rows']};
}
// Freeze a second role's reading of each requested quantity before execution. That role
// sees the question, instrument and available evidence types, never the proposed operation.
export function returnQuestions(order){
 return (order.requirements||[]).map((question,index)=>({key:order.id+'-D'+(index+1),question}));
}

export function freezeReturnCriteria(order,criteria){
 const selections=Array.isArray(criteria)?criteria:[];
 return returnQuestions(order).map(({key,question})=>{
  const matches=selections.filter(entry=>entry?.key===key);
  return {key,question,expected:matches.length===1?matches[0].expected??null:null};
 });
}

function sameMeasure(expected,proposed){
 if(!expected||!proposed||typeof expected!=='object'||typeof proposed!=='object')return false;
 // Ignore object insertion order. Only artifact path lists are sets.
 function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,
   key==='paths'&&Array.isArray(value[key])?[...new Set(value[key])].sort():canonical(value[key])]));
 }
 return JSON.stringify(canonical(expected))===JSON.stringify(canonical(proposed));
}

export function resourceReturns(order,observation,adapter,receipt=order.report||{}){
 const criteria=receipt.returnCriteria||[];
 const manifest=executionArtifacts(order,observation,receipt.executionReceipt);
 return returnQuestions(order).map(({key,question},index)=>{
  const measure=order.returnMeasures?.[index];
  const expected=criteria.find(item=>item?.key===key&&item.question===question)?.expected??null;
  const gap={key,question,status:'unmeasured',finding:'本单没有可据原件核验该要求的运算或产物。',evidenceRefs:[]};
  const identity=artifactRequest(question);
  const requiresArtifact=measure?.op==='artifacts'||identity.complete||identity.requestedKind||identity.names?.some(name=>name.includes('.'));
  if(requiresArtifact)gap.artifactRequest=identity;
  if(!measure)return gap;
  let computed;
  if(measure.op==='artifacts'){
   if(Object.keys(measure).every(name=>['op','paths'].includes(name))&&Array.isArray(measure.paths)&&measure.paths.length){
    const paths=[...new Set(measure.paths)];
    const artifacts=manifest.filter(entry=>paths.includes(entry.path));
    if(artifacts.length===paths.length)computed={finding:'本次执行交回'+artifacts.map(a=>a.label).join('、')+'。',
     evidenceRefs:artifacts.map(a=>a.ref),artifacts};
   }
  }else{
   const item=adapter.measureReturn?.(measure,observation,order.id);
   if(item?.status==='measured'&&typeof item.finding==='string'&&item.finding.trim()&&
    Array.isArray(item.evidenceRefs)&&item.evidenceRefs.length&&item.evidenceRefs.every(ref=>typeof ref==='string'&&ref.startsWith(order.id+'/observation/')))computed=item;
  }
  if(!computed)return gap;
  const identityMismatch=requiresArtifact&&(!computed.artifacts||!matchesArtifactRequest(identity,computed.artifacts.map(a=>a.path)));
  if(identityMismatch||!sameMeasure(expected,measure))return {...gap,expected,
   finding:identityMismatch?'执行回执中没有与冻结要求的完整身份相符的原件。':expected?'实算或取回的内容与该项事先核定的交付对象不符。':'资源岗尚未从该项要求确认可核验的量或具名原件。',
   attempted:{measure,...computed}};
  return {key,question,measure,status:'measured',finding:computed.finding,evidenceRefs:computed.evidenceRefs,
   ...(computed.artifacts?{artifactRequest:identity,artifacts:computed.artifacts}:{})};
 });
}

export function measuredSummary(observation){
 const m=observation.metrics;
 if(observation.type==='paired-values')return m.metric+'，'+m.n+' 对。基线均值 '+m.baselineMean+'，候选均值 '+m.candidateMean+'，平均差量 '+m.meanDelta+(m.unit?' '+m.unit:'')+'。按'+(m.better==='higher'?'越高越好':'越低越好')+'，改善 '+m.improved+' 对，持平 '+m.unchanged+' 对，退步 '+m.worsened+' 对。';
 if(m.counts&&m.boxChange&&m.scoreChange)return summarizeObservation(observation);
 return '本批 '+observation.batch+' 的执行回执保留 '+observation.rows.length+' 行观测。';
}

export function measuredBoundary(protocol,observation,requirements=[]){
 const gaps=requirements.filter(item=>item.status==='unmeasured').map(item=>'未测 '+item.key+'：'+item.question);
 const boundary=protocol?.boundary || '结论限于本次执行器返回的观测。';
 return ['仅覆盖批次 '+observation.batch+' 的 '+observation.rows.length+' 行。',boundary,...gaps].join(' ');
}

// Check explicit paired-count assertions. General scientific interpretations remain attributed.
export function pairedCountConflict(text,observation){
 if(observation?.type!=='paired-values'||typeof text!=='string')return false;
 const {n,improved,unchanged,worsened}=observation.metrics;
 const counts={'(?:改善|变好)':improved,'(?:退步|变差)':worsened,'(?:持平|不变)':unchanged};
 for(const sentence of text.split(/[。！？；;\n]/u)){
  const claim=sentence.trim();
  if(!claim||/如果|若|假设|需要|待验|下(?:一)?批|并非|并不|未必|无法|不能|不足以|不支持/u.test(claim))continue;
  // Compare only an explicit whole-cohort statement or a bare count with the full cohort.
  // A phrase with its own object or group subject remains that role's interpretation.
  let subject=claim.replace(/^(?:本批(?:次)?(?:共(?:有)?|有)?|总计|共计)\s*/u,'');
  const total=/^(\d+)\s*对(?=[，,、\s]|$|全部|全都)/u.exec(subject);
  if(total){
   if(Number(total[1])>n)return true;
   if(Number(total[1])!==n)continue;
   subject=subject.slice(total[0].length).replace(/^[，,、\s]+/u,'');
  }
  const numeral=['','一','两','三','四','五','六','七','八','九','十'][n];
  const fullCount=new RegExp('^本批(?:'+n+(numeral?'|'+numeral:'')+')\\s*(?:件|对|个样本)(?:用时|耗时)');
  const parts=fullCount.test(claim)?subject.split(/[，,]/u).map(part=>part.trim()):[subject];
  for(const part of parts)for(const [name,count] of Object.entries(counts)){
   const explicit=new RegExp('^'+name+'\\s*(?:为|有|共)?\\s*(\\d+)\\s*对(?:$|[，,])','u').exec(part);
   if(explicit&&Number(explicit[1])!==count)return true;
   if(new RegExp('^(?:全部|全都|全数|所有配对均|配对均|对象均|样本均)'+name+'(?:$|[，,])','u').test(part)&&count!==n)return true;
  }
 }
 return false;
}
