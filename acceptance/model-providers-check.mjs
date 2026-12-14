import {sampleKnowledge} from './reader-fixture.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {callRole} from '../app/workflow/model.mjs';
import {connectModel,configuredModel,modelConfigPath,resolveModelConfig} from '../bin/model-config.mjs';
import {admitWithReview,createModelConnections,serviceTitle} from '../web/model-connections.mjs';
import {createModelProfiles} from '../web/model-profiles.mjs';
import {modelGroups,serviceKey} from '../web/model-picker.mjs';
import {chooseModel} from '../bin/provider-setup.mjs';
import {loadProject} from '../bin/project-inputs.mjs';
import {fileURLToPath} from 'node:url';
import {createWorkflow} from '../app/workflow/engine.mjs';

const {unsupportedImage}=globalThis.ResearchModelTransport;
assert.equal(unsupportedImage(400,'{"error":{"message":"This model does not support image inputs"}}'),true);
for(const [status,reason] of [[401,'model does not support images'],[429,'unsupported image'],[400,'unsupported image format'],[400,'invalid image data'],[500,'upstream unavailable']]){
 assert.equal(unsupportedImage(status,reason),false);
}

const dir=await mkdtemp(join(tmpdir(),'research-protocols-'));
const requests=[];
let responseType='';
const server=createServer(async(req,res)=>{
  let bytes='';for await(const chunk of req)bytes+=chunk;
  const body=JSON.parse(bytes),claude=req.url.endsWith('/messages');
  requests.push({url:req.url,headers:req.headers,body});
  const {input}=JSON.parse(body.messages.at(-1).content);
  let answer;
  if(input.materials)answer={notes:input.materials.map(({id})=>({id,claim:'配对观察',limit:'当前样本'})),select:['PROTOCOL'],synthesis:'先比较逐对差异。'};
  else if(input.notes)answer={entries:input.notes.map(note=>({id:note.id,...sampleKnowledge(note),kind:'方法记录',tags:['配对']}))};
  else if(input.goal)answer={question:'耗时差异如何？',rationale:'各自计算差值。',support:'多数下降',oppose:'多数上升',uncertain:'方向混合',expectations:input.requirements.map(r=>({key:r.key,expect:r.question}))};
  else answer={answer:'本次读取完成'};
  const text=responseType==='malformed'?'bad':JSON.stringify(answer);
  if(responseType==='denied'){res.writeHead(401).end();return;}
  res.writeHead(200,{'content-type':'application/json','request-id':'local-receipt'});
  res.end(JSON.stringify(claude ? {type:'message',model:body.model,role:'assistant',
    content:[{type:'thinking',thinking:'not returned'},{type:'text',text}],
    usage:responseType==='missing'?{output_tokens:2}:{input_tokens:7,cache_read_input_tokens:3,cache_creation_input_tokens:5,output_tokens:2},
    stop_reason:responseType==='truncated'?'max_tokens':'end_turn'
  } : {model:body.model,choices:[{finish_reason:'stop',message:{content:text}}],usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15}}));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port+'/v1';
const env={RESEARCH_CONFIG_DIR:dir};
const request={role:'director',task:'按目录提交 JSON',input:{directory:[]}};
try{
  // An existing saved connection gains the picker without moving credentials into storage.
  const presets=globalThis.ResearchProviderPresets;
  const old={id:'old',provider:'kimi',base:presets.kimi.base,model:presets.kimi.model,protocol:presets.kimi.protocol};
  const state=new Map([['profiles',JSON.stringify({rows:[old],defaultId:'old'})]]);
  const profiles=createModelProfiles({getItem:k=>state.get(k),setItem:(k,v)=>state.set(k,v)},presets,'profiles');
  assert(modelGroups(profiles,presets,'highspeed').get(presets.kimi.name).some(row=>row.model==='kimi-k3.1-pro-highspeed'));
  const otherId=await profiles.save({...old,base,model:'gateway-only',token:'private-picker-credential'});
  await profiles.markUsed(otherId);await profiles.toggleFavorite('old');profiles.reload();
  const grouped=modelGroups(profiles,presets);
  assert.equal(grouped.get('收藏')[0].id,'old');assert.equal(grouped.get('最近使用')[0].id,otherId);
  assert(!state.get('profiles').includes('private-picker-credential'));
  await profiles.removeService(row=>serviceKey(row)===serviceKey(old));
  assert(!modelGroups(profiles,presets,'highspeed').size);
  assert.equal(profiles.defaultProfile().id,otherId);assert.deepEqual(profiles.favorites(),[]);
  // Switch all the way through HTTP, including two credentials on one endpoint and model.
  {
    const storage={getItem:k=>state.get(k),setItem:(k,v)=>state.set(k,v)};
    const registry=createModelProfiles(storage,presets,'multi');
    let selected;
    const connections=createModelConnections(registry,config=>{selected=config;});
    const add=(suffix,token,use=true)=>connections.save({provider:'custom',protocol:'chat-completions',
      base:base+suffix,model:'same-id',connectionId:crypto.randomUUID(),token},{use});
    const a=await add('/a','first-local-secret');
    const b=await add('/b','second-local-secret');
    const c=await add('/b','third-local-secret',false);
    assert.notEqual(serviceKey(b),serviceKey(c));
    assert.notEqual(serviceTitle(b,presets,registry.list()),serviceTitle(c,presets,registry.list()));
    assert.equal(registry.defaultProfile().id,a.id);
    assert.equal(registry.recent()[0],b.id);
    assert.equal(connections.isActive(b),true);
    await registry.setDefault(c.id);
    assert.equal(connections.isActive(b),true);
    const receipt={projectId:'project',operation:'talk-id'};
    connections.bindTurn(receipt.projectId,receipt.operation);
    assert.equal(connections.automaticReview({...receipt,projectId:'elsewhere'}),null);
    assert.equal(connections.automaticReview({...receipt,operation:'unknown'}),null);
    const choices=modelGroups(registry,presets,'same-id');
    assert.equal([...choices.values()].flat().length,3);
    for(const [target,path,name] of [[null,'b','second'],[a,'a','first'],[c,'b','third'],[b,'b','second']]){
      if(target)assert.equal(await connections.select(target),true);
      assert(!Object.hasOwn(selected,'connectionId'));
      assert.equal(connections.automaticReview(receipt).token,'second-local-secret');
      await callRole(request,selected);
      const last=requests.at(-1);
      assert.equal(last.url,'/v1/'+path+'/chat/completions');
      assert.equal(last.headers.authorization,'Bearer '+name+'-local-secret');
    }
    assert(connections.containsSecret('pasted first-local-secret in this message'));
    assert(!state.get('multi').includes('local-secret'));
    await assert.rejects(connections.save({...c,model:'first-local-secret',token:'alternate'}),/密钥/);
    for(const change of [{provider:'anthropic'},{base:base+'/different'},{protocol:'anthropic-messages'},{connectionId:crypto.randomUUID()}]){
      assert.equal(await connections.select({...b,...change}),false);
      assert(connections.isActive(b));
    }
    const restored=createModelProfiles(storage,presets,'multi');
    assert.equal(restored.defaultProfile().id,c.id);
    const fresh=createModelConnections(restored,()=>assert.fail('no credentials after reload'));
    assert.equal(await fresh.select(b),false);
    assert.equal(fresh.current(),null);assert.equal(fresh.automaticReview(receipt),null);
    const swapped={projectId:'project',operation:'another-talk'};
    await connections.select(c);connections.bindTurn(swapped.projectId,swapped.operation);
    await connections.save({...c,token:'replacement-local-secret'});
    assert.equal(connections.automaticReview(swapped),null);
    await connections.select(b);
    const title=serviceTitle(c,presets,registry.list());
    await restored.removeService(row=>serviceKey(row)===serviceKey(a));
    registry.reload();connections.prune();
    assert(connections.isActive(b));
    assert.equal(serviceTitle(registry.list().find(r=>r.id===c.id),presets,registry.list()),title);
    await restored.removeService(row=>serviceKey(row)===serviceKey(b));
    registry.reload();connections.prune();
    assert.equal(selected,null);assert.equal(connections.tokenFor(b),undefined);
    assert.equal(connections.automaticReview(receipt),null);
    assert(await connections.select(c));
    assert.equal(serviceTitle(connections.current(),presets,registry.list()),title);
    const preset=await connections.save({...old,connectionId:crypto.randomUUID(),token:'official-credential'});
    const sibling=[...modelGroups(registry,presets,'highspeed').values()].flat()[0];
    assert.equal(sibling.connectionId,preset.connectionId);
    assert(await connections.select(sibling));
    assert.equal(selected.token,'official-credential');
    const refused=createModelProfiles({getItem:()=>null,setItem:()=>{throw Error('storage full');}},presets);
    const pageOnly=createModelConnections(refused,()=>{});
    await pageOnly.save({...old,token:'page-local-secret'});
    assert(refused.temporary());refused.reload();
    assert(pageOnly.isActive(refused.list()[0]));
  }
  {
    const model={},permissions=new Map([['p',model]]),talk={id:'p',action:'talk'};
    const submit=(send,body=talk,config=model)=>admitWithReview(send,body,permissions,config);
    for(const code of ['project_busy','stale_project']){
      await assert.rejects(submit(()=>{throw Object.assign(Error('rejected'),{code});}),/rejected/);
      assert.equal(permissions.get('p'),model);
    }
    const read=payload=>payload.reviewAfterClose;
    assert.equal(await submit(read,{...talk,action:'advance'}),undefined);
    assert.equal(await submit(read,talk,{}),undefined);
    assert.equal(await submit(read),true);assert.equal(await submit(read),undefined);
    permissions.set('p',model);
    await assert.rejects(submit(()=>{throw Error('missing acknowledgement');}),/missing acknowledgement/);
    assert.equal(await submit(read),undefined);
  }
  assert.equal(await configuredModel(env),null);
  const official=resolveModelConfig({RESEARCH_PROVIDER:'anthropic',RESEARCH_MODEL:'my-claude'});
  await connectModel(official,{ANTHROPIC_API_KEY:'official-private'});
  assert.equal(official.token,'official-private');
  official.base=base;
  await connectModel(official,{ANTHROPIC_API_KEY:'official-private',RESEARCH_API_KEY:'legacy-only'},()=> 'different-host-private');
  assert.equal(official.token,'different-host-private');
  const answers=['custom','2',base,'research-chat'];
  const chosen=await chooseModel({env,ask:()=>answers.shift()});
  assert.equal(chosen.protocol,'anthropic-messages');
  const creds={...env,RESEARCH_BASE_URL:base,RESEARCH_PROTOCOL:'anthropic-messages',RESEARCH_MODEL:'research-chat',RESEARCH_API_KEY:'messages-credential'};
  await connectModel(chosen,creds);
  const result=await callRole(request,chosen),first=requests.at(-1);
  assert.equal(first.url,'/v1/messages');assert.equal(first.headers['x-api-key'],creds.RESEARCH_API_KEY);
  assert.equal(first.headers.authorization,undefined);assert.equal(first.headers['anthropic-version'],'2023-06-01');
  assert.match(first.body.system,/科研负责人/);assert.deepEqual(first.body.messages.map(m=>m.role),['user']);
  assert.equal(first.body.response_format,undefined);assert.equal(first.body.model,'research-chat');
  assert.equal(result.data.answer,'本次读取完成');assert.equal(result.usage.total_tokens,17);
  assert.equal(result.usage.input_tokens,7);assert.equal(result.requestId,'local-receipt');
  const gateway=new URL('/anthropic',base).href;
  await callRole(request,{...chosen,base:gateway});
  assert.equal(requests.at(-1).url,'/anthropic/v1/messages');
  await callRole(request,{...chosen,base:gateway+'/v1/messages'});
  assert.equal(requests.at(-1).url,'/anthropic/v1/messages');
  const file=JSON.parse(await readFile(modelConfigPath(env)));assert.deepEqual(Object.keys(file).sort(),['base','model','protocol','provider']);
  assert.equal((await configuredModel(env)).token,null);
  for(const [mode,why] of [['denied',/401/],['truncated',/输出预算/],['malformed',/有效的 JSON/]]){
    responseType=mode;await assert.rejects(callRole(request,chosen),why);
  }
  responseType='missing';
  assert.deepEqual((await callRole(request,chosen)).usage,{output_tokens:2,completion_tokens:2});
  responseType='';
  const other=resolveModelConfig({...creds,RESEARCH_PROTOCOL:'chat-completions',RESEARCH_BASE_URL:base+'/chat/completions',RESEARCH_MODEL:'my-chat-model'});
  await connectModel(other,creds,()=> 'chat-credential');
  assert.equal(other.token,'chat-credential');
  const cc=await callRole(request,other),last=requests.at(-1);
  assert.equal(last.url,'/v1/chat/completions');assert.equal(last.headers.authorization,'Bearer chat-credential');
  assert.equal(last.headers['x-api-key'],undefined);assert.equal(last.body.model,'my-chat-model');
  assert.equal(last.body.messages[0].role,'system');assert.deepEqual(last.body.response_format,{type:'json_object'});assert.equal(cc.usage.total_tokens,15);
  const project=await loadProject(fileURLToPath(new URL('../examples/paired-latency/project.json',import.meta.url)));
  for(const model of [other,chosen]){
    const flow=createWorkflow({model,experiment:project.experiment});
    await flow.step({papers:project.papers,goal:project.goal});
    await flow.step();await flow.step();
    assert.equal(flow.phase,'awaiting_approval');
    assert.equal(flow.snapshot().audit.length,3);
    assert(!JSON.stringify(flow.snapshot()).includes(model.token));
  }
  assert.throws(()=>resolveModelConfig({RESEARCH_PROVIDER:'custom',RESEARCH_BASE_URL:base}),/模型 ID/);
  assert.throws(()=>resolveModelConfig({RESEARCH_PROTOCOL:'invalid'}),/协议/);
  console.log('通过 · 两种协议经真实本机 HTTP 读取、登记、提案；密钥隔离、配置恢复、计量及错误边界。模型答复由本地协议服务生成。');
}finally{
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
