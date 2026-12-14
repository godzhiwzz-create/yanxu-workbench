import assert from 'node:assert/strict';
import {createWorkspaceNavigation,directoryIndex,workspaceRoute} from '../web/workspace-navigation.mjs';
import {pairedImport,canEditPairedInput} from '../app/workflow/adapters/paired-import.mjs';
import {createComposerDrafts} from '../web/composer-drafts.mjs';
import {createPreferences} from '../web/preferences.mjs';
import {createWorkbenchOptions,sendsMessage} from '../web/workbench-options.mjs';
import {createModelProfiles} from '../web/model-profiles.mjs';
import {createModelConnections} from '../web/model-connections.mjs';
import {createModelServices} from '../web/model-services.mjs';
import {applySidebarChange} from '../app/workflow/sidebar-directory.mjs';

const csv=(name,id,candidate)=>({name:name+'.csv',text:'id,baseline,candidate\n'+id+',1,'+candidate+'\n'});
const protocol={metric:'accuracy',unit:'%',better:'higher'};
const pairedRow=row=>({name:'precision.csv',text:'id,baseline,candidate\nA,2,3\n'+row});
for(const [row,field] of [
 ['B,1699999999999999999,1700000000000000001','baseline'],
 ['B,9007199254740992,9007199254740993','baseline'],
 ['B,0,1e-999','candidate'],
 ['B,0.25,0.250000000000000001','candidate']
]){
 assert.throws(()=>pairedImport(null,{mode:'initial',...protocol,files:[pairedRow(row)]}),new RegExp('第 3 行 '+field+'.*精度'));
}
const precise=pairedImport(null,{mode:'initial',...protocol,files:[pairedRow('9007199254740993,+.2500,2.501e-1')]});
assert.deepEqual(precise.experiment.batches[0].rows[1],{id:'9007199254740993',baseline:0.25,candidate:0.2501});
const first={phase:'intake',...pairedImport(null,{mode:'initial',...protocol,files:[csv('A','alpha',2),csv('B','beta',3)]})};
const correction={mode:'correct',batchId:'B',files:[csv('更名','beta',4)],metric:'响应时间',unit:'ms',better:'lower'};
const next=pairedImport(first,correction).experiment;
assert.deepEqual(next,{type:'paired-values',...protocol,batches:[
 {id:'A',rows:[{id:'alpha',baseline:1,candidate:2}]},{id:'B',rows:[{id:'beta',baseline:1,candidate:4}]}
]});
assert.equal(first.experiment.batches[1].rows[0].candidate,3);
const legacy=structuredClone(first);
legacy.experiment.batches[1].id='batch-2';
const repaired=pairedImport(legacy,{...correction,batchId:'batch-2'}).experiment;
assert.equal(repaired.batches[1].id,'batch-2');
assert.deepEqual(repaired.batches[0],legacy.experiment.batches[0]);
assert.throws(()=>pairedImport(first,{...correction,batchId:'unknown'}),/原批次/);
assert.throws(()=>pairedImport(first,{...correction,mode:'initial'}),/整组替换/);
assert.throws(()=>pairedImport(first,{...correction,files:[...correction.files,...correction.files]}),/完整 CSV/);
assert.throws(()=>pairedImport(first,{...correction,mode:'replace',files:[...correction.files,...correction.files]}),/ID 重复/);
assert.deepEqual(pairedImport(first,{...correction,mode:'replace'}).experiment.batches.map(b=>b.id),['更名']);
for(const locked of [{phase:'awaiting_approval'},{outputs:{plan:{protocol:{executor:'paired-values-v1'}}}},{database:{experiments:[{}]}},{round:2}]){
 const cp={...first,...locked};
 assert.equal(canEditPairedInput(cp),false);
 assert.throws(()=>pairedImport(cp,correction),/冻结/);
}
const archived={...first,phase:'next_proposal',round:2};
assert.throws(()=>pairedImport({...archived,round:1},{...correction,mode:'next',batchId:'C'}),/已有后续批次/);
assert.throws(()=>pairedImport(archived,{...correction,mode:'next'}),/批次 ID/);
assert.equal(pairedImport(archived,{...correction,mode:'next',batchId:'C'}).nextBatch.id,'C');
for(const [cp,mode] of [[first,'correct'],[first,'replace'],[archived,'next']]){
 assert.throws(()=>pairedImport(cp,{...correction,mode,files:[pairedRow('B,0,1e-999')]}),/第 3 行 candidate.*精度/);
}

