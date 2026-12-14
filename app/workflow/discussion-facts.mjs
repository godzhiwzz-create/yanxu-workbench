// Only qualify closed factual assertions. Open research prose and conditional or quoted speech
// have no arithmetic verdict. The model still chooses its research actions and interpretation.
import {checkNumericClaims, sourceComparisons, pairedChange} from './numeric-evidence.mjs';
import {currentPlanRef} from './plan-dispatch.mjs';

export function completedIndependentExperiments(jobs){
  return jobs.filter(job=>job.capability==='python.experiment'&&job.status==='succeeded'&&job.receiptRef);
}

export function projectExecutionFacts(cp,hostJobs=[]){
  const orders=cp.database?.orders||[];
  const completed=orders.filter(o=>o.to==='resources'&&o.report?.executionReceipt?.finishedAt);
  const archives=cp.database?.experiments||[];
  const round=cp.round||1;
  const ref=currentPlanRef(cp),plan=cp.outputs?.plan;
  const orderPlan=new Map(orders.filter(o=>o.id&&o.planRef).map(o=>[o.id,o.planRef]));
  const independent=completedIndependentExperiments(hostJobs);
  const latest=independent.reduce((last,job)=>!last||job.updatedAt>last.updatedAt?job:last,null);
  return {
    completedResourceRuns:completed.length,
    ...(ref?{formalPlan:{ref,phase:cp.phase,executor:plan.protocol?.executor||null,
      completedRuns:completed.filter(o=>(o.planRef||orderPlan.get(o.parentId))===ref).length,
      archives:archives.filter(e=>(e.planRef||orderPlan.get(e.orderId))===ref).length}}:{}),
    ...(hostJobs.length?{completedHostExperiments:independent.length}:{}),
    ...(latest?{latestIndependentExperiment:{id:latest.id,title:latest.title,attempt:latest.attempt,receiptRef:latest.receiptRef}}:{}),
    archivedExperiments:archives.length,
    currentRoundCompletedRuns:completed.filter(o=>o.round===round).length,
    currentRoundArchives:archives.filter(e=>e.round===round).length
  };
}

const hypothetical=/假设|假如|如果|若|设想|例如|举例|预期|预计|可能|是否|能否|尚需|[？?“”「」‘’"`]|\b(?:if|suppose|assuming|hypothetical|might|may)\b/iu;
const hypotheticalQuestion=/假设|假如|如果|推演|设想|\b(?:suppose|assuming|hypothetical|what if)\b/iu;
const external=/论文中|论文里|作者|文献中|文献里|他组|其他项目|外部|另一个项目|其他团队|原作者|\b(?:authors?|published|external)\b/iu;
const reportedSpeech=/^(?:(?:据|按|根据)?(?:论文|文献|原文|报告|来信)(?:中|里)?(?:的)?(?:原)?作者|(?:原)?作者|对方|来信|其他团队|论文|文献)(?:[^，,；;。！？!?]{0,20})(?:称|说|写道|报告|表示|声称|认为|转述|指出|提到|记载)/u;
const localSubject='(?:(本项目|当前项目|我们(?:的)?|本次|本轮|这次|这轮)(?:的)?)?';
const job='(?:实验|训练|试验|作业|评测|复算)';
const done='(?:完成|跑完|运行完毕|执行完毕|结束)';
const completion=new RegExp('^'+localSubject+'(?:'+job+'(?:已经|已)(?:全部)?'+done+'|(?:已经|已)'+done+'(?:了)?'+job+')(?:了)?$','u');
const localWork=/本项目|当前项目|本轮|这轮|这次|本次/u;
const workSubject=new RegExp(job,'u');
const questionRequestsEvidence=/原表|表\s*[\d一二三四五六七八九十]+|原始行|原文|回读|原始证据|\b(?:table|source data|original measurements)\b/iu;
const attribution=/^(?:(?:根据|依据)?(?:原表|表\s*[\d一二三四五六七八九十]+|原始行|原文|所引资料|表格)(?:的)?(?:数据|结果)?(?:可见|可以看出|证明|显示|表明|报告)\s*[：:\s]*)/u;
const comparisonLanguage=/变化|升|降|增加|减少|提高|提升|差[值异量]|改善|恶化|变差|快|慢|翻倍|倍于|基线|候选|均值|平均|中位数|实测值|baseline|candidate|faster|slower|increas|decreas|differ|compared/iu;
const listMarker=/^\s*(?:[-*+]\s+|[（(]\d+[）)]|\d+[.)）、](?!\d))\s*/u;
function comparisonText(text,refs){
  // A list marker, figure number or citation hash is not a measured value.
  for(const ref of refs)text=text.replaceAll('['+ref+']','');
  return text.replace(listMarker,'').trim();
}
function hasQuantity(text,refs){
  const values=comparisonText(text,refs)
    .replace(/(?:图|表|编号|\b(?:table|fig(?:ure)?\.?))\s*\d+(?![\d%％])|第\s*\d+\s*(?=[项篇章节个组])|\[\d+\]|\b(?:[23]D|[A-Za-z]*v\d+(?:\.\d+)*)\b/giu,'');
  return /\d|[一二三四五六七八九十两半]+(?:成|倍|个百分点)|翻倍|减半/u.test(values);
}

