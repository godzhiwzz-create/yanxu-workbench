import {canEditPairedInput,pairedImport} from './workflow/adapters/paired-import.mjs';

export function createPairedImport({project,commit,guarded}){
 const $=id=>document.getElementById(id);
 const box=$('projectBox'),form=$('projectForm'),csv=$('csv');
 const operation=$('importMode'),target=$('batchTarget'),id=$('batchId');
 const submit=form.querySelector('[type=submit]');
 let opened,original,mode,pending=false;
 function update(){
  const next=mode==='next',correct=mode==='correct',replace=mode==='replace';
  submit.textContent=next?'拟定下一批提案':correct?'修正所选批次':replace?'替换全部批次':'导入数据';
  target.required=correct;target.disabled=!correct;target.closest('label').hidden=!correct;
  id.required=next;id.disabled=!next;id.closest('label').hidden=!next;
  csv.multiple=!next&&!correct;
  for(const key of ['metric','unit','better']){
   $(key).disabled=next||correct;
   if(original)$(key).value=original[key];
  }
  $('batchHint').textContent=next?'保留已归档数据，按原协议追加一批。':correct?'用完整 CSV 覆盖所选批次的所有行，保留原编号、其他批次和指标。':
   (replace?'将移除原有 '+original.batches.length+' 批数据。':'')+'每个文件是一批，文件名去掉 .csv 后作为批次编号。';
 }
 function open(next=false){
  opened=project();
  if(!next&&!canEditPairedInput(opened?.cp))throw Error('实验已冻结，不能覆盖原始数据。');
  const previous=opened?.cp.experiment;
  original=next?opened.cp.outputs.plan.protocol:previous?.type==='paired-values'?previous:null;
  mode=next?'next':original?'correct':'initial';
  box.querySelector('[role=alert]')?.remove();form.reset();
  id.dataset.suggested='';
  box.querySelector('h2').textContent=next?'提交下一批配对数据':original?'更新配对实验数据':'导入配对实验数据';
  operation.closest('label').hidden=!original||next;
  target.replaceChildren(new Option('选择原批次',''));
  if(mode==='correct')for(const b of original.batches){
   target.add(new Option(b.id+' · '+b.rows.length+' 行 · 首行 '+b.rows[0].id,b.id));
  }
  update();box.showModal();
 }
 operation.onchange=()=>{
  mode=operation.value;csv.value='';box.querySelector('[role=alert]')?.remove();update();
 };
 csv.onchange=()=>{
  if(mode!=='next')return;
  const name=csv.files[0]?.name.replace(/\.csv$/i,'')||'';
  if(!id.value||id.value===id.dataset.suggested)id.value=name;
  id.dataset.suggested=name;
 };
 form.onsubmit=guarded(async event=>{
  event.preventDefault();if(pending)return;
  pending=true;submit.disabled=true;
  try{
   const data={mode,batchId:mode==='next'?id.value:target.value,metric:$('metric').value,unit:$('unit').value,better:$('better').value};
   const owner=opened;
   const files=await Promise.all([...csv.files].map(async file=>({name:file.name,text:await file.text()})));
   if(!box.open)return;
   if(project()!==owner)throw Error('会话已更新，请关闭窗口，核对最新批次后再提交。');
   await commit(pairedImport(owner?.cp,{...data,files}),data.mode,()=>box.close());
  }finally{submit.disabled=false;pending=false;}
 });
 return {open};
}
