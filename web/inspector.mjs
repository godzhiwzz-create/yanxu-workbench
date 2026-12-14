import {hosted,pretty,request,progressEntries,toolLabel} from './host.mjs';
import {readResearchDetail} from './workflow/discuss.mjs';
import {backupPapers,registeredRuns} from './workflow/vault.mjs';

const byId=id=>document.getElementById(id);
function element(tag,text,cls){
 const node=document.createElement(tag);
 if(text!=null)node.textContent=text;
 if(cls)node.className=cls;
 return node;
}
function action(text,click,cls){
 const btn=element('button',text,cls);btn.type='button';btn.onclick=click;return btn;
}
const scopeNames={reading_note:'阅读笔记',abstract_paraphrase:'摘要',method:'方法',evaluation:'评测'};
const statuses={accepted:'已验收',taken:'已接单',issued:'已派发',delivered:'已交付'};
const fields={question:'研究问题',rationale:'设计依据',support:'支持条件',oppose:'反证条件',uncertain:'待确定',expectations:'事前预期',expect:'预期',requirements:'验收要求',summary:'实测摘要',conclusion:'结论',interpretation:'岗位解读',assessmentLimit:'岗位对适用范围的解读',deliverables:'资源子单回报',limit:'适用范围',goal:'任务',from:'发单岗位',to:'接单岗位',status:'状态',reason:'依据',claim:'阅读结论',metric:'指标',unit:'单位',rows:'逐项数据',nextQuestion:'下一步',executionReceipt:'执行回执',finding:'观测',source:'来源',baseline:'基线',candidate:'候选',delta:'差量',outcome:'方向',round:'轮次',prediction:'预期',synthesis:'阅读分析',nextAction:'下一步',device:'设备',backend:'执行环境'};
function block(parent,label,value){
 if(value==null||value==='')return;
 parent.append(element('h4',label),element('p',String(value),'sheet-copy'));
}
function details(parent,label){
 const group=element('details');group.append(element('summary',label));parent.append(group);return group;
}
function raw(parent,data){
 const group=details(parent,'查看原始记录');
 group.addEventListener('toggle',()=>{if(group.open&&!group.querySelector('pre'))group.append(element('pre',JSON.stringify(data,null,2)));});
}
function showReadingNote(parent,note){
 block(parent,note.numericReview?'读者解读 · 待核':'阅读结论',note.claim);
 for(const row of note.numericReview?.comparisons||[]){
  block(parent,'同版原段复算',row.quote+'　候选减基线 '+Number(row.delta.toPrecision(8))+' '+(row.unit==='%'?'个百分点':row.unit)+
   (row.relativeChangePercent===null?'':'，以基线为分母 '+Number(row.relativeChangePercent.toPrecision(8))+'%'));
 }
 block(parent,'适用范围',note.limit);
 if(note.historicalDraft){
  const draft=details(parent,'查看当时的草稿');
  block(draft,'历史原话',note.historicalDraft.claim);
  block(draft,'原稿范围',note.historicalDraft.limit);
 }
}
function factRows(parent,rows){
 const keys=['id','baseline','candidate','delta','outcome'].filter(k=>rows.some(r=>r&&k in r));
 if(!keys.length)return false;
 const wrap=element('div',null,'sheet-table'),table=element('table'),head=table.createTHead().insertRow();
 for(const k of keys)head.append(element('th',fields[k]||'对象'));
 const body=table.createTBody();
 for(const row of rows){
  const tr=body.insertRow();
  for(const k of keys){const v=row[k];tr.insertCell().textContent=typeof v==='number'?String(Number(v.toPrecision(10))):({improved:'改善',worsened:'退步',unchanged:'持平'}[v]??v??'—');}
 }
 wrap.append(table);parent.append(wrap);return true;
}
function record(parent,data){
 if(data==null)return;
 if(typeof data!=='object'){parent.append(element('p',String(data),'sheet-copy'));return;}
 if(Array.isArray(data)&&data.length&&data.every(x=>x&&typeof x==='object')&&factRows(parent,data))return;
 if(data.id&&'baseline' in data&&'candidate' in data){factRows(parent,[data]);return;}
 if(data.protocol?.better)block(parent,'冻结指标',data.protocol.metric+' · '+(data.protocol.better==='higher'?'越高越好':'越低越好'));
 for(const [key,label] of Object.entries(fields)){
  const v=data[key];
  if(typeof v==='string'||typeof v==='number'){
   const assessment=data.assessmentSource?.fields.includes(key);
   const heading=assessment?(key==='interpretation'?'':label+' · ')+data.assessmentSource.label+'（'+data.assessmentSource.role+'）':
    key==='claim'&&data.measurementRef?'归档实测摘要':label;
   block(parent,heading,statuses[v]||pretty(v));
  }
  else if(key==='rows'&&Array.isArray(v)&&v.length)factRows(parent,v);
  else if(key==='deliverables'&&Array.isArray(v)&&v.length)block(parent,label,v.map(item=>item.key+' · '+item.question+' · '+(item.status==='measured'?'已测':'未测')+' · '+item.finding+(item.attempted?' 实际完成的其他内容：'+item.attempted.finding:'')).join('\n'));
  else if(Array.isArray(v)&&v.length&&(key==='expectations'||key==='requirements'))block(parent,label,v.map(row=>row.expect||row.question||row).join('\n'));
 }
 if(data.measurementRef)block(parent,'实测原件引用',data.measurementRef);
 for(const item of data.items||[]){
  const group=details(parent,item.question||item.key);
  block(group,'实测回报',item.finding);
  block(group,'原件引用',item.evidenceRefs?.join('、'));
  if(item.interpretation)block(group,item.assessmentSource?.label||'岗位解读 · 未核实',item.interpretation);
 }
 if(!parent.querySelector('.sheet-copy'))for(const [key,v] of Object.entries(data)){
  if(v!=null&&typeof v!=='object')block(parent,fields[key]||key,v);
 }
 raw(parent,data);
}
function sourceLink(parent,url,label){
 if(!url)return;
 try{const target=new URL(url,location.href);if(!['https:','http:'].includes(target.protocol))return;
 const a=element('a',label+' ↗','source-link');a.href=target.href;a.target='_blank';a.rel='noopener noreferrer';parent.append(a);}catch{}
}
function sourceIndex(p){
 const papers=new Map(),editions=new Map();
 for(const item of registeredRuns(p))editions.set(item.prefix+item.entry.id+'@'+item.entry.revision,item);
 function add(nodes,prefix){
  for(const node of nodes||[]){
   const base=prefix+node.id+'@'+node.revision,edition=editions.get(base);
   const source=edition?.run.database.orders.find(o=>o.id==='K1')?.sourceRefs?.find(s=>s.id===node.id);
   const original=source?.original;
   const pdf=source?.sourceKind==='PDF 原文文本'||node.scopes?.reading_note?.readingSourceKind==='PDF 原文文本'||Object.values(node.scopes||{}).some(s=>s.sourceKind==='PDF 原文文本');
   const identity=edition?.origin.run?JSON.stringify([edition.origin.run,edition.origin.id,edition.origin.revision]):base;
   papers.set(base,{node,base,original,pdf,identity});
  }
 }
 for(const [i,r] of (p.cp.readingRuns||[]).entries())add(r.database.knowledge,'L'+(i+1)+':');
 add(p.cp.database.knowledge,'');
 return papers;
}
function scopeName(key,scope){return scope?.heading||scopeNames[key]||key.replace(/^passage_0*/,'原文段落 ');}
function row(parent,title,sub,click,marker){
 const b=action('',click,'sheet-row');
 if(marker)b.append(element('span',marker,'row-symbol'));
 const body=element('span',null,'row-body');body.append(element('strong',title));
 if(sub)body.append(element('small',sub));
 b.append(body,element('span','›','row-arrow'));parent.append(b);
}
export function createInspector(){
 const panel=byId('inspector'),content=byId('records'),tabs=byId('sheetNav');
 const wide=matchMedia('(min-width:1200px)');
 let project,board,index,stack=[],opener,maintenance,renderActions;
 wide.addEventListener('change',()=>{if(panel.open)panel.close();});
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&panel.open&&wide.matches){event.preventDefault();panel.close();}
 });
 function context(p,b,check,actions){
  if(project?.id!==p?.id&&panel.open){opener?.classList.remove('inspecting');opener=null;panel.close();}
  project=p;board=b;maintenance=check;renderActions=actions;index=p?sourceIndex(p):new Map();
  if(panel.open)paint();
 }
 function open(view,trigger){
  if(!project)return;
  if(!panel.open||trigger){
   opener?.classList.remove('inspecting');opener=trigger||document.activeElement;opener?.classList.add('inspecting');stack=[];
  }
  if(!panel.open){if(wide.matches)panel.show();else panel.showModal();}
  stack.push(view);paint();content.focus({preventScroll:true});
 }
 function titleFor(ref){
  if(ref.startsWith('X:delegation/')){
   const item=project?.cp?.archivedEvidence?.[ref];
   return {title:item?.data?.title||'科研委托',sub:[pretty(item?.origin?.from),pretty(item?.origin?.role)].filter(Boolean).join(' → ')};
  }
  if(/^X:discussion\/Q[1-9]\d*$/.test(ref))return {title:'项目讨论 '+ref.split('/')[1],sub:'本项目的历史记录'};
  const [base,key]=ref.split('/'),hit=index.get(base);
  if(hit)return {title:hit.node.title,sub:key?scopeName(key,hit.node.scopes?.[key]):'论文条目'};
  if(ref.startsWith('X:investigation/')){
   const entry=project?.cp?.archivedEvidence?.[ref],origin=entry?.origin;
   return {title:entry?.data?.title||'调查引用的项目记录',
    sub:[origin?.turn,origin?.directionRevision?'方向第 '+origin.directionRevision+' 版':'',origin?.sourceRef].filter(Boolean).join(' · ')};
  }
  if(ref.startsWith('X:attempt/')){
   const origin=project?.cp?.archivedEvidence?.[ref]?.origin;
   if(origin)return {title:'实测工单 '+origin.resource,sub:origin.status+' · '+origin.sourceRef+' · 项目 '+origin.projectId};
  }
  if(ref.startsWith('X:library/')||ref.startsWith('X:read/')){
   const item=project?.cp?.archivedEvidence?.[ref];
   return {title:item?.data?.title||'论文原段',sub:item?.data?.heading||item?.origin?.scope||'固定版本'};
  }
  const short=ref.startsWith('X:')?ref.split('/').slice(2).join('/'):ref;
  const names={'observation/rows':'逐项原表','observation/metrics':'测量汇总',executionReceipt:'执行设备与时间',requirements:'验收要求',report:'岗位回报'};
  const [id,...rest]=short.split('/');
  return {title:names[rest.join('/')]||(rest.includes('rows')?'配对数据 · '+rest.at(-1):/^E\d+$/.test(id)?'归档实验 '+id:'研究记录 '+id),sub:short};
 }
 function paperLinks(container,hit,page){
  const hash=hit?.original;
  if(hosted&&/^[a-f0-9]{64}$/.test(hash||''))sourceLink(container,'/originals/'+hash+'.pdf'+(page?'#page='+page:''),page?'查看 PDF 第 '+page+' 页':'查看已存 PDF');
  if(hit?.originalNotice)container.append(element('p',hit.originalNotice,'sheet-copy'));
  else if(hosted&&hit?.pdf&&!/^[a-f0-9]{64}$/.test(hash||''))container.append(element('p','此版本缺少可核对的 PDF 原件指纹，可回读已保存的转录。','sheet-copy'));
  if(/^https?:\/\//i.test(hit?.node?.source||''))sourceLink(container,hit.node.source,'论文来源');
 }
 function sourcePage(view){
  const meta=titleFor(view.ref),[base,key]=view.ref.split('/'),hit=index.get(base);
  content.append(element('p',meta.sub,'sheet-kicker'),element('h3',meta.title));
  try{
   const {data,kind}=readResearchDetail(project.cp,view.ref);
   if(kind==='delegation'){
    content.append(element('p',data.summary||'尚未收到回执。','sheet-copy'));
    for(const ref of data.evidenceRefs||[]){const meta=titleFor(ref);row(content,meta.title,meta.sub,()=>open({kind:'source',ref}));}
   }else if((hit&&key||kind==='scope')&&data.body!=null){
    paperLinks(content,hit||{original:data.original,originalNotice:data.originalNotice,pdf:data.sourceKind==='PDF 原文文本',node:{source:data.source}},/第\s*(\d+)\s*页/.exec(meta.sub)?.[1]);
    const excerpt=element('div',null,'excerpt');
    if(typeof data.body==='string')excerpt.append(element('p',data.body.replace(/^# PDF 第 \d+ 页\s*/,'')));
    else showReadingNote(excerpt,data.body);
    content.append(excerpt);
    raw(content,data);
   }else if(kind==='reading_note'){showReadingNote(content,data);raw(content,data);}
   else{const body=element('div');content.append(body);record(body,data);}
  }catch{content.append(element('p','当前备份缺少这份原始记录。','sheet-copy'));}
  const code=element('code',view.ref,'ref-id');content.append(code);
 }
 function paper(view){
  const hit=index.get(view.base);if(!hit)return;
  const n=hit.node;
  content.append(element('h3',n.title),element('p',n.coverage,'sheet-copy'));
  paperLinks(content,hit);
  if(n.claim||n.scopes?.reading_note){
   const ref=n.scopes?.reading_note?hit.base+'/reading_note':hit.base;
   const {data}=readResearchDetail(project.cp,ref);
   showReadingNote(content,data.body||data);
  }
  const entries=Object.entries(n.scopes||{});let passages;
  for(const [key,s] of entries){
   const isPassage=key.startsWith('passage_');
   if(isPassage&&!passages)passages=details(content,'原文分段 · '+entries.filter(([k])=>k.startsWith('passage_')).length);
   row(isPassage?passages:content,scopeName(key,s),isPassage?'段落 '+Number(key.slice(8)):null,()=>open({kind:'source',ref:hit.base+'/'+key}));
  }
 }
 function library(){
  const seen=new Set();
  for(const hit of index.values()){
   if(seen.has(hit.identity))continue;seen.add(hit.identity);
   row(content,hit.node.title,hit.node.coverage,()=>open({kind:'paper',base:hit.base}),'▤');
  }
  for(const p of project.papers)if(![...index.values()].some(h=>h.node.id===p.id))content.append(element('p',p.title+' · 等待阅读','sheet-copy'));
  if(!content.children.length)content.append(element('p','本会话还没有论文。','sheet-copy'));
 }
 async function backupScope(){
  const section=element('section');content.append(section);
  section.append(element('p','正在核对备份内容…','sheet-copy'));
  try{
   const scope=hosted?await request('backup-scope?id='+encodeURIComponent(project.id)):backupPapers(project,{includePdf:false});
   if(!section.isConnected)return;
   section.replaceChildren(element('h3',scope.format+' 项目备份'),element('p',hosted?'包含本项目的对话、工单、已保存的阅读证据和下列已核对的 PDF。':'保存本项目的对话、工单与阅读文本。JSON 无独立 PDF 文件。','sheet-copy'));
   if(hosted)section.append(element('p','恢复后会建立独立项目，可回看记录与已备份的 PDF。聊天图片和实验产物的原文件需另存，运行环境需重新建立。进行中的任务由原工作台管理。','sheet-copy'));
   function list(title,rows){
    if(!rows.length)return;
    section.append(element('h4',title));
    const ul=element('ul');for(const name of rows)ul.append(element('li',name));section.append(ul);
   }
   const files=scope.files.filter(f=>!f.problem);
   if(hosted&&!files.length)section.append(element('p','本次可随包导出的 PDF 为 0 份。','sheet-copy'));
   list('随 ZIP 导出的 PDF',files.map(f=>f.title+' · '+f.hash.slice(0,12)));
   list('原件异常，当前 ZIP 无法完整导出',scope.files.filter(f=>f.problem).map(f=>f.title+' · '+f.problem));
   list('只保存材料记录与转录',scope.texts);
   list('只保存已回读的证据片段',scope.snippets.map(s=>s.title));
  }catch(error){section.replaceChildren(element('p',error.message,'sheet-copy'));}
 }
 function experiments(){
  if(board.director.reading?.synthesis)row(content,'阅读分析',null,()=>open({kind:'note',title:'阅读分析',data:{synthesis:board.director.reading.synthesis}}));
  for(const p of board.plans.slice().reverse())row(content,'实验方案 '+p.ref,p.question,()=>open({kind:'note',title:'实验方案 '+p.ref,data:p}));
  for(const o of board.orders){
   row(content,o.id+' · '+pretty(o.to),statuses[o.status]||o.status,()=>open({kind:'source',ref:o.id}));
   if(o.observationRef)row(content,'逐项观测',o.id,()=>open({kind:'source',ref:o.observationRef}));
   if(o.deviceRef)row(content,'执行设备与时间',o.id,()=>open({kind:'source',ref:o.deviceRef}));
  }
  for(const e of board.experiments)row(content,'归档实验 '+e.id,e.summary,()=>open({kind:'source',ref:e.id}));
  if(board.director.review)row(content,'科研验收',board.director.review.conclusion,()=>open({kind:'note',title:'科研验收',data:board.director.review}));
  if(board.next)row(content,'下一轮方向',board.next.question,()=>open({kind:'note',title:'下一轮方向',data:board.next}));
  if(!content.children.length)content.append(element('p','本会话尚未形成实验方案。','sheet-copy'));
 }
 function activity(turn){
  const events=progressEntries(turn.activity);
  if(events.length){
   const steps=element('ol',null,'activity-list');
   for(const event of events)steps.append(element('li',event.text));
   content.append(element('h4','本轮进展'),steps);
  }
  if(turn.toolLog?.length){
   const list=element('ol',null,'activity-list');
   for(const step of turn.toolLog)list.append(element('li',toolLabel(step)));
   if(events.length)details(content,'查看工具记录').append(list);
   else content.append(element('h4','执行步骤'),list);
  }
  if(turn.cited?.length)content.append(element('h4','本轮引用'));
  for(const [i,ref] of (turn.cited||[]).entries()){
   const m=titleFor(ref);row(content,m.title,m.sub,()=>open({kind:'source',ref}),String(i+1));
  }
 }
 function projectActivity(){
  for(const [i,t] of (project.cp.discussionLog||[]).entries()){
   if(t.cited?.length||t.toolLog?.length||progressEntries(t.activity).length)row(content,'第 '+(i+1)+' 轮讨论',t.question,()=>open({kind:'turn',turn:t}));
  }
  const interrupted=board.events.filter(event=>event.type==='order.interrupted');
  if(interrupted.length){
   const group=details(content,'历史工单中断');
   for(const event of interrupted)row(group,event.entityRef+' · '+pretty(event.actor),event.time,()=>open({kind:'source',ref:event.entityRef}));
  }
  if(project.hostSessions&&Object.keys(project.hostSessions).length){
   const group=details(content,'岗位与交接');for(const [role,id] of Object.entries(project.hostSessions))block(group,pretty(role),id);
  }
  if(maintenance)content.append(action('请维护主管检查',()=>{panel.close();maintenance();},'quiet-action'));
  if(!content.children.length)content.append(element('p','还没有执行记录。','sheet-copy'));
 }
 function paint(){
  const view=stack.at(-1)||{kind:'library'},sections={library:'论文',experiments:'方案与工单',activity:'研究过程'};
  byId('sheetBack').hidden=stack.length<2;byId('inspectorTitle').textContent=sections[view.kind]?'研究手记':({backup:'备份范围',paper:'论文条目',source:'引用原件',turn:'本轮研究过程',note:view.title}[view.kind]);
  tabs.replaceChildren();tabs.hidden=!sections[view.kind];
  if(!tabs.hidden)for(const [key,label] of Object.entries(sections)){
   const btn=action(label,()=>{stack=[{kind:key}];paint();tabs.querySelector('[aria-current]')?.focus();});
   if(key===view.kind)btn.setAttribute('aria-current','page');tabs.append(btn);
  }
  content.replaceChildren();
  if(view.kind==='library'||view.kind==='experiments')renderActions?.(content,view.kind);
  if(view.kind==='library')library();
  if(view.kind==='experiments')experiments();
  if(view.kind==='activity')projectActivity();
  if(view.kind==='turn')activity(view.turn);
  if(view.kind==='backup')void backupScope();
  if(view.kind==='paper')paper(view);
  if(view.kind==='source')sourcePage(view);
  if(view.kind==='note')record(content,view.data);
  content.scrollTop=0;
 }
 byId('sheetClose').onclick=()=>panel.close();
 byId('sheetBack').onclick=()=>{stack.pop();paint();content.focus();};
 panel.addEventListener('click',e=>{if(e.target===panel){const r=panel.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)panel.close();}});
 panel.addEventListener('close',()=>{opener?.classList.remove('inspecting');if(opener?.isConnected)opener.focus({preventScroll:true});stack=[];});
 return {context,open,titleFor};
}
