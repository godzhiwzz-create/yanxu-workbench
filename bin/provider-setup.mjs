import {mkdir,rename,writeFile,rm} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {providers,resolveModelConfig,modelConfigPath,promptLine} from './model-config.mjs';

export function modelLabel(config){
  return config ? [providers[config.provider]?.name || '兼容服务',config.model,new URL(config.base).host,config.protocol].join(' · ') : '尚未选择';
}
export async function chooseModel({previous,ask=promptLine,env=process.env}={}){
  const ids=Object.keys(providers);
  const labels=ids.map((id,index)=>(index+1)+'. '+providers[id].name);
  const input=await ask('模型服务　'+labels.join('　')+'\n选择编号或服务名'+(previous?'（回车沿用 '+providers[previous.provider].name+'）':'')+' › ');
  const id=ids[Number(input)-1] || (!input && previous?.provider) || ids.find(key=>providers[key].name.toLowerCase()===input.toLowerCase()) || input.toLowerCase();
  if(!Object.hasOwn(providers,id))throw Error('未选中模型服务，请填写菜单编号或服务名。');
  const defaults=previous?.provider===id ? previous : providers[id];
  const protocol=id==='custom' ? await ask('接口协议　1. Chat Completions　2. Anthropic Messages（回车沿用 '+defaults.protocol+'） › ') : '';
  const selected=({'1':'chat-completions','2':'anthropic-messages'})[protocol] || protocol || defaults.protocol;
  const base=await ask('API 地址'+(defaults.base?'（回车使用 '+defaults.base+'）':'')+' › ') || defaults.base;
  const model=await ask('模型 ID'+(defaults.model?'（回车使用 '+defaults.model+'）':'')+' › ') || defaults.model;
  const config=resolveModelConfig({RESEARCH_PROVIDER:id,RESEARCH_PROTOCOL:selected,RESEARCH_BASE_URL:base,RESEARCH_MODEL:model});
  for(const val of [previous?.token,...['RESEARCH_API_KEY',...ids.map(key=>providers[key].key).filter(Boolean)].map(k=>env[k])]){
    if(val && (config.base.includes(val) || config.model.includes(val)))throw Error('模型设置中不能保存密钥。');
  }
  const path=modelConfigPath(env);
  await mkdir(dirname(path),{mode:0o700,recursive:true});
  const tmp=path+'.'+randomUUID()+'.pending';
  const publicConfig={provider:id,protocol:config.protocol,base:config.base,model:config.model};
  try{await writeFile(tmp,JSON.stringify(publicConfig,null,2)+'\n',{mode:0o600,flag:'wx'});await rename(tmp,path);}
  finally{await rm(tmp,{force:true});}
  return config;
}