// Inspect only the cited primary passages or object rows. An adjacent citation to a previous
// discussion, review or another experiment is never a substitute for the original comparison.
function checkedComparisons(refs,read){
  const rows=[];
  let abstractCount=0;
  for(const ref of refs){
    const detail=read(ref);
    const key=ref.split('/').at(-1);
    if(detail?.kind==='scope'&&typeof detail.data?.body==='string'){
      if(detail.data.sourceKind==='论文索引摘要'&&detail.data.body.trim())abstractCount++;
      rows.push(...sourceComparisons([{key,text:detail.data.body}]));
    }else if(detail?.kind==='object'){
      const values=pairedChange(detail.data?.baseline,detail.data?.candidate);
      if(values)rows.push({key,unit:detail.data.unit||'',metric:detail.data.metric,...values});
    }
  }
  return {rows,refs,abstractsOnly:abstractCount===refs.length,claims:new Set()};
}

function describePair(row){
  const unit=row.unit?' '+row.unit:'';
  const values='基线为 '+row.baseline+unit+'，候选为 '+row.candidate+unit;
  if(row.relativeChangePercent===null)return values;
  const delta=Number(row.relativeChangePercent.toPrecision(8));
  return values+'，相对基线'+(delta===0?'持平':(delta>0?'上升 ':'下降 ')+Math.abs(delta)+'%');
}

// Hide quoted propositions before sentence and clause splitting. A quoted name can still be
// the subject of a measurement stated outside the quote; a quoted statement supplies no such claim.
function quotedSpans(block){
  const pattern=/“([^”]*)”|「([^」]*)」|『([^』]*)』|‘([^’]*)’|"([^"\n]*)"|`([^`\n]*)`/gu;
  const spans=[];
  let boundary='\uE000';
  while(block.includes(boundary))boundary+='\uE000';
  const token=new RegExp(boundary+'(\\d+)'+boundary,'gu');
  const masked=block.replace(pattern,(full,...groups)=>{
    const inner=groups.slice(0,6).find(value=>value!==undefined);
    const name=/^[\p{L}\p{N} _./-]{1,64}$/u.test(inner)?inner:'';
    spans.push({full,name});
    return boundary+(spans.length-1)+boundary;
  });
  return {
    masked,
    outside:value=>value.replace(token,''),
    labels:value=>value.replace(token,(_,n)=>spans[n].name),
    restore:value=>value.replace(token,(_,n)=>spans[n].full)
  };
}

// Identify the status of the experiment itself, preserving statements about a component,
// planned action, negation or dependency. The checkpoint supplies the actual completion state.
function finishedExperiment(body){
  const direct=completion.exec(body);
  if(direct)return {subject:direct[1]};
  const match=/^(本轮|这轮|本次|这次|本项目|当前项目|我们)?(?:的)?(?:实验|试验|作业|训练|评测|复算)(.*?)(?:完成|结束|完毕|跑完)(?:了)?$/u.exec(body);
  if(!match)return null;
  const predicate=match[2];
  if(/未|没|还需|待|不|才能|才会|将|要|计划|准备|代码|方案|的|配置|设计|数据|部分|阶段|步骤|检查|需|要求|确认|预计|希望|一旦/u.test(predicate))return null;
  return {subject:match[1]};
}

