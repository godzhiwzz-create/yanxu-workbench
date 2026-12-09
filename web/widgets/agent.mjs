import {readWidget,widgetPreviewRows} from '../workflow/widgets.mjs';

export const agentWidgets={
 id:'research',
 select({project,progress,openSection,openEvidence}){
  return (project.cp.agentWidgets||[]).map(card=>({
   id:card.id,title:card.title,panel:{stage:card.stage,kind:card.ref?'evidence':'note',state:card.state,label:'科研负责人',version:JSON.stringify([card,progress,project.cp.phase])},defaultPlacement:card.placement,
   open:card.ref?trigger=>openEvidence(card.ref,trigger):card.section?trigger=>openSection(card.section,trigger):undefined,
   renderBody(container){
    const note=readWidget(card,project.cp,progress);
    if(note.historical){
     const {ref,rows}=note.currentDispatch;
     const current=document.createElement('p');
     current.textContent=ref?'当前方案 '+ref+' · '+(rows.length?rows.map(r=>[r.id,r.label].filter(Boolean).join(' ')).join('，'):'尚未派单'):'当前没有实验方案';
     const details=document.createElement('details'),summary=document.createElement('summary');
     summary.textContent='查看负责人当时的笔记和数据';details.append(summary);
     container.append(current,details);container=details;
    }
    if(card.body){const p=document.createElement('p');p.textContent=card.body;container.append(p);}
    if(card.fields?.length){
     let list=document.createElement('dl');
     container.append(list);
     for(const [index,field] of card.fields.entries()){
      if(index===widgetPreviewRows){
       const more=document.createElement('details'),summary=document.createElement('summary');
       summary.textContent='其余 '+(card.fields.length-index)+' 项';
       list=document.createElement('dl');more.append(summary,list);container.append(more);
      }
      const key=document.createElement('dt'),value=document.createElement('dd');
      key.textContent=field.label;value.textContent=field.value;list.append(key,value);
     }
    }
   }
  }));
 }
};
