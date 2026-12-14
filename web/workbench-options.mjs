// Only display and input preferences belong in browser storage. Project grants live with the model connection.
const options={
 theme:{label:'配色',choices:[['dark','深色'],['light','浅色'],['system','跟随系统']]},
 font:{label:'对话字体',choices:[['system','系统字体'],['sans','无衬线'],['serif','衬线']]},
 fontSize:{label:'对话字号',choices:[['15','标准 · 15 px'],['17','较大 · 17 px'],['19','大 · 19 px']]},
 sendKey:{label:'发送消息',choices:[['enter','Enter'],['modified','Ctrl / ⌘ + Enter']]},
 goalNotice:{label:'目标完成或受阻时',choices:[['none','仅工作台内显示'],['tab','同时提醒后台标签页']]},
 catalog:{label:'打开知识库时显示',choices:[['all','全部论文'],['saved','已收藏']]}
};
export function createWorkbenchOptions(){
 const values={},saved={};
 function apply(key,value){
  values[key]=value;
  if(key==='theme')document.documentElement.dataset.theme=value;
  if(key==='font')document.documentElement.dataset.chatFont=value;
  if(key==='fontSize')document.documentElement.style.setProperty('--conversation-size',value+'px');
 }
 function reload(){
  for(const [key,{choices}] of Object.entries(options)){
   let stored;try{stored=localStorage.getItem('yanxu.preference.'+key);}catch{if(key in values)continue;}
   const next=choices.some(([value])=>value===stored)?stored:choices[0][0];
   // A change to another preference in a second tab must not discard a page-only choice.
   if(saved[key]===next)continue;
   saved[key]=next;apply(key,next);
  }
 }
 reload();
 function update(key,value,remove=false){
  apply(key,value);
  try{
   if(remove)localStorage.removeItem('yanxu.preference.'+key);
   else localStorage.setItem('yanxu.preference.'+key,value);
   saved[key]=value;
  }catch{/* Keep the local choice and show the discrepancy beside the control. */}
 }
 const temporary=key=>values[key]!==saved[key];
 function field(key){
  const {label,choices}=options[key];
  return {label,choices,value:()=>values[key],
   notice:()=>temporary(key)?'浏览器未能保存此项更改，仅在当前页面生效。':'',
   change:value=>{if(choices.some(([v])=>v===value))update(key,value);}};
 }
 function reset(){
  for(const [key,{choices}] of Object.entries(options))update(key,choices[0][0],true);
 }
 return {reload,get:key=>values[key],appearance:{id:'appearance',page:'appearancePreferences',label:'显示',fields:[field('theme'),field('font'),field('fontSize')]},general:{id:'general',label:'输入',fields:[field('sendKey')]},
  experiment:{id:'experiments',label:'通知',fields:[field('goalNotice')]},
  knowledge:{id:'knowledge',label:'知识库',fields:[field('catalog')]},
  defaults:{id:'defaults',label:'默认值',fields:[{label:'通用与外观偏好',actionLabel:'恢复默认',action:reset,
   notice:()=>Object.keys(options).some(temporary)?'部分偏好仅在当前页面生效，刷新后将使用上次保存的设置。':''}]}};

}
export function sendsMessage(event,mode){
 if(event.key!=='Enter'||event.shiftKey||event.altKey||event.isComposing||event.keyCode===229)return false;
 return mode!=='modified'||event.ctrlKey||event.metaKey;
}
