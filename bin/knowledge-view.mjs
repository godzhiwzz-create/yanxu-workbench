import {readBoardDetail} from '../app/workflow/board.mjs';
import {libraryDirectory} from '../app/workflow/library-intake.mjs';

const scopeLabels={reading_note:'阅读笔记',method:'方法',evaluation:'评测',abstract_paraphrase:'收到的摘要或材料'};

function formatScopes(names){
  const regular=names.filter(name=>!/^passage_\d+$/.test(name));
  const parts=regular.map(name=>scopeLabels[name]?scopeLabels[name]+' '+name:name);
  const passages=names.filter(name=>/^passage_\d+$/.test(name));
  if(passages.length){
    const range=passages.length===1?passages[0]:passages[0]+' 至 '+passages.at(-1);
    parts.push('原文 '+range+'（'+passages.length+' 段）');
  }
  return parts.join('  ·  ');
}

export function libraryCount(cp){
  return libraryDirectory([cp]).length;
}

export function showLibrary(cp){
  const rows=libraryDirectory([cp]);
  console.log('\n研究知识库　'+rows.length+' 份已登记材料');
  for(const row of rows){
    console.log(row.title+'　['+row.id+'@'+row.revision+']');
    if(row.scopes.length)console.log('  可读范围　'+formatScopes(row.scopes));
  }
  if(rows.length){
    const row=rows[0],name=row.scopes.find(s=>s.startsWith('passage_')) || row.scopes[0];
    console.log('查看原件　/证据 '+row.id+'@'+row.revision+(name?'/'+name:''));
  }
}

export function showEvidence(cp,input){
  const ref=input.trim().replace(/^\[([^\[\]]+)\]$/u,'$1');
  if(!ref){console.log('输入 /知识库 查看本次研究的原件引用，再输入 /证据 引用。');return;}
  const {kind,data}=readBoardDetail(cp,ref);
  if(kind==='knowledge'){
    console.log('\n'+data.title+'　['+ref+']');
    if(data.source)console.log('出处　'+data.source);
    if(data.coverage)console.log('覆盖　'+data.coverage);
    if(data.claim)console.log('阅读判断　'+data.claim);
    if(data.limit)console.log('适用边界　'+data.limit);
    if(data.scopes.length)console.log('可读范围　'+formatScopes(data.scopes.map(s=>s.name)));
    return;
  }
  if(kind==='scope'){
    const {data:node}=readBoardDetail(cp,ref.split('/')[0]);
    console.log('\n'+node.title+'　['+ref+']');
    for(const [label,value] of [['出处',node.source],['来源类型',data.sourceKind],['版本',data.versionLabel],['位置',data.anchor],['原件引用',data.sourceRef],['覆盖',data.coverage]]){
      if(value)console.log(label+'　'+value);
    }
    if(typeof data.body==='string')console.log('\n'+data.body);
    else if(data.body?.claim)console.log('阅读判断　'+data.body.claim);
    if(data.body?.limit || data.limit)console.log('适用边界　'+(data.body?.limit || data.limit));
    if(data.gap)console.log('待核　'+data.gap);
    return;
  }
  console.log('\n['+ref+']\n'+(typeof data==='string'?data:JSON.stringify(data,null,2)));
}
