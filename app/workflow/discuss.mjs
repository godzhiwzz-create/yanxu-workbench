import {reviewDirectorAnswer,projectExecutionFacts} from './discussion-facts.mjs';
import {currentPlanRef,dispatchView} from './plan-dispatch.mjs';
import {applyWidgetChange,readWidget,widgetDirectory,widgetLimits} from './widgets.mjs';
// Headless director dialogue. Research state changes only through an explicit workflow action.
import {matchUnits} from './question-units.mjs';
import {reviewedHistoricalNote,scopedComparisons} from './numeric-evidence.mjs';
import {externalPaperRefs,findReaderNode} from './vault.mjs';
import {projectBoard,readBoardDetail} from './board.mjs';
import {callRole} from './model.mjs';
import {memoryPreview,recentDiscussion} from './research-memory.mjs';

function directoryFor(board,checkpoint,question,focus=[]) {
  const directory=new Map(), bodies=new Map();
  const add=(ref,label)=>directory.set(ref,label);
  const nodes=new Map(checkpoint.database.knowledge.map(n=>[n.id+'@'+n.revision,n]));
  for(const paper of board.knowledge){
    add(paper.ref,paper.title);
    for(const scope of paper.scopes){
      const range=nodes.get(paper.ref)?.scopes?.[scope.name];
      if(typeof range?.body==='string')bodies.set(scope.ref,range.body);
      add(scope.ref,[paper.title,range?.heading || scope.name,range?.anchor].filter(Boolean).join(' · ').slice(0,240));
    }
  }
  for(const [index,run] of (checkpoint.readingRuns||[]).entries()){
    for(const node of run.database.knowledge){
      if(focus.length && !focus.includes(node.id))continue;
      const base='L'+(index+1)+':'+node.id+'@'+node.revision;
      for(const [name,scope] of Object.entries(node.scopes||{})){
        const ref=base+'/'+name;
        add(ref,[node.title,scope.heading||name,scope.anchor].filter(Boolean).join(' · '));
        if(typeof scope.body==='string')bodies.set(ref,scope.body);
      }
    }
  }
  for(const p of board.plans)add(p.ref,p.question);
  for(const o of board.orders){
    add(o.id,o.goal);
    const order=checkpoint.database.orders.find(order=>order.id===o.id);
    if(o.from==='director' && o.to==='experiment' && order?.requirements)add(o.id+'/requirements','派单时冻结的逐项要求');
    if(o.to==='resources' && order?.report?.observation){
      add(o.id+'/observation/metrics','资源主管封存的测量汇总');
      const rows=checkpoint.database.orders.find(order=>order.id===o.id)?.report?.observation?.rows || [];
      const named=rows.filter(row=>question.includes(row.id));
      for(const row of [...named,...rows.slice(0,12)].slice(0,24)){
        add(o.id+'/observation/rows/'+row.id,'封存原表 · '+row.id);
      }
    }
    if(['delivered','accepted'].includes(o.status))add(o.id+'/report','本单已交付的回报');
  }
  for (const exp of board.experiments)add(exp.id,exp.summary);
  const tokens=question.toLowerCase().match(/[a-z0-9_.-]+|[\p{Script=Han}]{1,2}/gu) || [];
  const namedTurns=new Set((question.match(/\bQ[1-9]\d*\b/giu)||[]).map(s=>s.toUpperCase()));
  const log=checkpoint.discussionLog||[];
  const past=log.map((turn,i)=>{
    const id=turn.id||'Q'+(i+1),text=[turn.question,turn.answer,turn.handoff?.nextAction].join(' ').toLowerCase();
    return {ref:'X:discussion/'+id,id,label:turn.question.slice(0,160),score:namedTurns.has(id)?1000:i<log.length-2?tokens.filter(t=>t.length>1&&text.includes(t)).length:0};
  }).filter(t=>t.score>0).sort((a,b)=>b.score-a.score);
  for(const entry of past.slice(0,4))add(entry.ref,entry.label);
  for(const ref of [...(checkpoint.researchNotes||[]).slice(-4),...(checkpoint.continuation?.refs||[])]){
    const item=checkpoint.archivedEvidence?.[ref];
    if(item)add(ref,item.data.title+' · '+(item.data.question||item.data.judgement||'').slice(0,120));
  }
  if(directory.size<=80)return directory;
  const options=[...directory].map(([ref,label])=>{
    const value=(ref+' '+label).toLowerCase();
    const body=(bodies.get(ref) || '').toLowerCase();
    const matches=tokens.reduce((score,token)=>score+(value.includes(token)?3:0)+(body.includes(token)?2:0),0);
    const priority=question.includes(ref)||ref.startsWith('X:discussion/')&&namedTurns.has(ref.slice(13))?1000:!ref.includes('/')?1:0;
    return {ref,label,score:priority+matches};
  }).sort((a,b)=>b.score-a.score);
  return new Map(options.slice(0,80).map(({ref,label})=>[ref,label]));
}
// Text extraction can put the numeric rows and their column headings in adjacent passages.
function withTableHeaders(checkpoint,refs){
  const supplied=new Set(refs);
  for(const ref of refs){
    if(supplied.size>=8)break;
    const prefix=/^(L([1-9][0-9]*):)/.exec(ref);
    const source=prefix?checkpoint.readingRuns?.[Number(prefix[2])-1]:checkpoint;
    const match=/^(.+)@(\d+)\/passage_(\d+)$/.exec(prefix?ref.slice(prefix[1].length):ref);
    if(!match)continue;
    const node=source?.database.knowledge.find(n=>n.id===match[1] && n.revision===Number(match[2]));
    const ranges=node?.scopes;
    const current=ranges?.['passage_'+match[3]];
    const previousName='passage_'+String(Number(match[3])-1).padStart(3,'0');
    const prev=ranges?.[previousName];
    if(!prev || current?.start!==prev.end || current.heading!==prev.heading)continue;
    const top=current.body.slice(0,650);
    const tail=prev.body.trimEnd().split('\n').slice(-4).join(' ');
    if(/\d+(?:\.\d+)?[ \t]+\d+(?:\.\d+)?/.test(top) && /[↑↓]|(?:\|[^|]+){2,}/u.test(tail)){
      supplied.add((prefix?.[1]||'')+match[1]+'@'+match[2]+'/'+previousName);
    }
  }
  return [...supplied];
}

