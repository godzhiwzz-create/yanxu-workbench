import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';

import '../app/workflow/provider-presets.js';
export const providers = globalThis.ResearchProviderPresets;
export const modelConfigPath = (env=process.env)=>join(env.RESEARCH_CONFIG_DIR || join(homedir(),'.yanxu'),'model.json');
export function hasExplicitService(env=process.env){
  return ['RESEARCH_PROVIDER','RESEARCH_BASE_URL','RESEARCH_MODEL','RESEARCH_PROTOCOL'].some(k=>env[k]?.trim());
}

function baseUrl(value) {
  let url;
  try {url=new URL(value);} catch {throw Error('请填写有效的 API 地址。');}
  const localHttp=url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if((url.protocol!=='https:' && !localHttp) || url.username || url.password || url.search || url.hash)throw Error('服务地址须使用 HTTPS（本机可用 HTTP），且不含账号、查询参数或片段。');
  return url.href.replace(/\/+$/,'');
}
function validatePublicFields(base,model){
  if(!model || model.length>256 || /[\r\n]/.test(model))throw Error('请填写此服务支持的模型 ID。');
  if(/\bsk-[a-z0-9_-]{12,}|\bBearer\s/i.test(base+' '+model))throw Error('服务地址和模型 ID 中不能包含密钥。');
}

// Existing headless calls without options retain their former default.
// An explicit custom URL never silently inherits another provider's model name.
export function resolveModelConfig(env=process.env){
  const endpoint=env.RESEARCH_BASE_URL?.trim();
  const base=endpoint?baseUrl(endpoint):null;
  const explicit=env.RESEARCH_PROVIDER?.trim().toLowerCase();
  const protocol=env.RESEARCH_PROTOCOL?.trim().toLowerCase();
  const inferred=base && Object.keys(providers).find(id=>providers[id].base===base);
  const provider=explicit || inferred || (base?'custom':protocol==='anthropic-messages'?'anthropic':'deepseek');
  if(!Object.hasOwn(providers,provider))throw Error('未知模型服务。可选 '+Object.keys(providers).join('、')+'。');
  const preset=providers[provider], transport=protocol || preset.protocol;
  if(!['chat-completions','anthropic-messages'].includes(transport))throw Error('协议可选 chat-completions 或 anthropic-messages。');
  if(!base && !preset.base)throw Error('自定义网关需要 API 地址。');
  const model=env.RESEARCH_MODEL?.trim() || preset.model;
  validatePublicFields(base || preset.base,model);
  return {provider,base:base || preset.base,model,protocol:transport,token:null,researchRun:true};
}
export async function loadSavedProfile(env=process.env){
  let text;
  try{text=await readFile(modelConfigPath(env),'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}
  const p=JSON.parse(text);
  if(!p?.provider || !p.base || !p.model || !p.protocol)throw Error('保存的模型设置不完整，可使用 --configure 重新配置。');
  return resolveModelConfig({RESEARCH_PROVIDER:p.provider,RESEARCH_BASE_URL:p.base,RESEARCH_MODEL:p.model,RESEARCH_PROTOCOL:p.protocol});
}
export async function configuredModel(env=process.env){
  if(hasExplicitService(env))return resolveModelConfig(env);
  return (await loadSavedProfile(env)) || null;
}
export async function promptLine(prompt,{hidden=false}={}){
  const output=hidden?new Writable({write(_chunk,_encoding,done){done();}}):process.stdout;
  const io=createInterface({input:process.stdin,output,terminal:!!process.stdin.isTTY});
  if(hidden)process.stderr.write(prompt+'\n');
  try {
    const answer=await Promise.race([io.question(hidden?'':prompt),new Promise(resolve=>io.once('close',()=>resolve(null)))]);
    if(answer===null)throw Error('输入已结束。');
    return answer.trim();
  } finally {io.close();}
}
const liveKeys = new WeakMap();
export async function connectModel(config,env=process.env,ask=promptLine){
  const audience=(config.protocol || 'chat-completions')+' '+config.base;
  if(config.token && (!liveKeys.has(config) || liveKeys.get(config)===audience)){
    liveKeys.set(config,audience);return config;
  }
  config.token=null;
  const preset=providers[config.provider];
  let token;
  if(preset?.key && config.base===preset.base && config.protocol===preset.protocol)token=env[preset.key];
  if(!token && env.RESEARCH_API_KEY){
    const target=resolveModelConfig(env);
    if(target.base===config.base && target.protocol===config.protocol)token=env.RESEARCH_API_KEY;
  }
  if(!token)token=await ask('请输入 '+new URL(config.base).host+' 的 API Key（隐藏输入）',{hidden:true});
  token=token.trim();
  if(!token || /[\r\n]/.test(token))throw Error('请提供所选服务的密钥。');
  config.token=token;
  liveKeys.set(config,audience);
  return config;
}
