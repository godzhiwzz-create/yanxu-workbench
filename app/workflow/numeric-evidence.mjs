// Only closed, explicitly labelled value pairs have an automatic calculation.
// Other languages, prose, tables without headers, and incompatible scales stay open for review.
const number = '([+-]?(?:0|[1-9]\\d*)(?:\\.\\d+)?)';
const unit = '(ms|s|seconds?|milliseconds?|毫秒|秒|%|分)';
const value = number + '\\s*' + unit;
const metric = '(latency|score|accuracy|error|延迟|时延|得分|准确率|误差)?';
const assignment = '\\s*(?:was|is|为|是|=|[:：])?\\s*';
const base = '(?:the\\s+)?(?:baseline|基线)\\s*' + metric + assignment + value;
const candidate = '(?:the\\s+)?(?:candidate|候选)\\s*' + metric + assignment + value;
const separator = '(?:\\s*[,，、;；→]\\s*(?:and\\s+)?|\\s+and\\s+)';
const direction = '(?:\\s*[,，、;；]\\s*(?:越[低高小大]越好|(?:lower|higher) is better))?';
const pair = new RegExp('^\\s*' + base + separator + candidate + direction + '\\s*[.。]?\\s*$', 'iu');

const labelledPair = new RegExp('(?:^|[，,；;。])\\s*([\\p{L}][\\p{L}0-9_-]{0,15})越[低高小大]越好\\s*[；;，,]\\s*基线\\s*' +
 number + '\\s*[，,]\\s*候选\\s*' + number + '\\s*(?=[。；;]|$)', 'gu');

export function pairedChange(baseline,candidate){
 if(!Number.isFinite(baseline)||!Number.isFinite(candidate))return null;
 const delta=candidate-baseline;
 if(!Number.isFinite(delta))return null;
 const relative=baseline>0?delta/baseline*100:null;
 return {baseline,candidate,delta,relativeChangePercent:Number.isFinite(relative)?relative:null};
}

export function sourceComparisons(evidence){
 const result=[];
 for(const {key,text} of evidence){
  if(!/^(?:passage_\d+|abstract_paraphrase)$/.test(key)||typeof text!=='string')continue;
  for(const line of text.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+(?=[^\d])/u)){
   if(line.length>400)continue;
   const m=pair.exec(line);
   let rows=[];
   if(m){
    if((m[1]||'').toLowerCase()!==(m[4]||'').toLowerCase()||m[3]!==m[6])continue;
    rows=[{quote:line.trim(),metric:m[1],baseline:m[2],candidate:m[5],unit:m[3]}];
   }else{
    if(/假设|如果|假如|例如|预期|可能|设想|[？?]/u.test(line))continue;
    rows=Array.from(line.matchAll(labelledPair),v=>({quote:v[0].replace(/^[，,；;。]\s*/u,''),metric:v[1],baseline:v[2],candidate:v[3],unit:''}));
   }
   for(const row of rows){
    if([row.baseline,row.candidate].some(v=>v.replace(/^[+-]?0*|\./g,'').length>15))continue;
    const change=pairedChange(Number(row.baseline),Number(row.candidate));
    if(!change)continue;
    result.push({key,quote:row.quote,...change,unit:row.unit,...(row.metric?{metric:row.metric.toLowerCase()}:{})});
    if(result.length===24)return result;
   }
  }
 }
 return result;
}

export function numericReview(comparisons=[],refs){
 return {interpretation:'unverified',comparisons:refs?comparisons.filter(c=>refs.includes(c.key)):comparisons};
}

export function scopedComparisons(scopes){
 return sourceComparisons(Object.entries(scopes||{}).map(([key,scope])=>({key,text:scope?.body})));
}

