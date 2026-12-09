import {currentPlanRef,dispatchView} from './plan-dispatch.mjs';

// These records belong to the project. The browser separately owns placement overrides.
export const widgetLimits={title:100,body:1200,fields:64,label:72,value:320};
export const widgetPreviewRows=8;
export const widgetIdPattern=/^[a-z][a-z0-9_-]{0,63}$/;
export const widgetStages=['explore','experiment','write','project'];
export const widgetStates=['active','done'];
export const widgetSections=['library','experiments','activity'];
const trim=(value,max,name)=>{
 if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw Error('挂件字段无效：'+name);
 return value.trim();
};
export function widgetDirectory(cards=[]){
 return cards.map(({id,title})=>({id,title}));
}
// Only the host stamps an authored note. Order transitions are read from the ledger.
function dispatchStamp(cp,view=dispatchView(cp)){
 const ref=currentPlanRef(cp);
 if(!ref)return null;
 const orders=(view?.rows||[]).map(({id,status})=>[id||null,status]);
 return {ref,phase:view?.phase||cp.phase,orders};
}
export function readWidget(card,cp,progress){
 const view=progress&&progress.ref===currentPlanRef(cp)?progress:dispatchView(cp);
 const stamp=dispatchStamp(cp,view);
 if(card.recordedDispatch===null||(!stamp&&!card.recordedDispatch))return card;
 if(JSON.stringify(card.recordedDispatch)===JSON.stringify(stamp))return card;
 return {...card,historical:true,currentDispatch:{
  ref:stamp?.ref||null,rows:(view?.rows||[]).map(({id,label})=>({id,label}))
 }};
}
export function applyWidgetChange(cards=[],change,supplied=[],cp){
 if(!change||typeof change.id!=='string'||!widgetIdPattern.test(change.id))throw Error('挂件需要稳定的英文小写 id');
 const index=cards.findIndex(card=>card.id===change.id);
 if(change.op==='remove')return index<0?cards:cards.filter(card=>card.id!==change.id);
 if(change.op!=='put')throw Error('未知挂件操作');
 const card={id:change.id,title:trim(change.title,widgetLimits.title,'title')};
 if(change.body!=null)card.body=trim(change.body,widgetLimits.body,'body');
 if(change.fields!=null){
  if(!Array.isArray(change.fields)||change.fields.length>widgetLimits.fields)throw Error('挂件 fields 须为列表，最多 '+widgetLimits.fields+' 行。');
  if(change.fields.length)card.fields=change.fields.map(row=>({
   label:trim(row?.label,widgetLimits.label,'label'),value:trim(row?.value,widgetLimits.value,'value')
  }));
 }
 if(change.section!=null){
  if(!widgetSections.includes(change.section))throw Error('研究手记入口无效');
  card.section=change.section;
 }
 if(change.ref!=null){
  if(card.section||typeof change.ref!=='string'||(!supplied.includes(change.ref)&&cards[index]?.ref!==change.ref))throw Error('引用入口须使用已回读的证据，和 section 二选一');
  card.ref=change.ref;
 }
 for(const [key,choices] of [['stage',widgetStages],['state',widgetStates]]){
  const value=change[key]??cards[index]?.[key];
  if(value!==undefined){
   if(!choices.includes(value))throw Error('挂件阶段或状态无效');
   card[key]=value;
  }
 }
 const placement=change.placement??cards[index]?.placement??'side';
 if(!['chat','side'].includes(placement))throw Error('挂件默认位置无效');
 card.placement=placement;
 if(cp)card.recordedDispatch=dispatchStamp(cp);
 else if(cards[index]&&Object.hasOwn(cards[index],'recordedDispatch'))card.recordedDispatch=cards[index].recordedDispatch;
 if(index<0)return [...cards,card];
 if(JSON.stringify(card)===JSON.stringify(cards[index]))return cards;
 return cards.map((old,i)=>i===index?card:old);
}
