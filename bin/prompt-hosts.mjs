// All host definitions delegate to the same portable rule files.
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';

import {copyPublicFile, publicFiles, publicPath} from './public-files.mjs';

export async function writePromptWorkspace(target) {
  for (const path of publicFiles.filter(path => path.startsWith('host/codex/'))) {
    await copyPublicFile(path, join(target, path.slice('host/codex/'.length)));
  }
  await copyPublicFile('LICENSE', join(target, 'LICENSE'));
  const modules = await readFile(await publicPath('docs/modules.md'), 'utf8');
  const guide = modules.split('## 需要时再展开的交接细节')[1].split('## 共享知识库的读写')[0].trim();
  await writeFile(join(target, 'guide.md'), '# 交接细节\n\n' + guide + '\n');
  const prefix = 'app/workflow/roles/';
  for (const path of publicFiles.filter(path => path.startsWith(prefix) && path.endsWith('.md'))) {
    const dest = join(target, 'rules', path.slice(prefix.length));
    await mkdir(dirname(dest), {recursive: true});
    const rule = await readFile(await publicPath(path), 'utf8');
    await writeFile(dest, rule.replaceAll('../../../../docs/modules.md', '../../guide.md'));
  }
  await writeHostBindings(target);
  const files = Object.create(null);
  for (const {path, content} of await workspaceEntries(target)) {
    files[path] = createHash('sha256').update(content.replaceAll('\r\n','\n')).digest('hex');
  }
  await writeFile(join(target, 'yanxu-kit.json'), JSON.stringify({format:'yanxu-workflow/1', files}, null, 2) + '\n');
}

const roles = {
  knowledge: ['知识主管，独立维护论文库，负责入库、补读、纠错和实验关联。', 'knowledge/README.md'],
  experiment: ['实验主管，负责实验实现、子单验收和实验库归档。', 'experiments/README.md'],
  resources: ['资源主管，负责配置项目环境、验证目标设备、传输监测和产物回收。', 'host-guide.md'],
  maintenance: ['项目管理主管，负责文件归属、索引导航、引用修复和流程维护。', 'team.md']
};

export async function writeHostBindings(root) {
  async function put(path, content) {
    await mkdir(dirname(join(root, path)), {recursive: true});
    await writeFile(join(root, path), content);
  }
  await put('CLAUDE.md', '@AGENTS.md\n');
  await put('.codebuddy/CODEBUDDY.md', '在项目根目录先读取 AGENTS.md，按其中的主会话与受派岗位约定工作。\n');
  for (const [role, [description, guide]] of Object.entries(roles)) {
    const name = 'research-' + role;
    const instructions = description + '\n从工作区根目录读取 rules/AGENTS.md、rules/' + role +
      '/AGENTS.md 和 ' + guide + '。从 handoff.md 核对项目标识和论文库入口。只处理本次委托。文件型工单先读 orders/<单号>/order.md，只在同目录的 ' + role +
      '.md 记录本岗认领、阻碍与交付，业务产物归各自的库。受阻时立即回报影响，解除后在原单接续。只读任务直接回复。向主会话交结论、引用、缺口和接手人。';
    const markdown = '---\nname: ' + name + '\ndescription: ' + description + '\n---\n\n' + instructions + '\n';
    for (const host of ['claude', 'qoder', 'codebuddy']) {
      await put('.' + host + '/agents/' + name + '.md', markdown);
    }
    // Keep model, permission and tool choices with the host.
    await put('.codex/agents/' + name + '.toml', 'name = "' + name +
      '"\ndescription = ' + JSON.stringify(description) + '\ndeveloper_instructions = ' + JSON.stringify(instructions) + '\n');
  }
}

async function workspaceEntries(root) {
  const files = [];
  async function visit(relative) {
    const entries = await readdir(join(root, relative), {withFileTypes: true});
    for (const entry of entries.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const path = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await visit(path);
      else files.push({path, content: await readFile(join(root, path), 'utf8')});
    }
  }
  await visit('');
  return files;
}

// A single attachable text also works in hosts without ZIP import.
export async function writeBootstrapText(root, target) {
  const header = '请在获准的研究目录启动研序。下面是相对路径和 UTF-8 原文。保留点目录，先写到独立临时目录，按其中 README.md 的方式用 setup.py init 加当前 --host 安装并独立启动知识、实验、资源、项目管理四个主管会话。按 sessions.md 补齐仅有原生工具的宿主。每岗用真实 ID 再次投递、逐一核验，不能用岗位定义代替建队。只能写文件时直接在空目录建立工作区。保留已有配置、库、原单和当前页。读取项目 AGENTS.md 与 handoff.md，按 README.md 核实实际委派能力。主会话接任科研负责人，继续本轮问题。';
  const files = await workspaceEntries(root);
  await writeFile(target, header + '\n\n' + JSON.stringify(files, null, 2) + '\n');
}
