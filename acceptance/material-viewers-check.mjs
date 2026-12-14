// Exercise the same compiled host used by both the work panel and the job inspector.
import assert from 'node:assert/strict';
import {receiptSlot,renderJobReplies} from '../dist/workbench/public/widgets/job-replies.js';
import {agentWidgets} from '../dist/workbench/public/widgets/agent.js';
import {createWorkflow} from '../app/workflow/engine.mjs';
import {gridFormat,gridText} from './material-fixture.mjs';
import {createMaterialFormats} from '../dist/workbench/public/workflow/material-formats.js';
import {createMaterialViewers} from '../dist/workbench/public/widgets/material-viewers.js';
import {createJobMaterials,createMaterialList} from '../dist/workbench/public/widgets/materials.js';

class Element {
 constructor(tag,ownerDocument){this.tag=tag;this.nodeType=1;this.ownerDocument=ownerDocument;this.children=[];this.attributes={};this.dataset={};this.clientWidth=376;}
 *descendants(){for(const node of this.children){yield node;yield* node.descendants();}}
 querySelector(selector){return [...this.descendants()].find(el=>'.'+el.className===selector);}
 get lastChild(){return this.children.at(-1);}
 append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
 setAttribute(key,value){this.attributes[key]=value;}
 after(node){const list=this.parent.children;const previous=list.indexOf(node);if(previous>=0)list.splice(previous,1);node.parent=this.parent;list.splice(list.indexOf(this)+1,0,node);}
 createTHead(){const el=new Element('thead',this.ownerDocument);this.append(el);return el;}
 createTBody(){const el=new Element('tbody',this.ownerDocument);this.append(el);return el;}
 insertRow(){const el=new Element('tr',this.ownerDocument);this.append(el);return el;}
 insertCell(){const el=new Element('td',this.ownerDocument);this.append(el);return el;}
 replaceChildren(...nodes){this.children=[];this.append(...nodes);}
}
globalThis.document={createElement(tag){return new Element(tag,this);}};
globalThis.location={origin:'http://localhost:18312'};

const formats=createMaterialFormats([gridFormat]);
let closed=0,renders=0;
const suspended=Promise.withResolvers(),entered=Promise.withResolvers();
const extension={
 id:'grid',
 async render({material,open,signal,document,width}){
  assert.equal(material.formatId,gridFormat.id);assert.equal(material.kind,gridFormat.kind);
  assert.equal(material.mediaType,gridFormat.mediaType);assert.equal(width,376);
  renders++;signal.addEventListener('abort',()=>closed++,{once:true});
  const data=await (await open()).json();
  const view=document.createElement('pre');view.textContent='trial[1] = '+data.trial[1];
  if(material.name.startsWith('late')){entered.resolve();await suspended.promise;}
  if(material.name.startsWith('invalid'))throw Error('bad grid');
  return view;
 }
};
const viewers=createMaterialViewers([extension]);
assert.throws(()=>createMaterialViewers([extension,extension]),/已注册/);
assert.throws(()=>createMaterialViewers([{id:'oops'}]),/render/);

const projectId='viewer-project',jobId='probe-job',attempt=4;
const requests=[];
globalThis.fetch=async(href,{signal,mode,redirect})=>{
 const url=new URL(href);
 assert.equal(signal.aborted,false);assert.equal(mode,'same-origin');assert.equal(redirect,'error');
 assert.equal(url.origin,location.origin);assert.equal(url.pathname,'/api/jobs/artifact');
 assert.equal(url.searchParams.get('id'),projectId);assert.equal(url.searchParams.get('job'),jobId);
 assert.equal(url.searchParams.get('attempt'),String(attempt));requests.push(url.searchParams.get('name'));
 return new Response(gridText);
};
const job={projectId,id:jobId,attempt,materials:[
 {name:'late.lab.grid',formatId:gridFormat.id,kind:gridFormat.kind,mediaType:gridFormat.mediaType,downloadUrl:'https://invalid.example/test'},
 {name:'sample.lab.grid'},
 {name:'invalid.lab.grid'},
 {name:'unknown.format'},
 {name:'mismatch.lab.grid',formatId:'foreign-grid'},
 {name:'wrong-type.lab.grid',mediaType:'text/html'},
 {name:'wrong-kind.lab.grid',kind:'json'}
]};
const {section,close}=createJobMaterials(job,{formats,viewers});
const [,first,second,invalid,...fallbacks]=section.children;
const button=row=>row.children.find(e=>e.tag==='button');
const original=row=>row.children.find(e=>e.tag==='a');
assert.deepEqual(requests,[]);
for(const row of fallbacks){assert.equal(button(row),undefined);assert(original(row).download);}
assert.equal(new URL(original(first).href).origin,location.origin);