const tab=new Map();
const storage={setItem:(k,v)=>tab.set(k,v),getItem:k=>tab.get(k),removeItem:k=>tab.delete(k)};
const init=()=>createComposerDrafts({storage,sensitive:value=>value.includes('private-token')});
const drafts=init();
const file={name:'实验说明.pdf',contents:'not-persisted'};
drafts.change('draft:group',{text:'研究问题',files:[file]});
const sent=drafts.take('draft:group');
drafts.change('draft:group',{text:'提前写的追问'});
drafts.move('draft:group','saved');
drafts.recover('saved',sent);
assert.equal(drafts.get('draft:group').text,'');
assert.equal(drafts.get('saved').text,'提前写的追问');
assert.equal(drafts.get('saved').retry.files[0],file);
drafts.change('other',{text:'另一会话草稿'});
assert.doesNotMatch(JSON.stringify([...tab]),/not-persisted/);
const reloaded=init();
assert.equal(reloaded.get('other').text,'另一会话草稿');
assert.equal(reloaded.get('saved').text,'提前写的追问');
reloaded.swap('saved');
assert.deepEqual(reloaded.get('saved').missing,['实验说明.pdf']);
assert.throws(()=>reloaded.take('saved'),/重新选择/);
reloaded.change('saved',{missing:[],files:[file]});
assert.equal(reloaded.take('saved').text,'研究问题');
assert.equal(init().get('saved').text,'');
reloaded.change('other',{text:'含 private-token 的文字'});
assert.doesNotMatch(JSON.stringify([...tab]),/private-token/);
reloaded.change('draft:remove',{text:'另一个草稿',missing:['待重选.pdf']});
reloaded.change('draft:',{text:'保留独立会话内容'});
reloaded.detach('draft:remove','draft:');
assert.equal(init().get('draft:').text,'保留独立会话内容');
assert.deepEqual(init().get('draft:').retry.missing,['待重选.pdf']);
assert.equal(init().get('draft:remove').text,'');
reloaded.change('draft:other',{text:'不覆盖'});
assert.equal(reloaded.canDetach('draft:other','draft:'),false);

const directory={groups:[{id:'g',name:'课题'},{id:'h',name:'归档',archived:true},{id:'p',name:'优先',pinned:true}],
 sessions:{a:{groupId:'g',name:'改名',pinned:true},b:{groupId:'h',pinned:true},c:{archived:true},d:{groupId:'missing'}}};
const index=directoryIndex(directory,['a','b','c','d','e'].map(id=>({id,goal:'会话'+id,cp:{private:true}})));
assert.deepEqual(index.groups.map(v=>v.id),['p','g']);
assert.deepEqual(index.sessions.map(v=>v.title),['改名','会话e']);
assert.equal(index.pinned[0],index.groups[1].sessions[0]);
assert.deepEqual(index.loose.map(v=>v.id),['e']);
assert(!JSON.stringify(index).includes('private'));
const here={pathname:'/workbench',search:'?test=1',hash:''},visited=[],actions=[];
const nav=createWorkspaceNavigation({location:here,history:{pushState(_,__,path){
 assert(path.startsWith('/workbench?test=1'));here.hash=new URL(path,'http://localhost').hash;
}},show:route=>visited.push(route),commands:{session:id=>actions.push(id),new:()=>actions.push('new'),browse:()=>actions.push('browse')}});
nav.run('home');nav.run('home','项目/1');nav.run('chat');
assert.deepEqual(visited,[{area:'home',groupId:null},{area:'home',groupId:'项目/1'},{area:'chat'}]);
assert.deepEqual(actions,[]); // Navigation alone cannot start a draft or reassign a running conversation.
assert.deepEqual(workspaceRoute('#home/%xx'),{area:'home',groupId:null});
assert.equal(workspaceRoute('#knowledge/P1').area,'knowledge');
nav.run('experiments');assert.equal(nav.current().area,'experiments');
nav.run('knowledge');nav.run('knowledge');nav.run('session','a');nav.run('new');
assert.deepEqual(actions,['browse','a','new']);
assert.throws(()=>nav.run('unknown'));

