#!/usr/bin/env node
import http from 'node:http';
import {execFile,execFileSync} from 'node:child_process';
import {mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {openProjectStore} from '../app/opencode/project-store.mjs';
import {createWorkbenchRuns} from '../app/opencode/workbench-runs.mjs';
import {openHostJobs} from '../app/opencode/host-jobs.mjs';
import {createEnvironmentJobAdapter,decorateProjectJobs} from '../app/opencode/workbench-jobs.mjs';
import {createScientificPythonJob} from '../app/opencode/scientific-python-job.mjs';
import {createWorkbenchHttp} from '../app/opencode/workbench-http.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),web=join(root,'dist','workbench','public');
if(!existsSync(join(web,'index.html')))execFileSync(process.execPath,[join(root,'bin','build-channels.mjs'),'--if-needed'],{stdio:'inherit'});
const home=resolve(process.env.YANXU_OPENCODE_HOME||join(homedir(),'.yanxu','opencode'));
mkdirSync(home,{recursive:true,mode:0o700});process.umask(0o077);
process.env.YANXU_LIBRARY_DIR||=join(home,'library');
if(process.platform==='darwin'&&!process.env.HTTPS_PROXY&&!process.env.https_proxy){
 try{const config=execFileSync('/usr/sbin/scutil',['--proxy'],{encoding:'utf8'});
  if(/HTTPSEnable : 1/.test(config)){const host=config.match(/HTTPSProxy : ([\w.-]+)/)?.[1],port=config.match(/HTTPSPort : (\d+)/)?.[1];
   if(host&&port)process.env.HTTPS_PROXY='http://'+host+':'+port;
  }
 }catch{}
}
process.env.NO_PROXY=[process.env.NO_PROXY,'localhost','127.0.0.1','::1'].filter(Boolean).join(',');
if(process.env.HTTPS_PROXY||process.env.https_proxy)http.setGlobalProxyFromEnv?.();
let origin;
const store=openProjectStore(home);
process.once('exit',()=>store.close());
const getOrigin=()=>origin;
const pythonHost={
 getProject(id){
  const project=store.get(id);
  return project&&decorateProjectJobs(project,hostJobs,{evidence:false});
 },
 readEnvironmentReceipt:(id,job,attempt)=>hostJobs.readReceipt(id,job,attempt)
};
const hostJobs=openHostJobs({home,readDirection:store.researchDirection,adapters:[
 createEnvironmentJobAdapter({getProject:id=>store.get(id)}),
 createScientificPythonJob(pythonHost),
 createScientificPythonJob(pythonHost,{diagnostic:true})
]});
const runs=createWorkbenchRuns({store,home,getOrigin,hostJobs});
const server=createWorkbenchHttp({home,web,store,runs,getOrigin,hostJobs});
server.listen(Number(process.env.PORT||18731),'127.0.0.1',()=>{
 origin='http://127.0.0.1:'+server.address().port;
 console.log('研序 OpenCode 工作台 '+origin);
 if(process.platform==='win32'&&process.argv.includes('--open')){
  execFile('rundll32.exe',['url.dll,FileProtocolHandler',origin],{windowsHide:true},error=>{
   if(error)console.log('请在浏览器中打开 '+origin);
  });
 }
});
let closing=false;
async function stop(){
 if(closing)return;closing=true;const investigations=runs.shutdown();server.close();
 try{await Promise.allSettled([investigations,hostJobs.close()]);}finally{process.exit(0);}
}
process.once('SIGINT',stop);process.once('SIGTERM',stop);
