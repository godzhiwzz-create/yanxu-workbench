import Fuse from 'fuse.js';


const names={reading_note:'精读笔记',method:'方法',evaluation:'评测',abstract_paraphrase:'摘要摘录'};
function el(tag,text,cls){
 const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;
}
function button(text,click,cls){
 const n=el('button',text,cls);n.type='button';n.onclick=click;return n;
}
function link(label,url){
 try{const dest=new URL(url,location.href);if(!url)return null;if(!['http:','https:'].includes(dest.protocol))return null;
 const a=el('a',label+' ↗','vault-link');a.href=dest.href;a.target='_blank';a.rel='noopener noreferrer';return a;}catch{return null;}
}
function safeText(value){
 if(value==null)return '';
 if(typeof value==='string')return value;
 if(typeof value==='object')return Object.values(value).map(safeText).filter(Boolean).join('\n');
 return String(value);
}
function numericStatus(parent,review){
 parent.append(el('strong','读者解读 · 待核','vault-muted'));
 for(const row of review?.comparisons||[]){
  const f=x=>String(Number(x.toPrecision(8))),signed=x=>(x>0?'+':'')+f(x);
  const diffUnit=row.unit==='%'?'个百分点':row.unit;
  const p=el('p','原段数值复算　基线 '+f(row.baseline)+' '+row.unit+'，候选 '+f(row.candidate)+' '+row.unit+
   '。候选减基线 '+signed(row.delta)+' '+diffUnit+'。'+(row.relativeChangePercent===null?'未计算相对变化。':'以基线为分母 '+signed(row.relativeChangePercent)+'%。'));
  const source=el('details');source.append(el('summary','核对原句 · '+row.key),el('blockquote',row.quote));
  parent.append(p,source);
 }
}
function section(parent,title){
 const s=el('section',null,'vault-section');s.append(el('h3',title));parent.append(s);return s;
}
function actionRow(title,sub,open){
 const btn=button('',open,'vault-row');btn.append(el('strong',title));if(sub)btn.append(el('small',sub));return btn;
}
function scopeLabel(s){return s.heading||names[s.key]||s.key.replace(/^passage_0*/,'原文段落 ');}
// The current session's queue can exist before the shared catalog has a single entry.
function queueView(panel){
 const summary=el('summary'),title=el('strong'),stage=el('span');
 const body=el('div'),detail=el('p'),counts=el('small'),items=el('ol');
 title.setAttribute('role','status');
 summary.append(title,stage);body.append(detail,counts,items);panel.append(summary,body);
 let previous;
 return function setQueue(queue){
  const next=JSON.stringify(queue);
  if(next===previous)return;
  previous=next;panel.hidden=!queue;
  if(!queue){
   panel.open=false;items.replaceChildren();
   title.textContent=stage.textContent=detail.textContent=counts.textContent='';
   return;
  }
  const scroll=body.scrollTop;
  panel.dataset.state=queue.state;
  title.textContent='本会话 · '+queue.title;
  stage.textContent=detail.textContent=queue.detail||'';
  counts.textContent='全文入库 '+queue.full+' 篇 · 仅摘要 '+queue.abstract+' 篇 · 未入库 '+queue.pending+' 篇';
  items.replaceChildren(...queue.rows.map(row=>{
   const item=el('li'),paper=el('div');
   const active=queue.state==='running'&&row.active;
   const status=row.status==='full'?'全文已入库':active?(row.status==='abstract'?'正在补全文':'处理中'):row.status==='abstract'?'仅摘要入库':
    row.error?'未入库':queue.state==='running'&&row.queued?'排队中':'待入库';
   if(active)item.setAttribute('aria-current','step');
   paper.append(el('span',row.title),el('small',status));item.append(paper);
   if(row.error&&!active)item.append(el('p',row.error,'vault-muted'));
   return item;
  }));
  body.scrollTop=scroll;
 };
}
export function mountKnowledgeUI(root,{source,onOpenProject,onSelect,hrefFor,storageKey}){
 const shadow=root.shadowRoot||root.attachShadow({mode:'open'});
 shadow.innerHTML=`<link rel="stylesheet" href=""><div class="vault-layout">
 <details class="vault-queue" hidden></details>
 <section class="library"><aside><header>目录 <span id="vaultCount"></span><button id="refreshVault" type="button" aria-label="刷新知识库目录">刷新</button><button id="resume" type="button">返回阅读</button></header><input type="search" id="vaultSearch" aria-label="搜索标题或标签" placeholder="搜索标题或标签"><nav id="vaultList" aria-label="文献目录"></nav></aside><main id="vaultScroll"><button id="vaultBrowse" type="button">文献目录</button><article id="vaultPage" aria-live="polite"></article></main></section></div>`;
 shadow.querySelector('link').href=new URL('./knowledge-ui.css',import.meta.url).href;
 const queuePanel=shadow.querySelector('.vault-queue'),updateQueue=queueView(queuePanel);
 let running=false;
 function setQueue(queue){
  updateQueue(queue);
  const next=queue?.state==='running';
  if(next===running)return;
  running=next;
  if(fuse&&!current&&!rows.length)list();
 }
 function revealQueue(){
  if(queuePanel.hidden)return;
  queuePanel.open=true;
  queuePanel.querySelector('summary').focus({preventScroll:true});
 }
 const $=id=>shadow.getElementById(id);
 const index=$('vaultList'),page=$('vaultPage'),search=$('vaultSearch'),pane=$('vaultScroll');
 let rows=[],fuse,current='',epoch=0,onlySaved=false;
 const savedKey=storageKey;
 const onProject=onOpenProject;
 function choose(ref,view={}){if(onSelect)onSelect(ref,view);else void show(ref,view);}
 function internal(label,ref,view={}){
  if(!hrefFor)return button(label,()=>choose(ref,view),'wiki-link');
  const a=el('a',label,'wiki-link');a.href=hrefFor(ref,view);
  a.onclick=e=>{if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey){e.preventDefault();choose(ref,view);}};
  return a;
 }
 function crumb(last){
  const nav=el('nav',null,'wiki-crumb');nav.setAttribute('aria-label','条目路径');
  nav.append(internal('知识库首页',null),el('span',' / '+last));return nav;
 }
 function wikiText(text){
  const out=el('p',null,'vault-prose');let pos=0;
  for(const m of text.matchAll(/\[\[([^|\]\n]+)(?:\|([^\]\n]+))?\]\]/g)){
   out.append(text.slice(pos,m.index));
   const exact=rows.find(r=>r.ref===m[1]),byTitle=rows.filter(r=>r.title===m[1]);
   const dest=exact||(byTitle.length===1?byTitle[0]:null);
   out.append(dest?internal(m[2]||dest.title,dest.ref):m[0]);pos=m.index+m[0].length;
  }
  out.append(text.slice(pos));return out;
 }
 function entryList(parent,entries){
  const ul=el('ul',null,'wiki-entries');for(const r of entries){const li=el('li');li.append(internal(r.title,r.ref));ul.append(li);}parent.append(ul);
 }
 function directory(topic,catalog){
  page.replaceChildren();
  if(topic)page.append(crumb('主题索引'));
  page.append(el('h1',topic||'知识库'));
  const entries=topic?catalog.filter(r=>r.tags?.includes(topic)):catalog;
  if(!topic){
   const topics=[...new Set(catalog.flatMap(r=>r.tags||[]))].sort((a,b)=>a.localeCompare(b,'zh'));
   if(topics.length){const area=section(page,'主题索引'),nav=el('div',null,'wiki-topics');
    for(const t of topics)nav.append(internal(t,null,{topic:t}));area.append(nav);}
  }
  const query=search.value.trim();
  const area=section(page,query?'搜索结果 · '+entries.length:topic?'主题下的条目':onlySaved?'已收藏条目':'全部条目');
  if(entries.length)entryList(area,entries);
  else if(!query&&!onlySaved&&!topic&&running)area.append(el('p','论文正在后台处理，完成登记后会逐篇显示在这里。'),button('查看精读队列',revealQueue,'wiki-link'));
  else area.append(el('p',query?'没有匹配的论文。':onlySaved?'没有符合条件的收藏条目。':'暂无已登记条目。'));
 }
 let currentTopic=null;
 let saved=new Set();
 try{if(savedKey)saved=new Set(JSON.parse(localStorage.getItem(savedKey)||'[]'));}catch{}
 const filters=el('div',null,'vault-filters');
 for(const [label,value] of [['全部论文',false],['已收藏',true]]){
  const b=button(label,()=>{onlySaved=value;list();});
  b.dataset.saved=String(value);filters.append(b);
 }
 search.after(filters);
 const notice=el('small',null,'vault-muted');
 notice.setAttribute('role','status');filters.after(notice);
 function showDirectory(show){
  shadow.querySelector('.library').classList.toggle('browse',show);
  if(show)search.focus({preventScroll:true});
 }
 function list(){
  const q=search.value.trim();
  const results=q&&fuse?fuse.search(q).map(r=>r.item):rows;
  const visible=results.filter(r=>(!onlySaved||saved.has(r.ref))&&(!currentTopic||r.tags?.includes(currentTopic)));
  $('vaultCount').textContent=q||onlySaved||currentTopic?visible.length+' / '+rows.length:String(rows.length);
  if(!current)directory(currentTopic,visible);
  for(const b of filters.children)b.setAttribute('aria-pressed',String(b.dataset.saved===String(onlySaved)));
  index.replaceChildren();
  for(const r of visible){
   const btn=actionRow(r.title,r.tags?.slice(0,2).join(' · '),()=>{
    showDirectory(false);if(current!==r.ref)choose(r.ref);
   });
   if(current===r.ref)btn.setAttribute('aria-current','page');
   index.append(btn);
  }
  if(!visible.length)index.append(el('p',q?'没有匹配的论文。':onlySaved?'还没有收藏论文。':running&&!rows.length?'等待论文登记，目录会自动更新。':'暂无已入库论文。','vault-muted'));
 }
 function links(area,n){
  if(n.pdfUrl){
   const a=link('PDF 原文',n.pdfUrl);if(a)area.append(a);
  }else if(n.originalNotice)area.append(el('p',n.originalNotice,'vault-muted'));
  if(/^https?:\/\//i.test(n.source||'')){
   const a=link('出版或预印本来源',n.source);if(a)area.append(a);
  }
 }
 function pdfPage(n,label){
  const page=/^PDF 第 (\d+) 页$/.exec(label)?.[1];
  if(!page||!n.pdfUrl)return null;
  const a=link('打开原 PDF 第 '+page+' 页',n.pdfUrl);
  if(a)a.hash='page='+page+'&view=FitH';
  return a;
 }
 function showCitation(box,n,key,range){
  const heading=range.heading||n.scopes.find(s=>s.key===key)?.heading||key;
  box.replaceChildren(el('strong',heading));
  const location=range.anchor||range.coverage;
  if(location)box.append(el('small',location));
  box.append(el('p',safeText(range.body)));
  const original=pdfPage(n,heading);
  if(original)box.append(original);
 }
 function excerpts(area,n){
  const scopes=n.scopes.filter(s=>s.key!=='reading_note');
  const s=section(area,'原文与摘录');

  if(!scopes.length){s.append(el('p','该版本尚未登记原文分段。','vault-muted'));return;}
  const groups=new Map();
  for(const entry of scopes){
   const key=scopeLabel(entry);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(entry);
  }
  const select=el('select');select.setAttribute('aria-label','选择页码或摘录');
  for(const [label,entries] of groups){const opt=el('option',label+(entries.length>1?' · '+entries.length+' 段':''));opt.value=label;select.append(opt);}
  const quote=el('div',null,'vault-excerpts');
  const browse=el('details',null,'vault-scope-picker');browse.append(el('summary','浏览 '+scopes.length+' 个原文与摘录条目'),select,quote);s.append(browse);
  let version=0;
  async function read(){
   const job=++version;quote.textContent='正在读取…';
   try{
    const parts=await Promise.all(groups.get(select.value).map(x=>source.scope(n.ref,x.key)));
    if(job!==version||!quote.isConnected)return;
    quote.replaceChildren();
    for(const part of parts){const a=el('article');if(part.anchor)a.append(el('small',part.anchor));a.append(el('p',safeText(part.body)));quote.append(a);}
    const pageLink=pdfPage(n,select.value);
    if(pageLink){
     const original=el('details',null,'vault-original');
     original.append(el('summary','在此对照 '+select.value));
     original.ontoggle=()=>{
      if(!original.open){original.querySelector('iframe')?.remove();return;}
      if(original.querySelector('iframe'))return;
      const frame=el('iframe');frame.title=n.title+' · '+select.value;frame.src=pageLink.href;original.append(frame);
     };
     quote.prepend(original,pageLink);
    }
   }catch{if(job===version)quote.textContent='读取失败，请重新选择或再展开一次。';}
  }
  select.onchange=read;browse.ontoggle=()=>{if(browse.open)void read();};
  const referenced=new Set(n.uses.flatMap(u=>u.turns.flatMap(t=>t.scopes||[])));
  const labels=[...groups].filter(([,entries])=>entries.some(entry=>referenced.has(entry.key)));
  if(labels.length){
   const cited=el('div',null,'vault-cited');cited.append(el('h4','讨论引用过的段落'));
   for(const [label] of labels)cited.append(button(label,()=>{
    select.value=label;
    if(browse.open)void read();else browse.open=true;
    select.focus({preventScroll:true});browse.scrollIntoView({block:'nearest'});
   }));
   s.insertBefore(cited,browse);
  }
 }
 function relationMap(area,n){
  if(!n.experiments.some(exp=>exp.related?.length))return;
  const tree=el('details',null,'vault-tree');tree.append(el('summary','局部关系图'));
  const root=el('div',null,'vault-root');root.append(el('strong',n.title));
  for(const exp of n.experiments.filter(e=>e.related?.length)){
   const branch=el('div',null,'vault-branch');
   const label=experimentLabel(exp);
   branch.append(onProject&&exp.projectId?button(label,()=>onProject(exp.projectId,experimentTarget(exp))):el('strong',label));
   const peers=el('div',null,'vault-branch');peers.append(el('small','同一实验引用的论文'));
   for(const other of exp.related)peers.append(button(other.title,()=>{choose(other.ref);}));
   branch.append(peers);root.append(branch);
  }
  tree.append(root);area.append(tree);
 }
 function experimentLabel(exp){
  if(!exp.jobId)return '实验 '+exp.experiment;
  const status={failed:'执行失败',interrupted:'执行中断',stopped:'已停止'}[exp.status]||
   {accepted:'已验收',needs_work:'待补测',reported:'待验收',unreviewed:'未验收'}[exp.review]||'已结束';
  return '本机实验 · 第 '+exp.attempt+' 次 · '+status;
 }
 function experimentTarget(exp){
  return exp.jobId?{jobId:exp.jobId,attempt:exp.attempt}:{experiment:exp.experiment};
 }
 function references(parent,n){
  const s=section(parent,'反向链接');relationMap(s,n);
  if(!n.uses.length&&!n.experiments.length){s.append(el('p','还没有记录关联到这份读本。','vault-muted'));return;}
  if(n.experiments.length){
   s.append(el('h4','关联实验'));
   for(const exp of n.experiments){
    const d=el('details',null,'vault-backlink');d.append(el('summary',experimentLabel(exp)+(exp.jobId?'':' · '+(exp.order||'归档记录'))),el('p',exp.question||exp.project),el('p',exp.conclusion||exp.reason||''));
    if(exp.limit)d.append(el('small',exp.limit));
    if(exp.correction?.text)d.append(el('p',exp.observationRef+' 勘误 · '+exp.correction.text));
    if(onProject&&exp.projectId)d.append(button('查看归档实验 →',()=>onProject(exp.projectId,experimentTarget(exp)),'vault-link'));
    s.append(d);
   }
  }
  if(n.uses.length)s.append(el('h4','使用这份读本的会话'));
  for(const u of n.uses){
   const d=el('details',null,'vault-backlink');d.append(el('summary',u.title));
   if(onProject)for(const turn of u.turns)d.append(actionRow('第 '+(turn.index+1)+' 轮 · 引用了原件',turn.question,()=>onProject(u.id,{turn:turn.index})));
   if(onProject)d.append(button('打开会话 →',()=>onProject(u.id,{}),'vault-link'));s.append(d);
  }
 }
 function readerSection(parent,n){
  const s=section(parent,'研究者笔记');
  const markdown=async text=>{
   const {answerElement}=await import(new URL('./markdown.js',import.meta.url).href);
   return answerElement(text);
  };
  const article=n.article||(n.humanAnnotations||[]).find(row=>row.kind==='knowledge-reader-article');
  if(article){
   const item=el('details',null,'reader-details'),summary=el('summary',article.title);
   item.append(summary,el('small',(article.author||'知识主管')+' · '+article.coverage));s.append(item);
   item.ontoggle=async()=>{
    if(!item.open||item.children.length>2)return;
    const box=el('div'),excerpt=el('div',null,'vault-limit');item.append(box);
    try{
     const {answerElement}=await import(new URL('./markdown.js',import.meta.url).href);
     numericStatus(box,article.numericReview);
     const body=article.body.replace(/\[\[([^\]\n]+)\]\]/g,'[$1]');
     let latest=0;
     box.append(answerElement(body,article.refs,async key=>{
      const ticket=++latest;excerpt.textContent='读取证据…';
      try{const range=await source.scope(n.ref,key);if(ticket!==latest)return;
       showCitation(excerpt,n,key,range);excerpt.scrollIntoView({block:'nearest'});
      }catch(error){if(ticket===latest)excerpt.textContent=error.message;}
     },key=>key),excerpt);
    }catch(error){box.textContent=error.message;}
   };
  }
  const files=el('details',null,'reader-details'),label=el('summary','研究者自行挂载的稿件');
  files.append(label);s.append(files);
  let initialized=false;
  files.ontoggle=()=>{
   if(!files.open||initialized)return;initialized=true;
   const choices=(n.uses||[]).filter(use=>!use.citationOnly),select=el('select'),list=el('div'),status=el('p',null,'vault-muted');
   status.setAttribute('role','status');
   if(choices.length>1&&source.readerNotes){
    const caption=el('label','所属项目 ');caption.append(select);files.append(caption);
   }
   for(const p of choices){const opt=el('option',p.title);opt.value=p.id;select.append(opt);}
   const input=el('input');input.type='file';input.accept='.md,.markdown,text/markdown';
   if(source.attachReaderNote&&choices.length){
    const caption=el('label','挂载 Markdown 稿件 ');caption.append(input);files.append(caption);
   }
   files.append(status,list);
   let pending=0;
   async function refresh(){
    const ticket=++pending;list.replaceChildren();status.textContent='读取中…';
    try{
     const records=source.readerNotes&&choices.length?await source.readerNotes(n,select.value):n.humanAnnotations||[];
     if(ticket!==pending)return;
     for(const row of records){
      if(row?.kind==='knowledge-reader-article'||typeof row?.body!=='string')continue;
      const item=el('details',null,'reader-details');item.append(el('summary',row.title||'读者笔记'));list.append(item);
      item.ontoggle=async()=>{if(!item.open||item.children.length>1)return;
       try{const body=await markdown(row.body);if(item.children.length===1)item.append(body);}
       catch(error){status.textContent=error.message;}
      };
     }
     status.textContent=list.children.length?'':'暂无读者稿件。';
    }catch(error){if(ticket===pending)status.textContent=error.message;}
   }
   select.onchange=refresh;
   input.onchange=async()=>{
    const file=input.files[0];if(!file)return;input.disabled=select.disabled=true;
    try{
     if(file.size>1048576||!/[.](md|markdown)$/i.test(file.name))throw Error('请选择 1 MiB 以内的 Markdown 稿件。');
     const body=await file.text();if(!body.trim())throw Error('稿件内容为空。');
     await source.attachReaderNote(n,select.value,{title:file.name,body});await refresh();
    }catch(error){status.textContent=error.message;}
    finally{input.value='';input.disabled=select.disabled=false;}
   };
   void refresh();
  };
 }
 function note(n,anchor){
  page.replaceChildren();const sheet=el('article',null,'vault-note');page.append(sheet);
  const header=el('header',null,'paper-head'),intro=el('div',null,'paper-intro');
  const abstractOnly=n.scopes.some(x=>x.key==='abstract_paraphrase')&&!n.scopes.some(x=>x.key.startsWith('passage_'))&&/摘要/.test(n.coverage||'');
  const kind=abstractOnly?'摘要笔记':/初读/.test(n.limit||'')?'初读笔记':'阅读笔记';
  const meta=el('div',null,'paper-meta');meta.append(el('span',kind),el('code',n.id));
  if(/^[a-f0-9]{64}$/.test(n.ref))meta.append(el('small','共享版号 '+n.ref.slice(0,8)));
  else if(n.origin?.revision)meta.append(el('small','登记版本 '+n.origin.revision));
  intro.append(meta,el('h1',n.title));
  const tags=el('div',null,'vault-tags');
  for(const tag of n.tags||[])tags.append(internal(tag,null,{topic:tag}));
  if(tags.childNodes.length)intro.append(tags);
  const tools=el('div',null,'paper-tools'),star=button('',()=>{
   if(saved.has(n.ref))saved.delete(n.ref);else saved.add(n.ref);
   try{if(savedKey)localStorage.setItem(savedKey,JSON.stringify([...saved]));}catch{}
   updateStar();list();
  });
  function updateStar(){star.textContent=saved.has(n.ref)?'★ 已收藏':'☆ 收藏';star.setAttribute('aria-pressed',String(saved.has(n.ref)));}
  updateStar();links(tools,n);tools.append(star);intro.append(tools);
  header.append(crumb('文献条目'),intro);sheet.append(header);
  const toc=el('nav',null,'wiki-toc');toc.setAttribute('aria-label','本页目录');toc.append(el('strong','本页目录'));
  const notes=el('div'),sources=el('div'),relations=el('div'),human=el('div');
  const chapters={reading:notes,evidence:sources,links:relations,human};
  for(const [key,label] of [['reading','阅读笔记'],...(n.questionUnits?.length?[['questions','按问题查知识']]:[]),['evidence','原文证据'],['links','链接与引用'],['human','研究者笔记']]){
   toc.append(internal(label,n.ref,{section:key}));
  }
  sheet.append(toc,notes,sources,relations,human);readerSection(human,n);
  const read=section(notes,'阅读笔记');
  if(n.supersededBy)read.append(el('p','正在查看历史版本。'),internal('查看后续勘误版',n.supersededBy));
  numericStatus(read,n.numericReview);
  read.append(wikiText(n.claim||'该版本尚无阅读结论。'));
  if(n.limit){const bound=el('div',null,'vault-limit');bound.append(el('h4','证据边界'),el('p',n.limit));read.append(bound);}
  if(n.questionUnits?.length){
   const area=section(notes,'按问题查知识');chapters.questions=area;
   for(const unit of n.questionUnits){
    const item=el('details',null,'reader-details');
    item.append(el('summary',unit.question));
    numericStatus(item,unit.numericReview);
    for(const [key,label] of [['authorClaim','笔记转述的作者报告'],['conditions','适用条件'],['interpretation','阅读解读'],['limit','证据边界']]){
     item.append(el('h4',label),el('p',unit[key]));
    }
    const quote=el('div',null,'vault-excerpts');let ticket=0;
    for(const key of unit.refs){
     const range=n.scopes.find(s=>s.key===key);
     item.append(button((range?scopeLabel(range):key)+' · '+key,async()=>{
      const current=++ticket;quote.textContent='读取中…';
      try{const value=await source.scope(n.ref,key);
       if(ticket===current)showCitation(quote,n,key,value);
      }catch(error){if(ticket===current)quote.textContent=error.message;}
     },'vault-link'));
    }
    item.append(quote);area.append(item);
   }
  }
  const pages=n.scopes.filter(x=>x.key.startsWith('passage_')),grouped=new Map();
  const cited=new Set(n.uses.flatMap(u=>u.turns.flatMap(t=>t.scopes||[])));
  for(const entry of pages){const name=scopeLabel(entry);grouped.set(name,(grouped.get(name)||false)||cited.has(entry.key));}
  const scan=section(notes,grouped.size?'原文索引':'材料来源');scan.classList.add('page-index');
  scan.append(el('p',n.coverage||'未登记阅读范围','vault-muted'));
  excerpts(sources,n);
  if(grouped.size){
   const grid=el('div',null,'page-grid');scan.append(grid);
   for(const [name,isCited] of grouped){
    const num=/PDF 第 (\d+) 页/.exec(name);
    const b=button(num?num[1]:name,()=>{const picker=sources.querySelector('details'),sel=sources.querySelector('select');sel.value=name;
     if(picker.open)sel.dispatchEvent(new Event('change'));else picker.open=true;picker.scrollIntoView({block:'start'});sel.focus({preventScroll:true});});
    b.title=name+(isCited?' · 讨论已引用':'');b.setAttribute('aria-label',b.title);
    if(isCited)b.className='is-cited';grid.append(b);
   }
   if([...grouped.values()].some(Boolean))scan.append(el('small','着色页曾被讨论引用','grid-key'));
  }
  if(n.correction?.reason){
   if(n.correction.pendingArticle)scan.append(el('p','前版精读稿待复核'));
   for(const q of n.correction.pendingQuestions||[])scan.append(el('p','待复核 · '+q));
   scan.append(el('p','勘误 · '+n.correction.reason),internal('查看前版的问题单元和精读稿',n.correction.previous));
  }
  const peers=new Map();for(const exp of n.experiments)for(const peer of exp.related||[])peers.set(peer.ref,peer);
  if(peers.size)entryList(section(relations,'同一实验引用的条目'),[...peers.values()]);
  const inbound=rows.filter(r=>r.links?.includes(n.ref));
  if(inbound.length)entryList(section(relations,'链接到本条目的笔记'),inbound);
  references(relations,n);

  if(Object.hasOwn(chapters,anchor))chapters[anchor].scrollIntoView({block:'start'});
 }
 function installCatalog(found){
  const next=new Fuse(found,{keys:['title','tags','id'],threshold:.32,ignoreLocation:true});
  rows=found;fuse=next;
 }
 // Refresh the index independently of the reader. Never close an expanded
 // evidence section or reset the page when background registration finishes.
 let refreshing=false;
 async function refreshCatalog(manual=false){
  if(refreshing||!fuse&&!manual)return;
  const token=epoch;
  refreshing=true;$('refreshVault').disabled=true;
  if(manual)notice.textContent='正在刷新…';
  try{
   const found=await source.catalog();
   if(token!==epoch)return;
   if(!fuse||JSON.stringify(found)!==JSON.stringify(rows)){
    installCatalog(found);list();
   }
   notice.textContent=manual?'目录已刷新。':'';
  }catch(error){if(token===epoch)notice.textContent='目录刷新失败，请重试。';}
  finally{refreshing=false;$('refreshVault').disabled=false;}
 }
 $('refreshVault').onclick=()=>refreshCatalog(true);
 async function show(ref,{refresh=false,onlySaved:initialFilter,topic,section:anchor}={}){
  const token=++epoch;
  try{
   if(typeof initialFilter==='boolean')onlySaved=initialFilter;
   if(!fuse||refresh){
    const found=await source.catalog();if(token!==epoch)return;
    installCatalog(found);
   }
   notice.textContent='';current=ref;currentTopic=topic;list();showDirectory(false);pane.scrollTop=0;
   if(!current)return;
   page.textContent='正在读取…';
   const data=await source.note(current);if(token!==epoch)return;
   note({scopes:[],tags:[],uses:[],experiments:[],ref:current,...data},anchor);
  }catch(error){if(token===epoch)page.replaceChildren(el('p',error.message),button('重试',()=>show(ref,{refresh:true,topic,section:anchor})));}
 }
 $('resume').onclick=()=>showDirectory(false);
 $('vaultBrowse').onclick=()=>showDirectory(true);search.oninput=()=>{list();if(!current)pane.scrollTop=0;};
 return {show,setQueue,revealQueue,refreshCatalog,browse:()=>showDirectory(true),destroy(){++epoch;shadow.replaceChildren();}};
}