function publicReply(reply) {
  const {data}=reply;
  if(['blocked','decision'].includes(data?.outcome)){
    if(typeof data.reason!=='string' || typeof data.nextAction!=='string')throw Error('负责人暂缓答复时需说明原因及下一步。');
    return {answer:data.reason+' '+data.nextAction,cited:[],handoff:{outcome:data.outcome,role:'director',reason:data.reason,nextOwner:data.nextOwner||'director',nextAction:data.nextAction,evidence:Array.isArray(data.evidence)?data.evidence.filter(ref=>typeof ref==='string'):[]}};
  }
  if(typeof data?.answer!=='string' || !data.answer.trim() || data.answer.length>16000)throw Error('负责人未返回有效答复。');
  if(!Array.isArray(data.cited) || data.cited.some(ref=>typeof ref!=='string'))throw Error('答复的证据引用格式无效。');
  return {answer:data.answer.trim(),cited:[...new Set(data.cited)]};
}
// Early page citations were keyed by the transcript alone. Inspect the old receipts
// together: two distinct source files can share the transcript and page numbering.
function historicalPdf(checkpoint,ref,saved){
 const old=/^X:read\/([a-f0-9]{64})\/([^/]+)\/passage_\d+$/.exec(ref);
 if(!old||saved.data?.sourceKind!=='PDF 原文文本')return;
 const base=ref.slice(0,ref.lastIndexOf('/')+1),hashes=new Set();
 const valid=hash=>/^[a-f0-9]{64}$/.test(hash||'');
 for(const [address,receipt] of Object.entries(checkpoint.archivedEvidence)){
  if(address.startsWith(base)&&receipt.origin?.sha256===old[1]&&valid(receipt.data?.original))hashes.add(receipt.data.original);
 }
 for(const run of [checkpoint,...(checkpoint.readingRuns||[]),...(checkpoint.pendingReadings||[]).map(d=>d.cp)]){
  const order=run?.database?.orders?.find(o=>o.id==='K1');
  const source=order?.sourceRefs?.find(p=>encodeURIComponent(p.id)===old[2]);
  if(source&&order.readingCoverage?.some(r=>r.id===source.id&&r.sha256===old[1])&&valid(source.original))hashes.add(source.original);
 }
 const checked=saved.origin?.sha256===old[1]&&encodeURIComponent(saved.origin?.paper)===old[2]&&valid(saved.data.original);
 if(hashes.size>1||!checked){
  delete saved.data.original;
  if(saved.origin)delete saved.origin.original;
  saved.data.originalNotice=hashes.size>1?'此历史引用的同一转录对应多个 PDF，无法定位当时所读的原图。':'此历史引用缺少可核对的 PDF 原件指纹。';
 }else saved.data.originalNotice='此历史地址按转录签发。原件指纹来自留存的读页回执。';
}
// The cache is a historical receipt. Build a read-only view from its exact edition.
function archivedReading(checkpoint,ref,lookupComparisons){
 const saved=structuredClone(checkpoint.archivedEvidence[ref]);
 historicalPdf(checkpoint,ref,saved);
 const pinned=/^X:library\/([a-f0-9]{64})\/reading_note$/.exec(ref);
 const local=/^X:read\/([^/]+)\/([^/]+)\/reading_note$/.exec(ref);
 if((!pinned&&!local)||!saved.data?.body)return saved;
 const base=ref.slice(0,-'/reading_note'.length);
 const origin=local?{run:local[1],id:decodeURIComponent(local[2]),revision:1}:saved.origin;
 let comparisons;
 if(origin?.run && origin.id && origin.revision && (!pinned || !origin.edition || origin.edition===pinned[1])){
  const node=findReaderNode({cp:checkpoint},origin);
  if(node?.scopes)comparisons=scopedComparisons(node.scopes);
 }
 if(!comparisons?.length && pinned && lookupComparisons)comparisons=lookupComparisons(pinned[1]);
 if(!comparisons?.length){
  const sources={},bases=new Set([base]);
  if(pinned && origin?.edition===pinned[1]){
   for(const address of externalPaperRefs(origin,pinned[1]))bases.add(address);
  }
  for(const [address,value] of Object.entries(checkpoint.archivedEvidence)){
   const split=address.lastIndexOf('/'),scope=address.slice(split+1);
   if(!bases.has(address.slice(0,split))||!(/^(?:passage_\d+|abstract_paraphrase)$/.test(scope)))continue;
   if(value.ref!==address||typeof value.data?.body!=='string')continue;
   if(pinned && value.origin?.edition && value.origin.edition!==pinned[1])continue;
   sources[scope]=value.data;
  }
  comparisons=scopedComparisons(sources);
 }
 const original=typeof saved.data.body==='string'?{claim:saved.data.body}:saved.data.body;
 saved.data.body=reviewedHistoricalNote(original,comparisons);
 return saved;
}
export function readResearchDetail(checkpoint,ref,lookupComparisons){
  const discussion=/^X:discussion\/(Q[1-9]\d*)$/.exec(ref);
  if(discussion){
    const turn=(checkpoint.discussionLog||[]).find((entry,index)=>(entry.id||'Q'+(index+1))===discussion[1]);
    if(!turn)throw Error('该项目没有此轮讨论。');
    return {ref,kind:'discussion',data:{title:'项目讨论 '+discussion[1],actor:turn.actor||'researcher',question:turn.question,answer:turn.answer,cited:turn.cited||[],...(turn.handoff?{handoff:turn.handoff}:{})}};
  }
  if(ref.startsWith('X:') && Object.hasOwn(checkpoint.archivedEvidence||{},ref))return archivedReading(checkpoint,ref,lookupComparisons);
  const m=/^L([1-9][0-9]*):(.+)$/.exec(ref);
  if(!m)return readBoardDetail(checkpoint,ref);
  const run=checkpoint.readingRuns?.[Number(m[1])-1];
  if(!run)throw Error('该阅读版本不存在。');
  const detail=readBoardDetail(run,m[2]);
  const node=run.database.knowledge.find(n=>m[2].startsWith(n.id+'@'+n.revision+'/'));
  return {...detail,ref,data:{...detail.data,title:node?.title,source:node?.source,heading:node?.scopes?.[m[2].split('/')[1]]?.heading}};
}
export async function discussResearch(checkpoint,{question,model,invoke=callRole,focus=[],toolLog=[],widgets=false,attachments=[]}={}) {
  if(typeof question!=='string' || !question.trim() || question.length>4000)throw Error('请提交 1 至 4000 字的科研问题。');
  const board=projectBoard(checkpoint),directory=directoryFor(board,checkpoint,question,focus),previous=checkpoint.discussionLog || [];
  const context={...(attachments.length?{userAttachments:attachments}:{}),goal:board.director.goal,phase:board.phase,round:board.round,question:question.trim(),execution:projectExecutionFacts(checkpoint),
    ...(checkpoint.researchDirection?{researchDirection:checkpoint.researchDirection}:{}),
    ...(board.hold?{handoff:board.hold}:{}),...(dispatchView(checkpoint)?{dispatch:dispatchView(checkpoint)}:{}),...(toolLog.length?{toolLog}:{}),currentProposal:board.plans.at(-1)?.question || null, nextQuestion:board.next?.question || null,
    recent:recentDiscussion(checkpoint).map(t=>({actor:t.actor||'researcher',question:t.question.slice(0,450),answer:t.answer.slice(0,650)}))};
  const memory=memoryPreview(checkpoint);
  if(memory)context.researchMemory=memory;
  if(widgets&&checkpoint.agentWidgets?.length)context.widgets=widgetDirectory(checkpoint.agentWidgets);
  const editions=[checkpoint,...(checkpoint.readingRuns||[])].flatMap((run,i)=>run.database.knowledge
    .filter(n=>n.questionUnits?.length&&(!focus.length||focus.includes(n.id)))
    .map(n=>({ref:(i?'L'+i+':':'')+n.id+'@'+n.revision,title:n.title,units:n.questionUnits,scopes:n.scopes})));
  const units=matchUnits(question,editions);
  if(units.length){
    context.knowledgeUnits=units;
    for(const unit of units)for(const ref of unit.refs)directory.set(ref,unit.title+' · '+unit.question);
  }
  const select=directory.size ? await invoke({role:'director',task:'针对本轮科研问题从 directory 按需选择证据。只回 JSON {"refs":["目录中的原件身份"]}。可选空数组。最多选八项。只提供所选范围。',input:{context,directory:[...directory].map(([ref,label])=>({ref,label}))}},model) : null;
  let answer,handoff,cited=[],supplied=[],cards=checkpoint.agentWidgets;
  const calls=[];
  function record(task,response,refs) {
    return {task,role:'director',model:response.model || null,usage:response.usage || {},inputRefs:refs,at:new Date().toISOString()};
  }
  if(select)calls.push(record('discussion.select',select,[]));
  if(['blocked','decision'].includes(select?.data?.outcome))({answer,cited,handoff}=publicReply(select));
  else {
    const refs=select ? select.data?.refs : [];
    if(!Array.isArray(refs) || refs.length>8 || refs.some(r=>!directory.has(r)))throw Error('选材超出当前证据目录，请重新提问。');
    if(focus.length&&!refs.length)throw Error('负责人尚未取回本次论文证据，请重试。');
    supplied=withTableHeaders(checkpoint,[...new Set(refs)]);
    const evidence=supplied.map(ref=>readResearchDetail(checkpoint,ref));
    let task=!directory.size && checkpoint.phase==='intake'
      ? '与研究者直接讨论当前想法，承接已有对话。先给出有助于推进问题的分析，确有需要时再问一个具体问题。允许没有附件。不声称已经读过论文、完成检索或执行实验。返回 JSON {"answer":"中文答复","cited":[]}。'
      : '像主导本项目的研究人员那样讨论问题。依据 evidence 给出科学判断、最有竞争力的解释、当前证据边界或下一步。引用证据用其 ref，可直接在文中写 [ref]。按本轮工具回执说明实际进度。返回 JSON {"answer":"中文答复","cited":["实际支撑答复的证据 ref"]}。';
    if(widgets)task+=' 需要查看已有卡片时，可先单独返回 {readWidgets:[目录中的id]}。如需维护会话挂件，可在答复 JSON 加 widgetChanges 数组。同主题沿用当前 id。每项为 {op:"put",id:"英文小写稳定标识",title,body?,fields?:[{label,value}],stage?:"explore或experiment或write或project",state?:"active或done",placement?:"side或chat",ref?:"本次已读引用"} 或 {op:"remove",id}。fields 最多 '+widgetLimits.fields+' 行，put 替换整张卡，可用 section（library、experiments、activity）代替 ref。';

    const ask=extra=>invoke({role:'director',task,input:{context,evidence,...extra}},model);
    let result=await ask({});
    if(widgets&&Array.isArray(result.data?.readWidgets)){
     const ids=new Set(result.data.readWidgets);
     const selected=(cards||[]).filter(card=>ids.has(card.id));
     if(selected.length!==ids.size)throw Error('请求的挂件不在当前会话目录');
     calls.push(record('discussion.widgets',result,[]));
     result=await ask({selectedWidgets:selected.map(card=>readWidget(card,checkpoint))});
    }
    ({answer,cited,handoff}=publicReply(result));
    if(focus.length&&!cited.length&&!result.data?.outcome)throw Error('论文汇报缺少可回读的引用，请重试。');
    const marked=[...answer.matchAll(/\[([^\[\]\r\n]+)\]/gu)].map(m=>m[1]).filter(ref=>ref.includes('@') || ref.includes('/') || directory.has(ref));
    if([...cited,...marked].some(ref=>!supplied.includes(ref)) || marked.some(ref=>!cited.includes(ref)))throw Error('答复引用了本次未取回或未登记的证据。');
    answer=reviewDirectorAnswer({answer,cited,checkpoint,question,read:ref=>evidence.find(e=>e.ref===ref)});
    if(widgets&&result.data.widgetChanges!=null&&!result.data.outcome){
     if(!Array.isArray(result.data.widgetChanges))throw Error('挂件交付需要操作数组');
     for(const change of result.data.widgetChanges)cards=applyWidgetChange(cards,change,supplied,checkpoint);
    }
    calls.push(record('discussion.answer',result,supplied));
  }
  if(handoff){
    const requested=[...new Set(handoff.evidence)];
    handoff.evidence=requested.filter(ref=>{
      if(directory.has(ref))return true;
      try {readResearchDetail(checkpoint,ref);return true;} catch {return false;}
    });
    const missing=requested.filter(ref=>!handoff.evidence.includes(ref));
    if(missing.length)handoff.missing=missing;
  }
  const turn={id:'Q'+(previous.length+1),afterCursor:board.cursor,phase:checkpoint.phase,planRef:currentPlanRef(checkpoint),question:context.question,answer,...(handoff?{handoff}:{}),supplied,cited,calls,...(toolLog.length?{toolLog}:{})};
  return {...checkpoint,...(cards?{agentWidgets:cards}:{}),discussionLog:[...previous,turn]};
}
