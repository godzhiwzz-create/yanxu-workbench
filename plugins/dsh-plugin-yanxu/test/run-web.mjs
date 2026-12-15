// Run the installed bundle in fresh DSH Web processes. All three share only
// the test profile and temporary home. The slash command starts a new project.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const bundle = fileURLToPath(new URL('../', import.meta.url));
const driver = fileURLToPath(new URL('./web-driver.mjs', import.meta.url));
const desktop = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const bin = process.env.DSH_BIN || (existsSync(desktop) ? desktop : 'dsh');
const root = mkdtempSync(join(realpathSync(tmpdir()), 'yanxu-dsh-'));
const cwd = join(root, 'work');
const patch = join(root, 'offline.yml');
const env = {
  PATH:process.env.PATH, LANG:'en_US.UTF-8', CI:'1', HOME:join(root, 'user'),
  TMPDIR:join(root, 'tmp'), DSH_HOME:join(root, 'harness'), YANXU_TEST_ROOT:root,
  DSH_TELEMETRY_DISABLED:'1', DSH_TELEMETRY_MODE:'DISABLED', DO_NOT_TRACK:'1', OTEL_SDK_DISABLED:'true'
};

function cli(args, failure) {
  const result = spawnSync(bin, args, {cwd, env, encoding:'utf8', timeout:45000, stdio:['ignore','pipe','pipe']});
  assert(result.status === 0, failure);
  return result.stdout.trim();
}

async function run(phase) {
  const resultFile = join(root, phase + '.json');
  const child = spawn(bin, ['--profile','web','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'], {
    cwd:phase==='command' ? join(root,'command') : cwd,
    env:{...env, YANXU_TEST_PHASE:phase}, stdio:['ignore','pipe','pipe']
  });
  // The CLI may print a one-time Web URL. Never forward its logs or save them.
  let logs = '', stopping = false, interrupted = false;
  for (const stream of [child.stdout,child.stderr]) stream.on('data', chunk => { logs += chunk; });
  function interrupt() {
    interrupted = true;
    child.kill('SIGTERM');
  }
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const watch = setInterval(() => {
    if (!stopping && existsSync(resultFile)) {
      stopping = true;
      child.kill('SIGTERM');
    }
  }, 100);
  const deadline = setTimeout(() => child.kill('SIGKILL'), 45000);
  try {
    const [code,signal] = await once(child, 'close');
    assert(!interrupted, '验收已中断');
    assert(!/entr(?:y|ies) did not activate|failed to load/i.test(logs), 'DSH 有插件加载失败');
    assert(existsSync(resultFile), 'DSH 验收进程未按时返回结果 · ' + phase);
    const result = JSON.parse(readFileSync(resultFile, 'utf8'));
    assert(result.ok, phase + ' · ' + result.failure);
    assert(code === 0 || (stopping && signal === 'SIGTERM'), 'DSH 未正常关闭');
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    clearInterval(watch);
    clearTimeout(deadline);
  }
}

try {
  assert(existsSync(join(bundle, 'package.json')), '插件目录缺少 package.json');
  for (const path of [cwd,env.HOME,env.TMPDIR,env.DSH_HOME]) mkdirSync(path);
  const version = cli(['--version'], '无法运行 dsh，请检查 DSH_BIN 或本机安装');
  cli(['plugin','--profile','web','add',process.env.YANXU_TEST_PACKAGE || 'file:' + bundle], '未能在临时 Web 配置安装研序插件');
  const profile = JSON.parse(readFileSync(join(env.DSH_HOME, 'profiles/web/package.json'), 'utf8'));
  assert(profile.dsh.profile.bundles.includes('dsh-plugin-yanxu'), '插件没有加入 Web 配置');
  const disabled = ['llm-deepseek','llm-deepseek-account','llm-pi-ai','session-title-llm',
    'desktop-product-telemetry','product-analytics','hmr'];
  writeFileSync(patch, JSON.stringify([
    ...disabled.map(id => ({id,disabled:true})),
    {id:'agent-default-model',config:{provider:'offline',model:'local'}},
    {insert:[{id:'yanxu-test-driver',name:driver}]}
  ]));
  await run('first');
  await run('restart');
  mkdirSync(join(root,'command'));
  await run('command');
  console.log('通过 · DSH Web ' + version + ' 模拟模型，工具和命令启动、五个独立会话、四岗重启接续、双岗两版聚合回报，同版不重发。');
} finally {
  rmSync(root, {recursive:true, force:true, maxRetries:3});
}
