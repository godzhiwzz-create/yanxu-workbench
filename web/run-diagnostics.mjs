import {describeDiagnostic,hasToolDiagnostic} from './workflow/tool-diagnostics.mjs';
import {copyPlainText} from './answer-actions.mjs';

function element(tag,text){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;}
const time=event=>Number.isFinite(Date.parse(event.at))?new Date(event.at).toLocaleTimeString('zh-CN',{hour12:false}):'时间未记录';

export function diagnosticSection(events){
 const section=element('section');section.className='run-diagnostics';section.setAttribute('aria-label','本轮异常诊断');
 const heading=element('header');heading.append(element('strong','执行诊断'));
 const list=element('ol'),lines=[];
 const legacy='这条历史记录只保存了失败提示。';
 for(const event of events.filter(hasToolDiagnostic)){
  const d=describeDiagnostic(event),row=element('li'),stamp=time(event);
  const title=element('div');title.className='diagnostic-title';title.append(element('time',stamp));
  if(d){
   title.append(element('b',d.role),element('code',d.tool));row.append(title);
   row.append(element('p',d.phase+' · '+d.reason));
   if(d.fields.length)row.append(element('small','参数位置　'+d.fields.join('，')));
   row.append(element('small','接续　'+d.next));
   lines.push([stamp,d.role,d.tool,d.code,d.phase,d.reason,...d.fields,d.next].join(' | '));
  }else{row.append(title,element('p',legacy));lines.push(stamp+' | '+legacy);}
  list.append(row);
 }
 const copy=element('button','复制诊断摘要');copy.type='button';
 copy.onclick=async()=>{
  try{await copyPlainText(lines.join('\n'));copy.textContent='已复制诊断摘要';}
  catch{copy.textContent='可选中下方记录复制';}
 };
 heading.append(copy);section.append(heading,list);return section;
}
