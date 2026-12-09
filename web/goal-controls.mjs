const states={off:'目标模式',active:'推进中',waiting:'等待回报',blocked:'目标受阻',paused:'已暂停',completed:'目标已完成'};
function element(tag,text){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 return node;
}
function trigger(){
 const button=element('button','目标模式');button.type='button';button.hidden=true;
 button.className='goal-trigger';button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls','researchGoalDialog');
 return button;
}
export function createGoalControls({control}){
 const composer=trigger(),board=trigger();
 document.getElementById('settings').before(composer);
 const menu=document.getElementById('menuGoal');
 document.getElementById('experimentContent').before(board);
 board.classList.add('board-goal');
 const dialog=element('dialog');dialog.id='researchGoalDialog';dialog.setAttribute('aria-labelledby','goalTitle');
 const title=element('h2','目标模式');title.id='goalTitle';
 const summary=element('p'),criterion=element('p'),recent=element('p'),field=element('label','研究方向'),input=element('textarea');
 input.rows=3;input.maxLength=1000;input.placeholder='例如，比较采样器在八步预算下的速度与质量';field.append(input);
 const alert=element('p');alert.setAttribute('role','alert');
 const footer=element('div');footer.className='buttons';
 const close=element('button','关闭'),apply=element('button');
 close.type=apply.type='button';footer.append(close,apply);close.onclick=()=>dialog.close();
 dialog.append(title,summary,criterion,recent,field,alert,footer);document.body.append(dialog);
 const drafts=new Map();
 let view={},pending=false,owner=null;
 function draw(){
  const {hosted,hasProject,goal,busy}=view,state=goal?.state||'off';
  const start=['off','completed'].includes(state),resume=['paused','blocked'].includes(state);
  for(const button of [composer,board]){
   button.hidden=!hosted;button.textContent=state==='off'?'目标模式':state==='completed'?'已完成 · '+(goal.objective||'上一个目标').slice(0,18):'目标 · '+(states[state]||state);
   button.title=goal?.objective||'目标模式';button.dataset.state=state;
  }
  menu.hidden=!hosted;menu.title=goal?.objective||'设立研究目标';
  composer.hidden=!hosted||state==='off';
  if(!dialog.open)return;
  const active=state!=='off';
  title.textContent=active?'研究目标 · '+(states[state]||state):'设立研究目标';
  summary.textContent=goal?.objective||'科研负责人会整理目标与验收条件，按进展安排下一步。';
  criterion.textContent=goal?.criterion?'验收条件 · '+goal.criterion:'';criterion.hidden=!criterion.textContent;
  recent.textContent=goal?.note||'';recent.hidden=!recent.textContent;
  field.hidden=!start;
  field.firstChild.nodeValue=hasProject?'研究方向（留空可由负责人从当前讨论归纳）':'研究方向';
  apply.textContent=pending?'正在保存…':start?(state==='completed'?'设立新目标':'开始推进'):resume?'恢复推进':'暂停推进';
  apply.disabled=pending||(start&&busy)||(!hasProject&&start&&!input.value.trim());
 }
 function open(){
  input.value=drafts.get(owner)||'';alert.textContent='';dialog.showModal();draw();
  (field.hidden?close:input).focus();
 }
 menu.onclick=composer.onclick=board.onclick=open;input.oninput=()=>{
  if(input.value)drafts.set(owner,input.value);else drafts.delete(owner);
  draw();
 };
 apply.onclick=async()=>{
  if(pending)return;
  const state=view.goal?.state||'off',action=['off','completed'].includes(state)?'start':['paused','blocked'].includes(state)?'resume':'pause';
  const requestOwner=owner;
  pending=true;alert.textContent='';draw();
  try{
   await control(action,action==='start'?input.value.trim():undefined);
   if(owner===requestOwner&&dialog.open)dialog.close();
  }catch(error){if(owner===requestOwner)alert.textContent=error.message;}
  finally{pending=false;draw();}
 };
 return {open,render(next){
  const nextOwner=next.projectId??null;
  if(nextOwner!==owner&&dialog.open)dialog.close();
  owner=nextOwner;view=next;
  if(next.goal?.state&&!['off','completed'].includes(next.goal.state))drafts.delete(owner);
  draw();
 }};
}
