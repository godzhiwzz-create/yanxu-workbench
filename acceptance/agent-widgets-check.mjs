import {showPdfPages} from '../web/widgets/pdf-pages.mjs';
import assert from 'node:assert/strict';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {discussResearch} from '../app/workflow/discuss.mjs';
import {applyWidgetChange} from '../app/workflow/widgets.mjs';

const card={op:'put',id:'comparison',title:'对照条件',body:'待验证的假设',fields:[{label:'输入',value:'同一批样本'}]};
const initial=createWorkflow({experiment:null}).snapshot();
const dialog=(cp,ask)=>discussResearch(cp,{widgets:true,question:'比较的前提是什么？',invoke:async args=>({data:ask(args.input)})});
const first=await dialog(initial,()=>({answer:'已记录比较条件。',cited:[],widgetChanges:[card]}));
assert.equal(first.agentWidgets[0].placement,'side');
assert.equal(applyWidgetChange(first.agentWidgets,card),first.agentWidgets);
const second=await dialog(first,input=>{
 assert.deepEqual(input.context.widgets,[{id:card.id,title:card.title}]);
 if(!input.selectedWidgets)return {readWidgets:[card.id]};
 assert.deepEqual(input.selectedWidgets,first.agentWidgets);
 return {answer:'已更新。',cited:[],widgetChanges:[{...card,body:'已更新的假设'}]};
});
assert.equal(second.agentWidgets.length,1);
assert.equal(second.agentWidgets[0].body,'已更新的假设');
await assert.rejects(dialog(second,()=>({answer:'测试',cited:[],widgetChanges:[{op:'remove',id:card.id},{...card,ref:'X:unknown'}]})),/已回读/);
assert.equal(second.agentWidgets.length,1);
const third=await dialog(second,()=>({answer:'已撤下。',cited:[],widgetChanges:[{op:'remove',id:card.id}]}));
assert.deepEqual(third.agentWidgets,[]);
console.log('通过 · 浏览器科研负责人建卡、目录按需读取、更新、引用校验与撤下。');


// A fast second page can finish before a cancelled first page. Neither that result nor
// a late result from the previous project can replace the page the researcher opened.
{
 const make=()=>({children:[],append(...children){this.children.push(...children);},
  replaceChildren(...children){this.children=children;},setAttribute(){},checkValidity(){return true;}});
 const panel={clientWidth:480,ownerDocument:{createElement:make,defaultView:{devicePixelRatio:1}}};
 const pending=[],drawn=[],cancelled=[];
 let destroyed=0;
 const load=async()=>({getDocument:()=>({destroy:async()=>{destroyed++;},promise:Promise.resolve({
  numPages:2,getPage:async n=>{
   drawn.push(n);
   return {getViewport:({scale})=>({width:scale*400,height:scale*200}),cleanup(){},
    render:()=>{const deferred=Promise.withResolvers();pending.push(deferred);return {promise:deferred.promise,cancel(){cancelled.push(n);}};}};
  }
 })})});
 const scoped=new AbortController(),settle=()=>new Promise(resolve=>setImmediate(resolve));
 const pdf=await showPdfPages(new Blob(['sample']),{name:'report.pdf'},scoped.signal,panel,load);
 const [nav,status,image]=pdf.children,[back,input,count,,next]=nav.children;
 assert.deepEqual(drawn,[1]);assert.equal(count.textContent,'/ 2 页');assert.equal(back.disabled,true);
 next.onclick();await settle();assert.deepEqual(drawn,[1,2]);assert.deepEqual(cancelled,[1]);
 pending[1].resolve();await settle();const canvas=image.children[0];
 assert.match(status.textContent,/第 2 页，共 2 页/);assert.equal(next.disabled,true);
 pending[0].resolve();await settle();assert.equal(image.children[0],canvas);
 input.valueAsNumber=1;nav.onsubmit({preventDefault(){}});await settle();
 scoped.abort();pending[2].resolve();await settle();
 assert.equal(destroyed,1);assert.deepEqual(image.children,[]);assert.equal(canvas.width,0);
 const locked=await showPdfPages(new Blob(),{name:'locked.pdf'},new AbortController().signal,panel,
  async()=>({getDocument:()=>({promise:Promise.reject({name:'PasswordException'}),destroy:async()=>{}})}));
 assert.match(locked.textContent,/密码保护/);
 console.log('通过 · PDF 首次只绘一页，翻页、密码提示、切换项目与迟到回执清理。');
}
