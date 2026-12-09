import {intakeLibrary,publishKnowledge} from './shared-knowledge.mjs';
import {readFile,mkdir} from 'node:fs/promises';
import {writeFileSync,renameSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createWorkflow,needsResolution} from '../app/workflow/engine.mjs';
import {loadPapers} from './reading-inputs.mjs';
import {loadProject} from './project-inputs.mjs';
import {connectModel,resolveModelConfig,configuredModel} from './model-config.mjs';
import {collectLibrary} from '../app/workflow/library-intake.mjs';
import {callRole} from '../app/workflow/model.mjs';
import {lockRun} from './run-lock.mjs';

const flags = {
  project:{type:'string'},ask:{type:'string'},resume:{type:'string'},resolution:{type:'string'},
  out:{type:'string'},approve:{type:'boolean'},help:{type:'boolean'},amend:{type:'string'},
  correct:{type:'string'},next:{type:'boolean'},key:{type:'string'},revision:{type:'string'},
  library:{type:'string',multiple:true},goal:{type:'string'}
};
const help = [
  'node bin/research.mjs --project project.json [--out run.json] [--library 既有运行.json ...]',
  'node bin/research.mjs --resume run.json --ask "继续讨论的科学问题"',
  'node bin/research.mjs --resume run.json --project project.json  # 给待数据提案补充实验批次并重新冻结',
  'node bin/research.mjs --resume run.json [--amend 要求.txt [--key 已有要求编号] | --approve | --correct 勘误.txt | --next | --resolution 补件.txt]',
  'node bin/research.mjs --out 新运行.json [--goal 研究目标]  # 附带的历史示例',
  'npm start -- --configure 可选服务/协议/模型，也可设置 RESEARCH_PROVIDER、RESEARCH_PROTOCOL、RESEARCH_BASE_URL 与 RESEARCH_MODEL，RESEARCH_API_KEY 或隐藏输入提供凭据。',
  '修订、勘误与确认可带 --revision 预期版本。每一步保存，可从记录继续。'
].join('\n');
const root = fileURLToPath(new URL('..',import.meta.url));
function validate(values) {
  if (values.resume && values.out) throw Error('请单独指定 --out 或 --resume。');
  const actions = ['amend','correct','next','ask','resolution','approve'].filter(k=>values[k]!==undefined && values[k]!==false);
  if (actions.length>1) throw Error('修订、讨论、补件、进入下一轮与确认须分别执行。');
  if (actions.some(k=>k!=='approve') && !values.resume) throw Error('这一步需要用 --resume 指定已有运行。');
  if (values.ask!==undefined && (!values.ask.trim() || values.project)) throw Error('讨论请使用 --resume 记录 --ask "科研问题"。');
  if (values.resume && (values.goal || values.library)) throw Error('目标和复用的论文库在创建运行时指定。');
  if (values.key && !values.amend) throw Error('--key 需与 --amend 配合使用。');
  if (values.revision && (!/^[1-9]\d*$/.test(values.revision) || !Number.isSafeInteger(Number(values.revision)) || !(values.amend || values.correct || values.approve))) {
    throw Error('--revision 需与修订、勘误或确认配合，填写正整数。');
  }
}
async function priorLibrary(paths) {
  const prior = await Promise.all(paths.map(async file=>{
    const value=JSON.parse(await readFile(file,'utf8'));
    const cp=value.format==='yanxu-research/2'?value.actions?.findLast(a=>a.type==='run')?.checkpoint:value;
    if(cp?.format!=='research-flow/1')throw Error('指定的论文库文件没有正式运行记录。');
    return cp;
  }));
  return collectLibrary(prior);
}

