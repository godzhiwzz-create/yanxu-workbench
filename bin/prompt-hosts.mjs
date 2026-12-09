// All host definitions delegate to the same portable rule files.
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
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
      '/AGENTS.md 和 ' + guide + '。沿委托人的原工单办理，在实际目标库和工单写入可回读的结果。回主会话只给结论、引用、缺口和接手人。';
    const markdown = '---\nname: ' + name + '\ndescription: ' + description + '\n---\n\n' + instructions + '\n';
    for (const host of ['claude', 'qoder', 'codebuddy']) {
      await put('.' + host + '/agents/' + name + '.md', markdown);
    }
    // Keep model, permission and tool choices with the host.
    await put('.codex/agents/' + name + '.toml', 'name = "' + name +
      '"\ndescription = ' + JSON.stringify(description) + '\ndeveloper_instructions = ' + JSON.stringify(instructions) + '\n');
  }
}

// A single attachable text also works in hosts without ZIP import.
export async function writeBootstrapText(root, target) {
  const header = '请将下面的科研班底安装在当前获准的项目目录，随后由主会话担任科研负责人。每个文件条目的 path 是相对路径，content 是应写入的 UTF-8 原文。创建缺失文件；已有研究的索引、岗位配置、原件、工单和当前页须保留，冲突时沿用已有入口，必要时把班底放入独立子目录。只在这一目录安装，保留点目录。逐个核对实际落盘内容。宿主保护自身配置目录时，尊重权限：先用通用独立任务按 team.md 选择本岗规约，继续能完成的研究；报告哪些原生岗位文件未安装。需要具名注册时使用已配齐入口的发行 ZIP。按实际宿主加载对应入口，若需新会话才能发现岗位则说明。核对两库、四个主管以及负责人入口后，继续研究者本轮问题。以后按需读文件。';
  const files = [];
  async function visit(relative) {
    const entries = await readdir(join(root, relative), {withFileTypes: true});
    for (const entry of entries.sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
      const path = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await visit(path);
      else files.push({path, content: await readFile(join(root, path), 'utf8')});
    }
  }
  await visit('');
  await writeFile(target, header + '\n\n' + JSON.stringify(files, null, 2) + '\n');
}
