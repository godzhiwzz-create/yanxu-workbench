import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {mkdtemp,cp,mkdir,readFile,writeFile,rm,rename,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zipDirectory} from './zip-directory.mjs';
import {build} from 'esbuild';
import {writePromptWorkspace,writeBootstrapText} from './prompt-hosts.mjs';
import {createRequire} from 'node:module';
import {copyPublicFile, publicFiles, publicPath} from './public-files.mjs';
import {writeHomepage} from './homepage.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),dist=join(root,'dist'),site=join(dist,'workbench');
// An OS-backed transaction releases the build lock even if a cold-starting process exits.
await mkdir(dist,{recursive:true});
const buildLock=new DatabaseSync(join(dist,'.channels.sqlite'));
buildLock.exec('PRAGMA busy_timeout=120000; BEGIN IMMEDIATE');
try{
 const alreadyBuilt=process.argv.includes('--if-needed') && existsSync(join(site,'public','index.html'));
 if(!alreadyBuilt)await buildChannels();
}finally{buildLock.close();}

async function buildChannels(){
const stage=await mkdtemp(join(tmpdir(),'yanxu-delivery-')),pack=join(stage,'host'),web=join(stage,'public');
const read=async p=>readFile(await publicPath(p),'utf8');
async function put(path,text){await mkdir(dirname(path),{recursive:true});await writeFile(path,text);}
const files=directory=>publicFiles.filter(path=>path.startsWith(directory+'/'));
try{
 await mkdir(web);
 await writePromptWorkspace(pack);
 await writeBootstrapText(pack,join(stage,'start-team.txt'));
 const zip=join(stage,'codex-prompts.zip');await zipDirectory(pack,zip);
 if(process.argv.includes('--sync-workflow')){
  await cp(pack,join(root,'workflow'),{recursive:true});
  const downloads=join(root,'downloads');
  await mkdir(downloads,{recursive:true});
  await cp(join(stage,'start-team.txt'),join(downloads,'yanxu-start.txt'));
  await cp(zip,join(downloads,'yanxu-workflow.zip'));
 }
 await cp(zip,join(web,'codex-prompts.zip'));await cp(zip,join(web,'research-team.zip'));await copyPublicFile('LICENSE',join(web,'license.txt'));
 const convert=s=>s.replaceAll('.mjs\x27','.js\x27').replaceAll('.mjs"','.js"');
 const workspace=convert(await read('web/index.html'));
 await put(join(web,'workbench.html'),workspace);
 await put(join(web,'index.html'),workspace);
 await copyPublicFile('web/knowledge-ui.css',join(web,'knowledge-ui.css'));
 await copyPublicFile('web/work-panel.css',join(web,'work-panel.css'));
 await copyPublicFile('web/experiment-board.css',join(web,'experiment-board.css'));
 await put(join(web,'experiment-board.js'),convert(await read('web/experiment-board.mjs')));
 await copyPublicFile('web/vault.css',join(web,'vault.css'));
 await copyPublicFile('web/project-home.css',join(web,'project-home.css'));
 await copyPublicFile('web/chat.css',join(web,'chat.css'));await copyPublicFile('web/style.css',join(web,'style.css'));
 await put(join(web,'research-turn.js'),convert(await read('web/research-turn.mjs')));
 for(const path of files('web/widgets').filter(p=>p.endsWith('.mjs'))){
  await put(join(web,path.slice(4,-4)+'.js'),convert(await read(path)));
 }
 await put(join(web,'inspector.js'),convert(await read('web/inspector.mjs')));
 await put(join(web,'host.js'),convert(await read('web/host.mjs')));
 await put(join(web,'answer-actions.js'),convert(await read('web/answer-actions.mjs')));
 await put(join(web,'run-diagnostics.js'),convert(await read('web/run-diagnostics.mjs')));
 await put(join(web,'composer-files.js'),convert(await read('web/composer-files.mjs')));
 for(const name of ['composer-drafts','paired-import'])
  await put(join(web,name+'.js'),convert(await read('web/'+name+'.mjs')));
 await put(join(web,'goal-controls.js'),convert(await read('web/goal-controls.mjs')));
 await put(join(web,'preferences.js'),convert(await read('web/preferences.mjs')));
 for(const name of ['model-connections','model-services','model-profiles','model-picker'])
  await put(join(web,name+'.js'),convert(await read('web/'+name+'.mjs')));
 await put(join(web,'workbench-options.js'),convert(await read('web/workbench-options.mjs')));
 for(const name of ['session-sidebar','workspace-navigation','project-home'])
  await put(join(web,name+'.js'),convert(await read('web/'+name+'.mjs')));
 await put(join(web,'workspace.js'),convert(await read('web/workspace.mjs')));
 for(const path of files('app/workflow')){
  if(!/\.(mjs|js|md)$/.test(path))continue;
  let body=await read(path);
  if(path==='app/workflow/roles/knowledge/AGENTS.md')body=body.replace('(paper-reading-workflow.md)','(paper-reading-workflow.txt)');
  if(path.endsWith('role-policy.mjs'))body=body.replaceAll('AGENTS.md','AGENTS.txt').replaceAll('paper-reading-workflow.md','paper-reading-workflow.txt');
  await put(join(web,path.slice(4).replace(/\.mjs$/,'.js').replace(/\.md$/,'.txt')),convert(body));
 }
 for(const name of ['experiment.js','workspace-sessions.js'])await copyPublicFile('app/'+name,join(web,name));
 const require=createRequire(import.meta.url);
 const bundle=await build({metafile:true,absWorkingDir:root,external:['./knowledge-ui.js'],entryPoints:{'knowledge-ui':await publicPath('web/knowledge-ui.mjs'),vault:await publicPath('web/vault.mjs'),'research-graph':await publicPath('app/research/graph.mjs'),markdown:await publicPath('web/markdown.mjs')},bundle:true,platform:'browser',format:'esm',target:'es2022',outdir:web,minify:true,legalComments:'eof'});
 const packages=new Set();
 for(const input of Object.keys(bundle.metafile.inputs)){
  const name=input.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
  if(name)packages.add(name);
 }
 const notices=[];
 for(const name of [...packages].sort()){
  const directory=resolve(root,'node_modules',name);
  for(const file of (await readdir(directory)).filter(f=>/^(?:license|licence|notice)(?:$|\.)/i.test(f))){
   notices.push(name+' / '+file+'\n'+await readFile(join(directory,file),'utf8'));
  }
 }
 await put(join(web,'framework-licenses.txt'),notices.join('\n\n'));
 await copyPublicFile('app/research/literature.mjs',join(web,'literature.js'));
 for(const [name,target] of [['legacy/build/pdf.min.mjs','pdf.mjs'],['legacy/build/pdf.worker.min.mjs','pdf.worker.mjs'],['LICENSE','pdf-license.txt']]){
  await cp(require.resolve('pdfjs-dist/'+name),join(web,target));
 }
 await writeHomepage(join(web,'about'),'app');

 await mkdir(site,{recursive:true});
 const incoming=await mkdtemp(join(site,'build-'));try{
  await cp(web,join(incoming,'public'),{recursive:true});await rm(join(site,'public'),{recursive:true,force:true});await rename(join(incoming,'public'),join(site,'public'));
 }finally{await rm(incoming,{recursive:true,force:true});}
 const kit=join(stage,'knowledge-ui');await mkdir(kit);
 for(const name of ['knowledge-ui.js','knowledge-ui.css','markdown.js','framework-licenses.txt'])await cp(join(site,'public',name),join(kit,name));
 await copyPublicFile('docs/knowledge-ui.md',join(kit,'README.md'));
 await copyPublicFile('LICENSE',join(kit,'LICENSE'));
 await cp(join(root,'node_modules/fuse.js/LICENSE'),join(kit,'Fuse-LICENSE'));
 await zipDirectory(kit,join(stage,'knowledge-ui.zip'));
 await cp(join(stage,'knowledge-ui.zip'),join(dist,'knowledge-ui.zip'));
 await cp(zip,join(dist,'研序-Codex提示词.zip'));
 await cp(zip,join(dist,'研序-跨宿主科研班底.zip'));
 await cp(join(stage,'start-team.txt'),join(dist,'研序-一份提示词启动班底.txt'));
 console.log('已生成跨宿主科研班底 ZIP、单文件启动提示词及工作台静态资源。');
}finally{await rm(stage,{recursive:true,force:true});}
}