const old=button(first).onclick();await entered.promise;
await button(second).onclick();
const panel=section.children.find(e=>e.className==='material-preview');
assert.equal(panel.children[0].textContent,'trial[1] = 7');
const current=panel.children[0];suspended.resolve();await old;
assert.equal(panel.children[0],current);assert.equal(closed,1);
await button(invalid).onclick();assert.match(panel.children[0].textContent,/未能打开/);
assert.equal(original(invalid).download,'invalid.lab.grid');
close();assert.equal(panel.hidden,true);assert.equal(closed,3);
assert.deepEqual(requests,['late.lab.grid','sample.lab.grid','invalid.lab.grid']);
assert.equal(renders,3);

// The very same viewer receives a different original from another registered source.
const alternate=createMaterialList([{name:'article.lab.grid'}],{formats,viewers,title:'补充材料',source:{
 downloadUrl:()=>'/papers/frozen/supplement',
 async open(_,signal){signal.throwIfAborted();return Response.json({trial:[13,21]});}
}});
assert.equal(alternate.section.children[0].textContent,'补充材料');
await button(alternate.section.children[1]).onclick();
assert.equal(alternate.section.children[2].children[0].textContent,'trial[1] = 21');alternate.close();
assert.equal(requests.length,3);

const legacy=createJobMaterials({projectId,id:jobId,attempt,receipt:{artifacts:[{name:'README.txt'},{name:'paper.PDF'}]}});
assert(button(legacy.section.children[1]));assert(button(legacy.section.children[2]));
console.log('通过 · 同一测试格式从本次实验与另一材料来源预览；冲突与未知格式可下载，迟到渲染和失败查看器得到清理。');

// A scientific dataset can reuse the existing TSV viewer without taking on the old 'table' kind or .tsv suffix.
const tabFormats=createMaterialFormats([{id:'tabular',extensions:['tabular'],kind:'dataset',mediaType:'text/tab-separated-values',viewer:'table'}]);
const table=createMaterialList([{name:'pair.tabular'}],{formats:tabFormats,source:{
 downloadUrl:()=>'/documents/pair',open:async()=>new Response('seed\tscore\n1\t0.7')
}});
await button(table.section.children[1]).onclick();
const head=table.section.children[2].children[0].children[0].children[0].children[0];
assert.deepEqual(head.children[0].children.map(th=>th.textContent),['seed','score']);table.close();
assert.equal(viewers.get('image',{mediaType:'text/html'}),undefined);

// A long comparison stays available while leaving the side panel compact by default.
{
 const cp=createWorkflow({experiment:null}).snapshot();
 const fields=Array.from({length:11},(_,i)=>({label:'条件 '+i,value:'观测 '+i}));
 cp.agentWidgets=[{id:'study',title:'实验条件',fields}];
 const [card]=agentWidgets.select({project:{cp}}),panel=document.createElement('div');
 card.renderBody(panel);
 const [preview,remainder]=panel.children;
 assert.equal(preview.children.length,16);
 assert.equal(remainder.tag,'details');assert(!remainder.open);
 assert.equal(remainder.children[0].textContent,'其余 3 项');
 assert.deepEqual(remainder.children[1].children.map(e=>e.textContent),fields.slice(8).flatMap(f=>[f.label,f.value]));
}

// Rendering the same finished attempt under two questions must yield stable, distinct disclosure and focus targets.
{
 const receipts=['first','second'].map(operation=>({projectId:'P',id:'shared',operation,attempt:1,owner:'experiment',
  status:'succeeded',receiptRef:'X:host-job/P/shared/1',timing:{executionMs:12},title:'独立回执'}));
 function controls(){
  const slots=receipts.map(({operation},i)=>receiptSlot({operation,id:'Q'+(i+1)},i));
  const other=receiptSlot();
  renderJobReplies({querySelectorAll:selector=>selector==='.job-replies'?[...slots,other]:[]},'P',receipts,()=>{},()=>{});
  return slots.map(slot=>[...slot.descendants()].filter(el=>['details','button'].includes(el.tag)).map(el=>el.dataset.receipt));
 }
 const first=controls(),all=first.flat();
 assert.equal(first[0].length,4,'每份交付保留回执详情、尝试、计时和解读的界面身份');
 assert(all.every(Boolean));assert.equal(new Set(all).size,8,'两条提问分别保留各自的展开和焦点目标');
 assert.deepEqual(controls(),first,'后台进度导致重绘后仍能找到原控件');
 console.log('通过 · 共享尝试在两条原问题下分别保留回执详情、执行用时和按钮的身份。');
}