// A UTF-8 line receipt establishes provenance, but cannot sign a computation on two objects.
function reviewArtifactMeasurements(answer,cited,read,hasLocalOutput){
  if(!hasLocalOutput&&!cited.some(ref=>/^X:(?:host-job|measurement)\//u.test(ref)))return answer;
  const measures=new Map();
  function measurement(ref){
    if(!measures.has(ref))measures.set(ref,read(ref));
    const record=measures.get(ref);
    return record?.kind==='measurement' && record.ref===ref ? record.data : null;
  }
  const quote=s=>String(s).replace(/[\r\n|\[\]`*]/gu,' ');
  const calc=(refs,operation)=>{
    const choices=refs.filter(ref=>ref.startsWith('X:measurement/')).map(measurement).filter(m=>m?.operation===operation);
    if(choices.length!==1)return operation==='xyxy_iou'?'对象间重叠待核，需定位同一样本的两个框并按原始坐标复算':'对象差值待核，需同一样本、对象及设置下的两侧原始值';
    const {left,right,display}=choices[0];
    if(operation==='xyxy_iou')return '样本 '+quote(left.sample)+' 的 '+quote(left.object)+' 与 '+quote(right.object)+'，按原件坐标复算 IoU = '+display;
    return '样本 '+quote(left.sample)+'、对象 '+quote(left.object)+' 的 '+quote(left.metric)+'，'+quote(right.variant)+' 减 '+quote(left.variant)+' 为 '+display+' '+quote(left.unit);
  };
  const refsFor=text=>cited.filter(ref=>text.includes('['+ref+']'));
  const caveats=text=>{
    if(/(?:尚不|不能|无法|不足以|尚待|未能|待核|不代表|尚无|是否|不能确定)/u.test(text))return [];
    const notes=[];
    if(/(?:新增|新出现|变多|更多).{0,14}(?:假阳性|误检|错类框)|(?:假阳性|误检).{0,9}(?:新增|变多|增加)/u.test(text))notes.push('假阳性是否新增待核，需同一样本及设置下两侧完整的预测和标注');
    if(/校准.{0,7}(?:变差|恶化|变好|改善)/u.test(text))notes.push('总体校准变化待核，需有代表性的成组预测、真值和校准指标');
    return notes;
  };
  let columns=null,inFence=false;
  const rows=answer.split('\n');
  return rows.map((line,index)=>{
    if(/^\s*(?:```|~~~)/u.test(line)){inFence=!inFence;columns=null;return line;}
    if(inFence||/^\s*>/u.test(line))return line;
    if(line.includes('|') && /^\s*\|?\s*:?-{3,}/u.test(rows[index+1]||'')){columns=line.split('|');return line;}
    if(columns && line.includes('|')){
      if(/^\s*\|?\s*:?-{3,}/u.test(line))return line;
      const refs=refsFor(line);
      return line.split('|').map((cell,i)=>{
        const op=/\bIoU\b|交并比/iu.test(columns[i]||'')?'xyxy_iou':/差值|右减左/u.test(columns[i]||'')?'numeric_difference':null;
        const notes=caveats(cell);
        if(notes.length)return notes.join('。');
        if(!op||!/[0-9]/u.test(cell))return cell;
        const local=refsFor(cell).map(ref=>' ['+ref+']').join('');
        return calc(refs,op)+local;
      }).join('|');
    }
    columns=null;
    return line.replace(/[^。！？!?]+[。！？!?]?(?:\s*\[[^\]\n]+\])*/gu,sentence=>{
      const refs=refsFor(sentence);
      let body=sentence;
      for(const ref of refs)body=body.replaceAll('['+ref+']','');
      if(/^\s*(?:假设|假如|如果|若|例如|预期)|[？?]/u.test(body)||reportedSpeech.test(body.trim())||external.test(body))return sentence;
      const notes=caveats(body);
      const geometry=/(?:\bIoU\b|交并比)\s*(?:[=：:]|(?:高达|为|约为|是))?\s*\d|高度重叠/iu.test(body);
      const difference=/(?:差值|右减左)\s*(?:[=：:]|为|是)?\s*[-+]?\d/u.test(body);
      if(!notes.length&&!geometry&&!difference)return sentence;
      if(geometry||difference)notes.unshift(calc(refs,geometry?'xyxy_iou':'numeric_difference'));
      return notes.join('。')+'。'+refs.map(ref=>' ['+ref+']').join('');
    });
  }).join('\n');
}