async function checkModelServices(){
 const presets={custom:{name:'测试网关'}},panel=document.getElementById('profileList');
 const shared={provider:'custom',model:'same-model',protocol:'chat-completions',base:'https://gateway.invalid/v1'};
 const chosen=[],activated=[];
 function page(){
  const profiles=createModelProfiles(localStorage,presets);
  const connections=createModelConnections(profiles,config=>activated.push(config.token));
  const render=createModelServices({profiles,connections,presets,guard:fn=>fn,async choose(row){
   chosen.push(row.connectionId);await connections.select(row);ui.refresh();
  }});
  const ui=createPreferences({state:()=>({busy:false}),renderProfiles:node=>render(node,false)});
  return {connections,ui};
 }
 function controls(expected){
  const cards=panel.querySelectorAll('section');
  assert.equal(new Set(cards.map(card=>card.querySelector('strong').textContent)).size,2);
  // Only the primary controls count, not buttons hidden in the management details.
  const main=cards.map(card=>card.children[0].children.find(n=>n.tag==='button'||n.attributes['aria-current']==='true'));
  assert.deepEqual(main.map(n=>n.textContent),expected);assert(!main.some(n=>n.disabled||n.hidden));
  return main;
 }
 const {connections,ui}=page();
 const a=await connections.save({...shared,connectionId:crypto.randomUUID(),token:'synthetic-first'});
 const b=await connections.save({...shared,connectionId:crypto.randomUUID(),token:'synthetic-second'},{use:false});
 ui.openModels();
 await controls(['当前使用','切换使用'])[1].onclick();
 await controls(['切换使用','当前使用'])[0].onclick();
 controls(['当前使用','切换使用']);
 assert.deepEqual(chosen,[b.connectionId,a.connectionId]);
 assert.deepEqual(activated,['synthetic-first','synthetic-second','synthetic-first']);
 page().ui.openModels();
 await controls(['填写密钥并使用','填写密钥并使用'])[1].onclick();
 assert.equal(chosen.at(-1),b.connectionId);assert.equal(activated.length,3);
}

