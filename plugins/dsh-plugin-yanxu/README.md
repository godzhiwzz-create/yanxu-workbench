<p align="center">
  <img src="https://raw.githubusercontent.com/godzhiwzz-create/yanxu-workbench/main/plugins/dsh-plugin-yanxu/assets/icon.png" alt="研序" width="86">
</p>

# 研序 · DeepSeek Harness 科研团队

**在原对话里讨论研究，让四位主管在独立会话里接手具体工作。** 输入 `/yanxu`，研序会在本地工作区建立科研负责人、知识主管、实验主管、资源主管和项目管理主管。已有团队会接回原会话。沿用 DSH 的模型和权限，无需再启动研序 App。

[安装与建队](#安装与建队) · [看一次论文核对](#从论文到一条可以引用的结论) · [工单与验收](#负责人如何委派) · [数据范围](#数据和验证范围) · [社区市场](https://awesome-dsh-plugin.com/zh/p/godzhiwzz-create/yanxu-workbench--plugins-dsh-plugin-yanxu/)

**Yanxu for DeepSeek Harness** · Run `/yanxu` in an empty workspace to start a research lead and four resumable sessions. Ask questions while the team checks papers or prepares experiments. Use `/yanxu status` to see assignments and reviews. Role prompts and status messages are in Chinese.

## 安装与建队

下载 [dsh-plugin-yanxu-0.1.1.tgz](https://github.com/godzhiwzz-create/yanxu-workbench/releases/download/dsh-plugin-yanxu@0.1.1/dsh-plugin-yanxu-0.1.1.tgz)，在下载目录打开终端。使用 DSH Web 时执行下面的命令。

```sh
dsh plugin --profile web add ./dsh-plugin-yanxu-0.1.1.tgz
```

桌面版请先完整退出应用，把 `web` 改为 `desktop`。安装后重新打开 DSH，选择一个本地空目录，配置好模型，在新会话发送 `/yanxu`。首次建队和后续对话会使用宿主的模型额度。需要 Node.js 24 或以上版本。

也可以在 DSH 开启「自定义插件索引」，进入「发现」添加以下地址，搜索「研序」并安装。用一种方式安装即可。

```text
https://raw.githubusercontent.com/godzhiwzz-create/yanxu-workbench/main/plugins/index.json
```

## 从论文到一条可以引用的结论

> 把扩散模型压到 4 至 8 步，LCM 和 DPM++ 怎么选？

**先讨论手头的证据。** 同一张表里，4 步和 8 步的排序相反。科研负责人直接查看原页，分开讨论两档预算。知识主管整理资料期间，研究者仍能在这里追问。

![科研负责人对比 LCM 与 DPM++ 在两档采样预算下的 CLIP 分数](https://raw.githubusercontent.com/godzhiwzz-create/yanxu-workbench/main/plugins/dsh-plugin-yanxu/assets/discussion.png)

**把比较条件和数字放在一起。** 原件、逐页文本和笔记留在项目里。岗位按需读到页，研究者可以单独打开知识主管会话，查看哪些观察有原文支持，哪些问题需要补实验。

![知识主管笔记保留表号、分辨率、各档分数及待验证的问题](https://raw.githubusercontent.com/godzhiwzz-create/yanxu-workbench/main/plugins/dsh-plugin-yanxu/assets/knowledge.png)

**沿原工单复核。** 主管把成果位置交回原会话。负责人核对原表和笔记，指出哪些话可以写进论文。用 `/yanxu status` 可以区分「已回报」和「已验收」。如果读数有误，负责人可以让同一位主管沿原单修订。

![科研负责人核对原文和笔记，展开工单 O1 的验收状态](https://raw.githubusercontent.com/godzhiwzz-create/yanxu-workbench/main/plugins/dsh-plugin-yanxu/assets/status.png)

三张截图录自 macOS 上的 DSH Web 0.3.0-rc.2，使用固定的离线模型回复演示。会话、PDF 读取、工单投递、进度保存和验收由宿主与插件执行。分数取自 [LCM 原论文第 7 页表 2](https://arxiv.org/pdf/2310.04378#page=7)，本示例没有运行图像生成实验。

## 从本地安装

解压 [yanxu-dsh.zip](https://github.com/godzhiwzz-create/yanxu-workbench/releases/download/dsh-plugin-yanxu@0.1.1/yanxu-dsh.zip)，保留整个 `dsh-plugin-yanxu` 目录，包括 `kit.json`。在终端进入解压后的上级目录。选择你实际使用的配置。桌面版要先启动过一次，再完全退出后安装。

```sh
# macOS 或 Linux 的 DSH Web
dsh plugin --profile web add "file:$PWD/dsh-plugin-yanxu"
# macOS 桌面版使用应用自带的 CLI
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add "file:$PWD/dsh-plugin-yanxu"
```

Windows PowerShell 已有 dsh 命令时，在上级目录执行下方命令。使用 Web 时将 desktop 改为 web。

```powershell
$bundle = (Resolve-Path -LiteralPath .\dsh-plugin-yanxu).Path
dsh plugin --profile desktop add "file:$bundle"
```

本地安装可能引用解压目录，使用期间请保留。插件属于宿主进程的可执行代码，仅安装可信版本。重新打开对应客户端。升级前先查在途任务，退出后卸载旧插件，将新版解压至新目录再安装。卸载用 `dsh plugin --profile web remove dsh-plugin-yanxu`，桌面版换用 desktop 与对应 CLI。卸载会停止后续检查，已有会话、项目文件和本机绑定仍保留，已启动作业需另行确认。

## 开始和续接

1. 打开本地空文件夹，使用能写当前工作区的普通会话。不要选源码目录。执行 `/yanxu`。插件只接受空目录或带标识的研序项目，默认使用项目内论文库。已有跨项目论文库请继续用原通道。
2. 插件创建四个独立会话。每岗各有两轮短问答，第二轮不附上首轮联络码，主管通过仅在核验时可用的 yanxu_confirm 工具提交原码。建队会用宿主模型额度。四岗均已就绪即可直接提研究问题。已完成的岗位再次启动时只检查原绑定。
3. 在负责人原会话输入 `/yanxu status` 可查状态。主管交回的是本岗的工作结果，科研负责人仍要核对原件才能给出结论。想追问某一岗位，可以直接打开该会话。已有论文可随时讨论，不必等后台全部登记。

例如，在建队完成后把两篇论文放进工作区，把你的问题发给负责人。

> 这两篇论文都说能省算力。请帮我查原表，比较它们的训练预算和单张推理延迟。先说目前能得出的判断，把可复查的证据整理进知识库。这轮不训练。

继续讨论时可以追问「原表到底测的是一张图，还是一批数据？」。用 `/yanxu status` 检查回报是否已验收。可以直接打开项目里的 `knowledge/README.md` 查看论文索引。

## 负责人如何委派

- `yanxu_start` 从当前会话取得工作区并保留负责人身份。四个会话来自宿主的工作区接口，插件从本机绑定查收件人。只有原负责人能通过工具派单。其他普通会话、子任务或项目内文件不能改写收件人。
- `yanxu_dispatch` 接收 `order`、`revision`、`roles` 和 `brief`。负责人决定目标、条件、岗位与证据要求。单号使用大写字母开头的短标识，如 O1。首版 v1，真实修订后递增。岗位可选 knowledge、experiment、resources、maintenance。正文只写授权范围内的委托。插件生成 `orders/O1/order.md`，后续版本保存在同一目录下，例如 `v2.md`。同版重试只查原进度。不要事先创建同名文件。
- `yanxu_status` 返回会话状态和最近的工单。queued 表示已入队，working 表示处理中，needs_input 表示宿主等待输入。replied 仅表示该轮收到有效文本，受阻也可回报。已收到的原回复存放在 `orders/O1/receipts/`。负责人接到汇总通知后回读结果与对应原件。主管在单目录中写交付文件，receipts/ 由宿主维护。如遇同名异稿，保留原稿，将实际消息写入带内容指纹的回执并交回该路径。reported 表示通知已交到负责人会话，此时显示「待验收」。实验结果的科学验收仍需在实验库留证。
- interrupted 表示回合中断，mixed 表示该轮还有其他提问，unknown 表示尚无法确认送达。受阻时插件会尝试单独通知负责人。先查原会话、原单和作业再决定下一步。权限、归档或项目身份有变化时保留原绑定。恢复原项目与权限后回到原会话，重新执行 `/yanxu`，不要在别处重新派同一作业。

## 三篇论文怎样共用阅读成果

负责人可以边讨论边派一张批量入库单。各岗用 `yanxu_paper` 读取项目内的文本型 PDF。空页码和空关键词给出目录，指定页码或关键词取原文片段。页码从 1 开始，直接读取时每次至多 6 页。摘录有长度上限，遇到截断就缩小页段。相同 PDF 由 SHA-256 识别，提取稿存为 `knowledge/sources/<指纹>/pages.txt`。原件变更会得到新的路径。提取稿只用于定位，旋转的图中文字附坐标。扫描页、排版错位或图例不清时要回到原图，不能据此猜读。

知识主管先写本篇节点、读者稿和证据，再用 `yanxu_checkpoint` 提交已保存的项目相对文件路径和至多 420 字的进度。一次可提交阶段草稿。工具内容的估算量超过 31,000 token 时只提醒保存。成功保存后，插件将此前成组的较大工具调用及结果换成操作索引，保留最近的接续说明。负责人和知识主管跨轮时也会收起较大的旧工具记录。原始宿主事件、用户提问、最终答复、工单和失败记录保留。这个阈值不限制单次模型请求大小，也不代表实际计费。

## 怎样核对和纠错

收到回报后由原负责人打开交付文件，使用 `yanxu_review` 记录决定、理由、成果路径和分原页的关键数字。每次验收记录原件与成果指纹。文本层缺值会记录验收受阻。再次提交验收时仍需核对有争议的原页。若值存在，还要人工或由负责人核对同一行、同一列、单位、样本和统计口径。同页出现两个数不能证明它们属于同一实验。没有数值的工作可传空核对列表。

- `accept` 表示负责人验收该版本。验收指向当时的文件内容，文件变化后状态会提示查新版，已发布条目交原知识主管按同单新版修订。
- `revise` 表示需要返工。说明疑点和证据位置，不给主管预填答案。用同一单号的下一版接续，保留旧回执和父版本。
- `blocked` 表示暂缺条件。补齐后可在该版登记新决定，之前的受阻记录仍保留。

## 数据和验证范围

新项目的项目标识与项目内库入口保存在 `.yanxu-project.json`。研究当前页可另写进展，不能通过改写当前页切换项目或论文库。旧项目继续核对原绑定。独立新单在正文里明确引用旧单版本（如 O1@v1），状态会显示引用关系，验收仍各自独立。

本机绑定和投递记录位于 DSH_HOME 下的 `yanxu/sessions.sqlite`，未设置时使用用户目录的 `.dsh/yanxu`。不把这个目录放入项目或提交仓库。换电脑只能从原件恢复研究记录，不能凭拷贝的文件继续投递到旧机器。不要在同一项目里同时运行插件和 Python 派单工具。

插件通过 DSH 访问当前项目及其绑定会话，写入工作区、项目内知识库、工单和本机 SQLite。PDF 文本提取在本地进行。模型在对话和工具调用中看到的内容可能经宿主发送给你配置的模型服务商。请在有权处理的工作区使用，避免把私密数据放进不受信任的模型上下文。插件没有独立账号、遥测或模型 API。关闭宿主后不会独立运行后台调度。

## 开源与验证

[源码与测试](https://github.com/godzhiwzz-create/yanxu-workbench/tree/main/plugins/dsh-plugin-yanxu)采用 MIT 许可。运行时代码是可直接加载的 ES 模块，安装期间无需编译或执行安装脚本。`kit.json` 包含建项用的工作流文本和路径校验清单，DSH 插件不调用其中的 Python 命令。两份 PDF.js 模块原样取自 [pdfjs-dist 6.5.438](https://www.npmjs.com/package/pdfjs-dist/v/6.5.438) 的 legacy/build 目录，适用随附的 [Apache 2.0 许可](pdf-license.txt)。

0.1.1 在 macOS 的 DSH Web 0.2.2-rc.5 与 0.3.0-rc.2 上使用离线模型验证了建队、重启接续、跨岗工具隔离和多岗回报。此前曾用真实模型抽测三篇公开论文的知识库登记和定点修订。真实论文测试未覆盖训练、远程机器或跨项目共享。其他宿主版本、桌面配置及 Windows 尚需单独验证。[DSH 官方 CLI 手册](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.zh.md)