export function reviewDirectorAnswer({answer,cited,checkpoint,question='',read,hostJobs=[]}){
  answer=reviewArtifactMeasurements(answer,cited,read,!cited.length&&hostJobs.some(job=>job.capability==='python.experiment'&&job.status==='succeeded')&&!hypotheticalQuestion.test(question)&&!external.test(question));
  const facts=projectExecutionFacts(checkpoint,hostJobs);
  const singleDeclared=cited.length===1&&!/\n\s*\n/u.test(answer)&&!answer.includes('['+cited[0]+']')&&!/[。！？!?]\s*[^\s。！？!?]/u.test(answer.trim());
  const notes=new Set();
  const readGroups=new Map();
  const asksStatus=/执行状态|运行状态|(?:本轮|本项目|这轮).{0,16}(?:跑完|完成|做完|运行了吗)/u.test(question);
  let showExecution=asksStatus&&!hypotheticalQuestion.test(question)&&!external.test(question),inFence=false;
  // A trailing reference can bind a whole Markdown paragraph. Blank lines, list items,
  // quoted text and fenced examples bound that context; two different references never act as one.
  const checked=answer.split(/(\n[ \t]*\n+|\n(?=[ \t]*(?:[-*+] |\d+[.)] |#|>)))/u).map(block=>{
    const fences=block.match(/^\s*(?:```|~~~)/gmu)?.length||0;
    const quoted=inFence||fences>0||/^\s*>/mu.test(block);
    if(fences%2)inFence=!inFence;
    if(quoted||!block.trim())return block;
    const spans=quotedSpans(block);
    const paragraphRefs=cited.filter(ref=>spans.masked.includes('['+ref+']'));
    const sole=paragraphRefs.length===1&&spans.masked.trimEnd().replace(/[。！？.!?]+$/u,'').trimEnd().endsWith('['+paragraphRefs[0]+']')?paragraphRefs:[];
    // Keep punctuation and citation positions when replacing a single contradicted clause.
    const evaluated=spans.masked.replace(/[^。！？!?]+[。！？!?]?(?:\s*\[[^\]\n]+\])*/gu,sentence=>{
      if(hypothetical.test(sentence))return sentence;
      const attributed=reportedSpeech.test(spans.outside(sentence).trim());
      const sentenceRefs=cited.filter(ref=>sentence.includes('['+ref+']'));
      const refs=sentenceRefs.length?sentenceRefs:singleDeclared?cited:sole;
      return sentence.replace(/[^，,；;。！？!?]+/gu,clause=>{
        const body=clause.trim().replace(/(?:\s*\[[^\]\n]+\])+$/u,'').replace(/[.]$/u,'').trim();
        const outside=spans.outside(body);
        const projectContext=localWork.test(outside)&&workSubject.test(outside)&&!external.test(outside);
        if(projectContext&&!hypotheticalQuestion.test(question)&&!external.test(question))showExecution=true;
        const run=outside===body?finishedExperiment(body):null;
        if(run){
          const inRound=['本次','本轮','这次','这轮'].includes(run.subject);
          const hostCount=facts.completedHostExperiments||0;
          const independent=hostCount&&completedIndependentExperiments(hostJobs).find(j=>refs.includes(j.receiptRef));
          if(independent)return facts.formalPlan?clause.replace(body,'独立实验作业「'+independent.title+'」已完成'):clause;
          const runs=inRound?facts.currentRoundCompletedRuns:facts.completedResourceRuns+hostCount;
          const archives=inRound?facts.currentRoundArchives:facts.archivedExperiments;
          const explicitProject=run.subject&&!inRound;
          const scopedOutside=!explicitProject&&(attributed||external.test(sentence)||external.test(question)||hypotheticalQuestion.test(question));
          if(!scopedOutside){
            showExecution=true;
            if(inRound&&facts.formalPlan&&hostJobs.length){
              if(hostCount)return clause.replace(body,'本项目的独立实验已有完成回执');
              const plan=facts.formalPlan;
              const state=plan.completedRuns||plan.archives?'记录了 '+plan.completedRuns+' 份已完成执行回执、'+plan.archives+' 项归档实验':'尚无已完成的执行回执或归档实验';
              return clause.replace(body,'正式方案 '+plan.ref+' '+state);
            }
            const scope=inRound?'本轮':'本项目';
            const state=runs||archives?'记录了 '+runs+' 份已完成执行回执、'+archives+' 项归档实验':'尚无已完成的执行回执或归档实验';
            return clause.replace(body,scope+state);
          }
        }
        if(attributed)return clause;
        const labelText=spans.labels(body);
        if(!comparisonLanguage.test(labelText)||!hasQuantity(outside,refs))return clause;
        const statement=labelText.replace(attribution,'');
        if(!refs.length){
          if(!cited.length&&(statement!==labelText||questionRequestsEvidence.test(question))&&!hypotheticalQuestion.test(question))return clause.replace(body,'本轮尚未回读该原表，数值解读待核');
          if(paragraphRefs.length>1||statement!==labelText)notes.add('数值解读待核。本段没有可单独对应这项比较的原件。');
          return clause;
        }
        const group=JSON.stringify(refs);
        if(!readGroups.has(group))readGroups.set(group,checkedComparisons(refs,read));
        const {rows,abstractsOnly,claims}=readGroups.get(group);
        try{
          if(refs.length===1&&checkNumericClaims([statement],rows))return clause;
        }catch(error){
          if(error.code!=='numeric_claim_conflict')throw error;
          return clause.replace(body,'原表'+describePair(error.row));
        }
        // For an open interpretation keep the scientist's wording and identify the scope of verification.
        if(abstractsOnly&&!rows.length){
          claims.add('「'+comparisonText(statement,refs)+'」');
          return clause;
        }
        const observed=refs.length===1&&rows.length===1?'该原件的'+describePair(rows[0])+'。':'';
        notes.add('数值解读待核。'+observed+'回读位置 '+refs.map(ref=>'['+ref+']').join(' '));
        return clause;
      });
    });
    return spans.restore(evaluated);
  }).join('');
  for(const {refs,claims} of readGroups.values()){
    if(!claims.size)continue;
    const links=refs.map(ref=>'['+ref+']').join(' ');
    notes.add('关于'+[...claims].join('、')+'，这里只引用了论文摘要 '+links+'，还需对照正文原表核实比较条件和具体数值。');
  }
  if(showExecution){
    const plan=facts.formalPlan,independent=facts.latestIndependentExperiment;
    if(plan&&hostJobs.length){
      const gaps=[plan.executor==='unconfigured'?'待配置执行器':'',plan.phase==='awaiting_data'?'待补实验输入':''].filter(Boolean);
      const experiment=independent?'本项目独立实验「'+independent.title+'」第 '+independent.attempt+' 次执行已完成。':'';
      notes.add(experiment+'正式方案 '+plan.ref+
        ' 有 '+plan.completedRuns+' 份执行回执、'+plan.archives+' 项归档实验。'+(gaps.length?'该版方案'+gaps.join('、')+'。':''));
    }else notes.add('本轮已完成执行回执 '+facts.currentRoundCompletedRuns+' 份，归档实验 '+facts.currentRoundArchives+
      ' 项。本项目累计执行回执 '+facts.completedResourceRuns+' 份，归档实验 '+facts.archivedExperiments+' 项。'+(facts.completedHostExperiments?' 另有 '+facts.completedHostExperiments+' 张已完成的独立科学作业单。':''));
  }
  return notes.size?[checked,...notes].join('\n\n'):checked;
}