export async function runResearchCommand(values,{modelConfig,log=console.log}={}) {
  if (values.help) {log(help);return;}
  validate(values);
  const project = values.project ? await loadProject(values.project) : null;
  if (project && values.goal && project.goal!==values.goal.trim()) throw Error('--goal 和项目清单的目标不同。');
  const directory = values.project ? dirname(resolve(values.project)) : root;
  const path = resolve(values.resume || values.out || resolve(directory,'runs','research-'+Date.now()+'.json'));
  await mkdir(dirname(path),{recursive:true});
  const release=lockRun(path+'.lock');
  try {
    const existing=await readFile(path,'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(values.resume && !existing)throw Error('找不到待恢复的运行。');
    if(!values.resume && existing)throw Error('该运行文件已存在，使用 --resume 继续。');
    const checkpoint=existing?JSON.parse(existing):null;
    if(checkpoint?.agentSession)throw Error('这份研究仍有待回单的岗位。请回到原宿主会话完成当前交付，再通过独立 API 继续。');
    const acceptedMaterials = checkpoint?.database?.orders?.find(o=>o.id==='K1')?.sourceRefs;
    if (checkpoint && project) {
      if (!Object.hasOwn(checkpoint,'experiment') || (checkpoint.goal && checkpoint.goal!==project.goal) ||
          (acceptedMaterials && !isDeepStrictEqual(acceptedMaterials,project.papers))) {
        throw Error('清单和待恢复运行的研究目标或材料不同，请选取原清单。');
      }
      if (checkpoint.phase!=='awaiting_data' && project.experiment && !isDeepStrictEqual(project.experiment,checkpoint.experiment)) {
        throw Error('已冻结的实验输入不同，请使用原项目清单或单独恢复已保存的运行。');
      }
    }
    if(checkpoint)publishKnowledge(checkpoint,path);
    const needsPapers=(!checkpoint || ((checkpoint.phase==='intake'||checkpoint.handoff?.resumePhase==='intake') && !checkpoint.intakeMaterials));
    if (needsPapers && checkpoint && Object.hasOwn(checkpoint,'experiment') && !project) throw Error('请用 --project 提供建立此运行的项目材料。');
    const papers=needsPapers ? (project?.papers || await loadPapers(!checkpoint)) : undefined;
    const explicit=await priorLibrary(values.library || []);
    const library=papers?intakeLibrary({papers,sharedRefs:project?.sharedRefs},explicit):[];
    const actionText=values.amend||values.correct;
    const text=actionText?(await readFile(actionText,'utf8')).trim():null;
    if(actionText&&!text)throw Error('修订或勘误的文件不能为空。');
    let resolution=values.resolution?(await readFile(values.resolution,'utf8')).trim():null;
    if(values.resolution&&(!resolution||!needsResolution(checkpoint?.phase)))throw Error('补件须针对等待补件的岗位、资源核查或科学验收，且内容不能为空。');
    let model=modelConfig;
    const invoke=async request=>{
      if(!model){
        model=await configuredModel();
        if(!model && process.stdin.isTTY){
          const {chooseModel}=await import('./provider-setup.mjs');model=await chooseModel();
        }
        model ||= resolveModelConfig();
      }
      return callRole(request,await connectModel(model));
    };
    function save(state) {
      // A graceful signal can only release the run lock before or after this commit.
      const temporary = path+'.'+randomUUID()+'.pending';
      const json = JSON.stringify(state,null,2)+'\n';
      try {
        writeFileSync(temporary,json,{mode:0o600,flag:'wx'});
        renameSync(temporary,path);
        publishKnowledge(state,path);
      } catch (e) {
        if (e.code!=='EEXIST') rmSync(temporary,{force:true});
        throw e;
      }
    }
    if (values.ask) {
      const {discussResearch}=await import('../app/workflow/discuss.mjs');
      const state=await discussResearch(checkpoint,{question:values.ask.trim(),model,invoke});
      await save(state);
      log(state.discussionLog.at(-1).answer);
      return {path,state};
    }
    const w=createWorkflow({checkpoint,model,invoke,onCheckpoint:save,...(!checkpoint && project?{experiment:project.experiment}:{})});
    if(actionText || values.next){
      if(values.amend && w.phase!=='awaiting_approval')throw Error('提案需处于待确认状态，才能修改回报要求。');
      if((values.correct||values.next) && w.phase!=='next_proposal')throw Error('这一步需要已归档的实验和下一步提案。');
      const rounds=checkpoint.experiment?.batches?.length ?? 2;
      if(values.next && checkpoint.round>=rounds)throw Error('已完成现有实验批次，继续实验需要新的独立输入。');
      const revision=values.revision?{expectedRevision:Number(values.revision)}:{};
      const command=values.next?{nextRound:true}:values.amend?{amendment:{text,...(values.key?{key:values.key}:{}),...revision}}:{correction:{text,...revision}};
      await w.step(command);
    } else while (w.phase!=='next_proposal') {
      if (w.phase==='awaiting_data') {
        if (!project?.experiment) {
          if(values.approve)throw Error('当前提案缺少实验数据。请在原项目清单添加 experiment 与 CSV，使用 --resume 和 --project 补入后确认。');
          break;
        }
        if (values.approve)throw Error('请先用 --resume 和 --project 补入数据并查看新版本，再单独 --approve。');
        log('awaiting_data → '+await w.step({experiment:project.experiment}));
        break;
      }
      if (needsResolution(w.phase) && !resolution)break;
      if (w.phase==='awaiting_approval' && !values.approve)break;
      const prior=w.phase, approving=prior==='awaiting_approval' && !!values.approve;
      const phase=await w.step({papers,library,goal:prior==='intake'?(project?.goal||values.goal):undefined,approve:approving,
        expectedRevision:approving && values.revision?Number(values.revision):undefined,resolution});
      resolution=null;
      log(prior+' → '+phase);
    }
    const state=w.snapshot();
    log('记录 '+path+'\n阶段 '+w.phase+'，已验证岗位调用 '+state.audit.length+' 次');
    if (['awaiting_approval','awaiting_data'].includes(w.phase) && state.outputs.plan) log('研究问题 '+state.outputs.plan.question);
    if (w.phase==='awaiting_data') log('已保存暂定提案。可继续讨论，或在清单补齐实验 CSV 后使用 --resume 和 --project。');
    if (needsResolution(w.phase) && state.handoff)log(state.handoff.role+' → '+state.handoff.nextOwner+'：'+state.handoff.reason+'。下一动作 '+state.handoff.nextAction);
    if (w.phase.endsWith('_hold'))throw Error('工作流已保留阻塞原因，请查看记录。');
    return {path,state};
  } finally {release();}
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  Promise.resolve().then(()=>runResearchCommand(parseArgs({options:flags}).values)).catch(e=>{
    console.error(e.code?.startsWith('ERR_PARSE_ARGS')?'参数格式无效。请用 --help 查看命令。':e.message);
    process.exitCode=1;
  });
}
