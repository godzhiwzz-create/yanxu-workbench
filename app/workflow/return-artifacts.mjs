// Only these artifacts are produced and addressable by the built-in execution receipt.
// Labels are names for those objects, never authorization to stand in for a named file.
const products=[
 {path:'observation/rows',kind:'observations',label:'本批观测原行',
  names:/observation\/rows|\b(?:raw (?:observation )?rows|original observations|observation rows)\b|配对原始表|逐对象原表|逐项原表|原始观测行|观测原行|原始观测表|原始记录|原表/giu},
 {path:'observation/metrics',kind:'metrics',label:'本批观测统计',
  names:/observation\/metrics|\b(?:measurement summaries|metrics|statistics)\b|测量汇总|观测统计|配对统计|统计/giu},
 {path:'executionReceipt',kind:'execution-receipt',label:'本次执行回执',
  names:/executionReceipt|\bexecution receipt\b|执行回执|回执/giu}
];

export function executionArtifacts(order,observation,receipt){
 if(!receipt?.executor||receipt.executor!==order.protocol?.executor||receipt.batch!==observation.batch)return [];
 const exists=[Array.isArray(observation.rows),observation.metrics&&typeof observation.metrics==='object',true];
 return products.flatMap(({path,kind,label},i)=>exists[i]?[{path,kind,label,ref:order.id+'/'+path,
  batch:observation.batch,executor:order.protocol?.executor??null,inputSha256:order.protocol?.dataSha256??null}]:[]);
}

// A bare artifact request may name one or more of those identities. Every meaningful word
// must resolve. A source, filename, qualifier or extra requested object stays in the frozen
// description and prevents a generic row table from covering the whole request.
export function artifactRequest(question){
 const description=question.normalize('NFKC').trim();
 let remainder=description;
 const paths=[];
 for(const {path,names} of products){
  remainder=remainder.replace(names,()=>{paths.push(path);return ' ';});
 }
 const unexplained=remainder.replace(/\b(?:please|return|supply|provide|retain|the|all|this|batch|and)\b|请|交回|交付|归还|返还|提供|保留|封存|本批|本次|全部|以及|与|及|和|的|[\s、,，。.!！]/giu,'').trim();
 const kind=description.match(/日志(?:文件)?|校准(?:文件|原始记录)|附件|报告单|文件|\b(?:log(?:file)?|attachment|certificate|file)\b/iu)?.[0];
 const names=[...new Set(description.match(/[\w.-]+\.[a-z][\w-]*\b|\b(?=[a-z\d-]*[-\d])[a-z][a-z\d-]*\b/giu)||[])];
 const inventoryPaths=[...new Set(paths)].sort();
 return {description,paths:inventoryPaths,complete:inventoryPaths.length>0&&!unexplained,
  ...(kind?{requestedKind:kind}:{}),...(names.length?{names}:{}),...(unexplained?{unresolved:unexplained}:{})};
}

export function matchesArtifactRequest(identity,paths){
 const actual=[...new Set(paths)].sort();
 return identity.complete&&actual.length===identity.paths.length&&actual.every((path,i)=>path===identity.paths[i]);
}
