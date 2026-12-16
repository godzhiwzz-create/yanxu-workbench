# 在已有 Agent 里建立科研项目

研究者只需把 [START.md](../START.md) 的链接发到有文件权限的工作区。链接指定的版本同时提供角色、交接规则、模板和检查脚本。使用私有仓的前提是该宿主已获仓库读取权限。收到附件时也能用完整工作流 ZIP。主会话负责科学判断，子任务只拿到完成各自工作需要的材料。

## 取同一个提交的文件

启动链接推荐采用 `https://github.com/<owner>/<repo>/blob/<40 位提交号>/START.md`。使用 GitHub 中该文件的永久链接即可。仓库根目录服务于产品开发，研究项目只需要 `workflow/` 的内容。

- **已连接 GitHub。** 通过授权连接读出 `workflow/yanxu-kit.json`。取其 `files` 的键，以 `workflow/` 为前缀按原提交逐个读原文。支持工具间传值的宿主可把每次返回的 `content` 直接写入临时目录。路径必须是清单内的相对文件名，不允许绝对路径、上级目录、反斜杠和链接。保留点目录和清单，按 UTF-8 和 LF 换行核对 SHA-256。不要把令牌、私库内容或大段编码文本输出给用户。插件能读私库时，终端无需再登录。
- **终端已有 Git 权限。** 下面给出了等价操作，Agent 在授权目录外的临时空间取包。地址和提交从链接解析并核实，目标用用户指定的绝对路径。通过参数传递，避免拼接执行任意 URL 片段。

```sh
stage="$(mktemp -d)" || exit 1
git init -q "$stage" &&
git -C "$stage" remote add origin "$repo" &&
git -C "$stage" fetch --depth=1 --filter=blob:none origin "$sha" &&
test "$(git -C "$stage" rev-parse FETCH_HEAD)" = "$sha" &&
git -C "$stage" checkout FETCH_HEAD -- workflow &&
python3 -I -B "$stage/workflow/setup.py" init "$target"
```

Windows 可用 `py -3 -I -B`，指向同一脚本与目录。已有干净检出时直接从该提交的 `workflow/setup.py` 安装。使用脚本前核对提交来源及内容，清单用于识别混版与损坏。临时文件仅清理由本次取包创建的内容。宿主不能运行脚本时，在空目录按相同清单写入并逐个核对，或直接打开工作流 ZIP 的解压目录。

## 谁维护哪份信息

| 入口 | 写入者 | 接手方式 |
| --- | --- | --- |
| `handoff.md` | 科研负责人 | 读项目标识、论文库入口、当前判断、授权和原单。保持一屏。 |
| `knowledge/README.md` 或绑定的共享索引 | 库的知识主管 | 任何岗可直查。按版本定位证据，复用读本，按原出处交回引用。 |
| `orders/<id>/order.md` | 科研负责人 | 同一成果只开一单。主单留意图、预期、改判条件、放行和验收。 |
| 同目录独立岗位回执 | 各自接单岗 | 可并行写代码与查资源。阻碍和补件沿原单返回，原岗复核后继续。 |
| `experiments/README.md` | 实验主管 | 核对编号、尝试、协议和原行。真实失败也归档，按可比条件回链论文。 |
| `workspace/` | 本轮参与岗 | 只放在用材料和草稿。重要产物由持有岗移交正式档案。 |

共享库可以由研究者明确指定，首次建项目时用 `--library` 传入已有索引文件或含 README.md 的目录。只读取入口以检查可访问性，不把已有库内容复制到项目。相同索引可以供多个项目使用，各项目保留独立标识、实验和工单。安装不会授予额外目录写入权限。

## 检查与接续

`python3 -I -B setup.py check "<研究项目根>"` 检查文件、项目标识和论文库入口。返回的 `customized` 用于核对定制，`needs_identity` 表示模板仍待分配身份，`missing_bindings` 列出未落盘的宿主声明，`delegation` 为 `not_probed`。建队时在 `init` 命令末尾加 `--host codex`（或 `claude`、`qoder`、`workbuddy`），逐一验证四个独立会话。失败仍保留已安装项目、原单与已验证会话。已安装的用户可在项目根直接用 `python3 -I -B team.py connect --host codex`。详见[项目启动说明](../workflow/README.md)。

- 同一提交重复初始化会核查现有项目。安装中断后用同一提交和目录重试，`.yanxu-installing.json` 保存本次安装身份。若只有受保护的岗位目录未能写入，可用通用任务继续研究。在宿主允许后用原模板再执行一次初始化，仅补缺失的声明。
- 已有项目沿用当前页和工单。旧版库绑定可能在 `team.md`。升级、恢复缺失的档案、重绑共享库分别处理，安装器不会替换研究记录或自动合并不同版本。
- [Codex 项目规约](https://developers.openai.com/codex/guides/agents-md/)在会话启动时载入。[项目岗位](https://developers.openai.com/codex/subagents/)由 `.codex/agents/` 定义。若当前会话尚未发现具名岗位，显式读取规约并用通用子任务办理。新会话从实际项目根开启，按宿主自身的信任与权限设置重新发现。宿主没有委派能力时，准确说明当前由主会话承担的部分。
- 关闭客户端后是否继续运行由宿主决定。恢复时检查在途作业和最新原单，避免重复开跑。没有原件和验收依据时保留实际进度。

## 宿主接入依据

- [Codex CLI](https://developers.openai.com/codex/noninteractive/) 的 JSON 事件提供线程身份，使用 exec resume 指定原线程。[子代理](https://developers.openai.com/codex/subagents/)由宿主管理，提供的操作取决于客户端。
- [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) 支持独立会话和指定 ID 恢复。原生 [Subagents](https://code.claude.com/docs/en/sub-agents) 的子任务身份与 CLI 会话分开。
- [Qoder CLI](https://docs.qoder.com/cli/cli-reference) 与 [IDE 子代理](https://docs.qoder.com/zh/extensions/subagent)、[桌面智能体](https://docs.qoder.com/zh/qoder/custom-agents)具有不同入口。命令分发脚本存在时仍需实际核对 CLI 是否能启动和登录。
- [WorkBuddy Code CLI](https://www.codebuddy.cn/docs/cli/reference) 可以指定 ID 继续，实测须检查结果事件及空输出。[Agent Teams](https://www.codebuddy.cn/docs/cli/agent-teams) 成员不随负责人会话恢复，重新进入时逐岗复验。

启动协议和手动接续见[会话管理](../workflow/sessions.md)。验证包括连续两次独立投递、身份与历史匹配、同一岗位并发冲突及失败恢复。此检查无法证明宿主允许执行实验或后台常驻。只读的 `setup.py check` 没有对话副作用。

开发者在干净的源码目录编辑 `host/codex/`、`app/workflow/roles/` 和生成器。新源文件登记到 `bin/source-files.txt`。用 `node bin/build-channels.mjs --sync-workflow` 更新发行副本，再跑 `npm run test:prompts`。该同步命令只用于产品源码。