// Reject a closed assertion about the candidate when its cited row unambiguously
// contradicts it. Free-form prose never receives an arithmetic verification status.
const percentClaim=/(?:^|[。！？.!?;；:\n：])\s*(?:候选(延迟|时延|得分|准确率|误差)?(?:较基线|相比基线)?\s*(下降|降低|减少|上升|增加|提高)(?:了)?|(?:the )?candidate(?: (latency|score|accuracy|error))?\s+(decreased|increased)(?: by)?)\s*(\d+(?:\.\d+)?)\s*[%％](?:\s*\[\[[^\]\n]+\]\])*\s*(?=$|[。！？.!?;；\n])/giu;
const metricKinds={error:'error','误差':'error',latency:'time','延迟':'time','时延':'time',score:'score','得分':'score',accuracy:'accuracy','准确率':'accuracy'};
const unitKinds={ms:'time',s:'time',second:'time',seconds:'time',millisecond:'time',milliseconds:'time','毫秒':'time','秒':'time','分':'score'};
export function checkNumericClaims(fields,comparisons=[]){
 if(!comparisons.length)return false;
 let matched=false;
 const pairs=new Map(comparisons.map(c=>[JSON.stringify([c.baseline,c.candidate,c.unit,c.metric]),c]));
 if(pairs.size!==1)return false;
 const [row]=pairs.values(),relative=row.relativeChangePercent;
 if(relative===null)return false;
 for(const value of fields){
  if(typeof value!=='string')continue;
  for(const match of value.matchAll(percentClaim)){
   const subject=(match[1]||match[3])?.toLowerCase();
   if(subject && metricKinds[subject] !== (metricKinds[row.metric]||unitKinds[row.unit]))continue;
   matched=true;
   const verb=(match[2]||match[4]).toLowerCase();
   const sign=['下降','降低','减少','decreased'].includes(verb)?-1:1;
   const percent=sign*Number(match[5]);
   // Match the precision of the reported percentage and tolerate numeric round-off.
   const decimals=match[5].split('.')[1]?.length||0;
   const tolerance=0.5*10**(-decimals)+Number.EPSILON*Math.max(1,Math.abs(relative))*4;
   if(percent*relative<0 || Math.abs(percent-relative)>tolerance){
    throw Object.assign(Error('数值解读与 '+row.key+' 原段冲突。基线 '+row.baseline+' '+row.unit+'，候选 '+row.candidate+' '+row.unit+
     '，候选减基线为 '+row.delta+'，以基线为分母的变化为 '+Number(relative.toPrecision(8))+'%。请依据该原句定点修正后再登记。'),{code:'numeric_claim_conflict',row});
   }
  }
 }
 return matched;
}

// Read projections leave the registered edition and its archived draft intact.
export function reviewedDraft(record,fields,comparisons,refs){
 if(!record)return record;
 const review=numericReview(comparisons,refs),out={...record,numericReview:review};
 for(const key of fields){
  try{checkNumericClaims([record[key]],review.comparisons);}
  catch(error){
   if(error.code!=='numeric_claim_conflict')throw error;
   out[key]='旧稿此项与所引原段的数值冲突，待复核。';
  }
 }
 return out;
}

// Old receipts can predate validation; keep their literal judgment available as a draft.
export function reviewedHistoricalNote(record,comparisons=[]){
 const view=reviewedDraft(record,['claim','limit'],comparisons);
 const prior=record.numericReview;
 const previouslyUnverified=prior?.interpretation==='unverified' && Array.isArray(prior.comparisons) && !prior.comparisons.length;
 if(!comparisons.length && !previouslyUnverified){
  view.claim='历史阅读判断待核，请对照同版原文后再引用。';
  if(record.limit)view.limit='待按同版原文核对。';
 }
 if(view.claim!==record.claim || view.limit!==record.limit){
  view.historicalDraft={claim:record.claim,limit:record.limit};
 }
 return view;
}

export function reviewedUnit(unit,comparisons,refs=unit.refs){
 return reviewedDraft(unit,['question','authorClaim','conditions','interpretation','limit'],comparisons,refs);
}

export function reviewedReading(node,article,units=[],sourceScopes=node.scopes){
 const comparisons=scopedComparisons(sourceScopes),scope=node.scopes?.reading_note;
 const hasSource=Object.entries(sourceScopes||{}).some(([key,s])=>key!=='reading_note'&&typeof s?.body==='string'&&s.body.trim());
 const projectNote=record=>{
  if(hasSource||!record?.claim)return reviewedDraft(record,['claim','limit'],comparisons);
  const {numericReview:prior,...draft}=record;
  return reviewedHistoricalNote(draft);
 };
 const reading=projectNote(node);
 if(scope?.body){
  const draft=typeof scope.body==='string'?{claim:scope.body,limit:scope.limit}:scope.body;
  reading.scopes={...node.scopes,reading_note:{...scope,body:projectNote(draft)}};
 }
 return {node:reading,article:reviewedDraft(article,['title','body'],comparisons,article?.refs),
  units:units.map(unit=>reviewedUnit(unit,comparisons))};
}