// Exercise the settings controls with synthetic storage, including denied writes and delayed restores.
async function checkSettingsRecovery(){
 let focused,blocked;
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.attributes={};this.dataset={};this.textContent='';}
  get childElementCount(){return this.children.length;}
  contains(node){return this===node||this.children.some(child=>child.contains(node));}
  append(...nodes){this.children.push(...nodes);}
  add(option){this.append(option);}
  replaceChildren(){this.children=[];}
  setAttribute(name,value){this.attributes[name]=value;}
  removeAttribute(name){delete this.attributes[name];}
  querySelectorAll(tag){return this.children.flatMap(child=>[...(child.tag===tag?[child]:[]),...child.querySelectorAll(tag)]);}
  querySelector(tag){return this.querySelectorAll(tag)[0];}
  focus(){if(!this.disabled)focused=this;}
  showModal(){this.open=true;}
 }
 const nodes=new Map(),el=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
 el('preferences').append(el('.settings-scroll'),el('.preferences-layout'));
 const root={dataset:{},style:{setProperty(key,value){this[key]=value;}}};
 const saved=new Map([['yanxu.preference.theme','light'],['yanxu.preference.fontSize','19'],
  ['yanxu.preference.catalog','saved'],['yanxu.preference.goalNotice','tab'],['unrelated','preserve']]);
 function writable(key){if(key===blocked)throw Error('存储暂不可用');}
 const mocks={document:{documentElement:root,createElement:tag=>new Element(tag),getElementById:el},
  Option:class extends Element{constructor(name,value){super('option');this.textContent=name;this.value=value;}},
  localStorage:{getItem:key=>saved.get(key)??null,setItem(key,value){writable(key);saved.set(key,value);},removeItem(key){writable(key);saved.delete(key);}}};
 const originals=new Map(Object.keys(mocks).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 try{
  for(const [key,value] of Object.entries(mocks))Object.defineProperty(globalThis,key,{value,configurable:true});
  const options=createWorkbenchOptions(),projects=new Map([['s',{id:'s',goal:'待恢复'}]]),changes=[];
  let sidebar={groups:[{id:'g',name:'归档课题',archived:true}],sessions:{s:{groupId:'g',archived:true}}};
  let pending=Promise.withResolvers();
  const ui=createPreferences({state:()=>({directory:sidebar,projects,ready:true,busy:false}),
   modules:[options.general,options.appearance,options.knowledge,options.experiment,options.defaults],
   async change(command){
    changes.push(command);await pending.promise;
    sidebar=applySidebarChange(sidebar,command,projects.has(command.id));ui.refresh();
   }});
  ui.open();
  const general=el('generalPreferences'),appearance=el('appearancePreferences');
  const notices=panel=>panel.querySelectorAll('p').filter(n=>!n.hidden&&n.attributes.role==='status').map(n=>n.textContent).join(' ');
  const send=general.querySelectorAll('select').find(n=>n.attributes['aria-label']==='发送消息');
  const choose=value=>{send.value=value;send.onchange();};
  assert.equal(root.dataset.theme,'light');assert.equal(root.style['--conversation-size'],'19px');
  assert.equal(options.get('catalog'),'saved');assert.equal(options.get('goalNotice'),'tab');
  blocked='yanxu.preference.sendKey';choose('modified');
  assert.match(notices(general),/未能保存/);assert(!saved.has(blocked));
  assert(!sendsMessage({key:'Enter'},options.get('sendKey')));
  assert(sendsMessage({key:'Enter',metaKey:true},options.get('sendKey')));
  saved.set('yanxu.preference.catalog','all');options.reload();ui.refresh();
  assert.equal(options.get('catalog'),'all');assert.equal(send.value,'modified');assert.match(notices(general),/未能保存/);
  blocked=null;choose('enter');choose('modified');
  assert.equal(notices(general),'');assert.equal(createWorkbenchOptions().get('sendKey'),'modified');

  const reset=general.querySelectorAll('button').find(n=>n.textContent==='恢复默认');
  blocked='yanxu.preference.theme';reset.onclick();
  assert.equal(root.dataset.theme,'dark');assert.equal(saved.get(blocked),'light');
  assert.equal(root.style['--conversation-size'],'15px');assert.equal(send.value,'enter');assert.equal(options.get('goalNotice'),'none');
  assert.match(notices(general),/部分偏好/);assert.match(notices(appearance),/未能保存/);
  blocked=null;reset.onclick();
  assert.equal(notices(general)+notices(appearance),'');assert.deepEqual([...saved],[['unrelated','preserve']]);
  assert.equal(createWorkbenchOptions().get('theme'),'dark');

  el('archiveSection').onclick();
  const list=el('archiveList'),buttons=()=>list.querySelectorAll('button'),status=el('archiveStatus');
  const session=buttons().find(n=>n.attributes['aria-label'].startsWith('恢复会话'));
  const group=buttons().find(n=>n.attributes['aria-label'].startsWith('恢复项目'));
  const restoring=session.onclick();
  assert(session.disabled&&group.disabled);assert.equal(list.attributes['aria-busy'],'true');
  const concurrent=group.onclick();assert.deepEqual(changes,[{op:'updateSession',id:'s',archived:false}]);
  pending.resolve();await Promise.all([restoring,concurrent]);
  assert.match(status.textContent,/归档课题/);assert.equal(buttons().length,1);assert.equal(focused,buttons()[0]);
  assert.equal(directoryIndex(sidebar,projects.values()).sessions.length,0);
  pending=Promise.withResolvers();
  const failed=buttons()[0].onclick();pending.reject(Error('暂时无法恢复'));await failed;
  assert.equal(status.textContent,'暂时无法恢复');assert(!buttons()[0].disabled);assert(!list.attributes['aria-busy']);
  pending=Promise.withResolvers();
  const retry=buttons()[0].onclick();pending.resolve();await retry;
  assert.equal(buttons().length,0);assert.equal(changes.length,3);assert.equal(focused,el('archiveSection'));
  assert.equal(directoryIndex(sidebar,projects.values()).sessions[0].id,'s');
  await checkModelServices();
 }finally{
  for(const [key,descriptor] of originals){
   if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
  }
 }
}
await checkSettingsRecovery();
console.log('配对数据、冻结保护、草稿恢复、附件重选、共享目录、工作区导航、偏好保存、归档恢复和同名模型账号切换通过');
