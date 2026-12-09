import {activityExcerpt} from '../workflow/activity-excerpt.mjs';
import {callRole} from '../workflow/model.mjs';
import {reviewDirectorAnswer} from '../workflow/discussion-facts.mjs';
import {citedReferences,citationProblem} from './role-messages.mjs';

// The job projection contains bounded measurements. A receipt can identify an attempt, but cannot prove a comparison between samples.
export async function interpretJobReceipt({project,turn,receipt,model,signal}){
 const ref=receipt.receiptRef,supplied=new Set([ref]);
 const result=await callRole({role:'director',
  task:'针对研究者原问题，说明此次作业回执实际报告的观测和仍缺的证据。仅使用提供的字段。实测环境和运行时见 execution，附加文件按 delivery 区分约定、正式发布和程序自报。resultOverview 给出程序报告的分支错误、数据列及其长度。说明实际成功和缺测的分支；观测数组的长度仅指行数。空值表示未知。原始材料与跨组比较尚未在本次读取中核验。返回 JSON 对象，字段为 sourceRef（原样返回本次回执编号）及 interpretation（一段短答）。',
  input:{question:turn.question,goal:receipt.title,sourceRef:ref,values:receipt.values,resultOverview:receipt.resultOverview,artifactNames:receipt.artifactNames,fileCount:receipt.fileCount,
   ...(receipt.delivery?{execution:receipt.execution,delivery:receipt.delivery}:{})}},
  {...model,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000)});
 const raw=activityExcerpt(result.data.interpretation,model.token,600);
 if(!raw||result.data.sourceRef!==ref)return '';
 const bound=raw+' ['+ref+']',cited=citedReferences(bound,supplied);
 if(citationProblem(bound,cited,supplied))return '';
 const read=source=>source===ref?{kind:'job',ref,data:{values:receipt.values}}:null;
 const checked=reviewDirectorAnswer({answer:bound,cited,checkpoint:project.cp,question:turn.question,read,hostJobs:[receipt]});
 const text=checked.replaceAll('['+ref+']','').trim();
 // If a model invents a new numerical result, keep the measured receipt and omit that reading.
 const fileCounts=receipt.delivery?Object.values(receipt.delivery):[receipt.fileCount];
 const observed=new Set([...fileCounts,...(receipt.resultOverview?.series||[]).map(row=>row.count),...(receipt.resultOverview?.observations||[]).map(row=>row.value),...receipt.values.map(row=>row.value)].filter(Number.isFinite));
 // A recorded runtime version is an identifier, not a measured decimal.
 const version=receipt.execution?.runtimeVersion??receipt.execution?.pythonVersion;
 let measuredText=text;
 if(version){
  const name=receipt.execution.runtimeName||(receipt.execution.pythonVersion?'Python':'');
  const labels=['版本','version',name].filter(Boolean).map(label=>RegExp.escape(label)).join('|');
  const identity=new RegExp('(?:'+labels+')\\s*[:：]?\\s*v?'+RegExp.escape(version)+'(?![a-z0-9.+-])','giu');
  measuredText=text.replace(identity,' ').split(/(\d+(?:\.\d+){2,}(?:[a-z]+\d+)?)/i).filter(part=>part!==version).join(' ');
 }
 const numbers=measuredText.match(/(?<![A-Za-z\d.])[-+]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gu)||[];
 if(numbers.some(n=>!observed.has(Number(n))))return '';
 // A value can coincidentally equal a claimed effect size. This channel has no paired source rows.
 const comparative=/相[比较]|比.{0,12}(?:提升|提高|降低|更快|更慢|更高|更低)|(?:提升|提高|下降|降低|增加|减少|改善|恶化|相差|优于|劣于|显著优|差值|交并比|\bIoU\b)|increas|decreas|outperform|improv|worse|better/iu;
 const uncertain=/待核|还需|需.{0,12}(?:核|比较)|尚未|不足以|不能|无法|是否|假设|尚无|不代表|未比较|[?？]/u;
 if(text.split(/[。！？!?；;\n]/u).some(line=>comparative.test(line)&&!uncertain.test(line)))return '';
 return text;
}
