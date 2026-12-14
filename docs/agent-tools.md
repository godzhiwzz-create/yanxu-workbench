# 产品内 Agent 的工具接口

本机工作台启动一次科研对话时，会为该轮分配一组工具，连同项目、取消信号、进度回调、保存函数和当前问题一起交给 OpenCode。工具通过 MCP 发现和调用，输入约束和处理函数在同一处注册。浏览器集成方使用[工作台公共 API](workbench-api.md)。

## 一轮调用

1. 调度器为本轮生成临时凭据，并建立该项目的工具集合。MCP 地址为本机 `/internal/tools`。调用方使用本轮 Bearer 凭据，运行结束后调度器移除凭据。
2. OpenCode 通过 `tools/list` 读取该轮实际可用的名称、描述和输入 JSON Schema，再用 `tools/call` 提交 `name` 与 `arguments`。负责人在 OpenCode 中看到 `yanxu_` 前缀，实验岗的专属连接使用 `experiment_`，资源岗使用 `resource_`。MCP 协议中的名称见下表。
3. 工作台按同一份 Zod 定义校验工具参数。同一岗位连接上的工具处理器按提交顺序更新项目，开始时报告当前工具名。一次失败后，同轮后续请求仍可继续。独立的论文批次和其他项目各有自己的调用队列。
4. 工具成功时通过 `content[0].text` 交付序列化的 JSON，业务失败时返回 `isError: true` 和可读原因。模型按返回的引用继续取证，调度器在提交研究答复时核对引用。岗位产生的工单及阅读交付由对应领域模块保存。

### 按需发现

本机工作台的负责人会话默认直接列出讨论、阅读、委派和目标等常用能力。已有方案、作业或挂件时也会直接给出相关工具。其余工具在 `describe_tool` 的 `name` 枚举中，使用未加 MCP 前缀的原名。先传 `{"name":"put_widget"}` 查看说明与参数，随后向 `use_tool` 提交 `{"name":"put_widget","args":{"id":"compare","title":"比较条件","fields":[{"label":"计算预算","value":"待确定"}]}}`。工具是否可用由本岗位在当前回合实际注册的能力决定。回执、计时和错误仍记在原工具名下。批次汇报、独立主管及使用完整目录的客户端沿用各自的注册表。

## 出错后怎样接续

| 收到的信号 | 岗位下一步 |
| --- | --- |
| `invalid_arguments`，`execution: not_started` | 调用尚未进入执行队列。根据 `fields` 和 `issues` 给出的字段位置、类型或范围修正参数，再提交。未声明的顶层字段也会阻止执行。错误详情只给工具契约中的名称和约束。 |
| 排队期间连接断开 | 宿主在轮到该请求时跳过它，活动记录显示「本次尚未执行」。连接已断开时，调用方可能收不到这条回执。 |
| `transport_timeout` 或 `transport_disconnected`，`execution: started`、`receipt: unconfirmed` | 上游未返回完整结果。先查当前项目的原单、作业或已存阅读进度，再决定接续位置。调用方与宿主失联时，活动记录也会标明回执连接中断。 |

运行时展开「执行诊断」可以查看最近进展中的异常。回答完成后，「研究过程」收起时只标用时，展开可查工具记录和引用核验结果。「答复引用待核」单独列出，不计入工具异常次数。每项诊断显示发生时间、岗位、工具、失败阶段和接续办法。错参只展示契约中允许的字段位置及类型。复制诊断摘要只包含这些诊断字段，旧会话缺少细节时注明记录范围。

普通讨论可以直接回答。负责人根据已读材料说明判断，标明摘要能支持的范围，决定结论的细节再按页或段核对。仅涉及论文证据的讨论中，若部分引用无法核实，工作台按段落和列表项剔除有问题的内容，重新核验其余文字并注明缺口。缺少具体引文时，能保留的分析会标为初步判断。系统不会把打开过的论文自动补作论据。涉及实验回执、授权或派单的答复仍按原规则核验。

## 可用能力

下表列出工具的常用字段。完整参数见该岗位本轮的 `tools/list`。

| MCP 工具 | 常用输入 | 返回结果与作用 |
| --- | --- | --- |
| `lookup` | `query`，可选 `unitOffset`、`offset`、`experimentOffset` | 问题单元、论文、实验各有独立游标，单页最多 3、20、5 项。保持检索词，用 `nextUnitOffset`、`nextOffset`、`nextExperimentOffset` 继续。实验涵盖正式实验和本机开放实验。 |
| `search_papers` | `query` | 检索公开来源并记录候选，返回候选 ID、出处、摘要预览及开放 PDF 标记。 |
| `read_paper` | `key`，可选 `view`（ `overview` 或 `receipt`）或 `pages`、`scopes`、`offset`，可选 `archive: "project"` | 选择材料时，概览仅用本地题录和已有索引摘要，带来源的摘要节选有固定引用。上传 PDF 的转录另按页读取。 按项目材料或候选 ID 读取相同材料的当前有效版。按共享版号读取该版。返回已读范围、阅读判断及可回读位置，有勘误时附所据原段和前版，历史版附后续版号。点名页码或分段可在登记前直接取得原行、位置和可引用的 ref，按 nextOffset 续取。连接中断后，用原 `key` 和 `view: "receipt"` 可在本地核对本岗当轮是否仍在读取、原件、待归档草稿与断线后的阅读目录。项目最多保存最近 16 笔断线回执索引，每笔最多列 6 个引用。每笔包含岗位及 `receiptId`，可用诊断中的编号定位单次调用。后台调查和拟单返回的 `storage: "session"` 目录仅在该岗位会话中可查，跨轮按实际交回的证据接续。目录仅列固定引用和读取范围，用 `read_evidence` 取回所需原段。负责人只传 `key` 时，未登记的材料可能触发同步精读。原段续读按 `nextArguments` 保留范围。新精读稿满足公开原件身份、每页有文本、交付和引用核对时，自动交知识主管。返回 `registration` 表示已有排队记录，入库以 K1 验收为准。设置 `archive: "project"`、上传件、只读节选、摘要及暂停项目均不自动归档。分类未通过时沿原稿调用 `import_paper` 续办。 |
| `import_paper` | `key` | 将阅读成果交知识主管归档，需要时补齐阅读。返回项目内读本和分段引用目录。相同材料已在后台办理且没有可复用的登记结果时，返回 `status: "in_progress"`。 |
| `queue_papers` | `keys`、`titles` 均可选 | 用候选或项目材料编号指定论文，也可提供完整题名。合计最多 50 项。同名候选按来源选定编号，空数组接续已有清单。保存后立即交后台办理。回执确认清单已保存，逐篇登记结果从 `project_state.paperQueue` 查看。 |
| `search_discussion` | 可选 `query`（关键词或 Q 编号）、`offset`、`scope` | 默认查全部，可按本会话 current、阶段判断 notes、接续摘录 prior 筛选。用 `read_evidence` 回读，科学结论需回原始证据。 |
| `record_research_note` | `judgement`、`counterevidence`、`next`，可选 `evidence` | 三段各 350 字以内，最多四项本轮读到的引用。留下完整的当前判断，注明接手人。按原发言与内容去重，旧判断可按阶段回读。 |
| `list_saved_evidence` | 可选 `query`、`offset` | 浏览会话已保存的论文原段和实验引用，返回标题、定位、引用和下页位置。 |
| `read_evidence` | `refs`，可选 `fullResult` | 主机作业的大型结果默认给出结构摘要，指定 `fullResult: true` 可回读完整结果。 每次回读 1 至 6 个引用，返回带规范引用的证据内容。跨项目论文用固定版次，如 `X:library/<版次>/<范围>`。本次全部读回并保存后再计入可引用集合。 |
| `inspect_experiment_attempt` | `query` 或 `projectId`、`resource`，可选 `ref`、`offset` | 显式查询已有执行回执和原表的待验尝试，也可从工单取回原行及协议。每个引用都保留项目、工单及取证时验收状态。正式实验目录照常只列已归档实验。 |
| `read_archived_experiment` | `run`、`experiment`，可选 `ref`、`offset` | 用目录返回的完整标识。正式实验按协议、原始行与 `observationRef` 查勘误版本。本机开放实验返回运行状态、验收、回执和产物目录，可传产物名 `ref` 及 `startLine`、`limit` 定位原行。 |
| `request_environment` | 新申请传 `purpose`，可带 `packages`、`torchChannel`、`targetDevice`。接续只传 `ref` | 科研负责人或实验主管委派资源岗。请求先保存为 `planning` 环境单，再探测主机和拟定依赖。约定 GPU 时传 `targetDevice: cuda`，软件源可独立选择。拟案中断或失败后按原 ENV 编号恢复。 |
| `read_environment` | 可选 `ref` | 三岗均可查本机订单。纯标准库实验可复用已探测的系统 Python，或用空包清单建立项目环境。传环境单号能回读授权范围、项目解释器引用，以及包版本、实际设备或受阻环节。`verify: true` 登记一次后台复核，返回当前工单状态。实测结束后按尝试号读取新回执。 |
| `inspect_python_host` | 空对象 | 资源岗只读探测 Python、venv、pip、显卡和磁盘。 |
| `list_host_jobs` | 空对象 | 当前宿主登记的能力、负责岗位与项目作业状态。 |
| `report_work_status` | state、reason，可选 nextAction | 实验与资源主管可在绑定的开放委托上立即回报阻塞或解除；负责人和看板可沿同一单号查到。 |
| `delegate_research` | `assignments` 内含岗位、目标、可选证据和 `attemptKey`，可选 `mode` | 独立调查选 `background`，每项先返回工单引用。岗位在独立会话查资料、读原文或核设备，报告挂回原问题和派单时的方向版。需要当场用到回单或办理写入操作时，沿用 `sync`（默认）。每批 1 至 16 项，同岗按序、两岗可并行。同一轮重送相同内容复用原单。 |
| `stop_research_delegation` | 后台调查的完整 `ref` | 负责人可以单停本项目的一项调查。排队的单可以直接取消，已开始的单在执行退出后标记停止，已交付的回报仍可回读。 |
| `consult_colleague` | `goal`、可选 `evidenceRefs` | 实验岗和资源岗直接向另一岗求证。相互等待时，先交回已掌握的事实。同一父单内重送遵循委托的复用规则，可用 `attemptKey` 区分新尝试。 |
| `submit_environment` | 用途、依赖、软件源、可选目标设备 | 资源岗直接登记项目环境并取得 ENV 编号。 |
| `submit_python_diagnostic` | 标题、诊断源码、环境、限时，可附输入和产物 | 资源岗可以提出自己的诊断方法，授权后执行并按尝试号查看结果。 |
| `request_scientific_job` | `purpose`、`initialAnswer`、`followUp`，可选 `plan`、`deliverable`、`mandateRef`、`attemptKey`（原补测失败后重新拟单）、`evidenceRefs`、`codeOrder`、`input`、`environmentRef` | 负责人依据当前研究者发言选 `return_result`（一次委托）或 `pursue_goal`（明确委托持续推进）；首次派发科研目标和交付约定，实验岗持续主责。按原目标补测传原 `mandateRef`；各次代码、运行和证据独立留存。研究者在实验岗拟单期间可继续讨论。 |
| `read_mandate_report` | `mandateRef`、`receiptRef` | 请主责实验岗按当前委托的实测尝试交回发现、缺口和建议。沿原单查同一份交付。 |
| `review_scientific_mandate` | `mandateRef`、`state`、`finding`、`receiptRef` | 负责人回读最新尝试，在原单登记验收通过（`accepted`）或待补测（`needs_work`）。 |
| `submit_python_job` | `title`、源码 `code` 或准备单 `codeOrder`、`input`、`environmentRef`、`timeoutSeconds`、`outputs` | 实验岗可传 `validateOnly: true` 试填源码和环境规格，宿主只返回校验状态。省略该字段即正式冻结清单，交负责人审阅。选 `system` 使用基础 Python，选已登记的 ENV 单使用项目依赖，环境就绪后运行。 |
| `request_host_job` | `capability`、`manifest` | 依据宿主公示的能力和本岗位权限登记后台作业。 |
| `read_job_artifact` | 作业、尝试号、文件名，可选读取范围 | 负责人、实验岗、资源岗按需读取已交付文本或 CSV 的原始记录，回执绑定文件指纹与读取位置。中途断开后需在本轮重新收到原行才能使用。 |
| `measure_artifact_pair` | `operation`、`left/right: {ref,row}`、可选 `precision` | 两侧 ref 来自本岗本轮成功回读的 JSON 产物，每个片段须覆盖完整目标对象，row 为原文件的 JSON Pointer。核对样本、设置、对象和原件指纹后计算 `xyxy_iou` 或 `numeric_difference`（右减左）。回执保留两侧对象和原值，可用 `read_evidence` 回查。 |
| `read_host_job` | 作业号或本项目 ENV 编号，可选 `attempt`、`includeManifest`、`fullResult` | 取冻结清单、进度或历史回执。采用科研回执格式的执行器用 `execution` 标明实跑环境和运行时，`delivery` 分别记录约定附加文件数、正式发布数和程序自报生成数。程序可在 `result.json` 填 `generatedFileCount` 或唯一非空文件名数组 `generatedFiles`，未报告或两者冲突时生成数为 null。 |
| `project_state` | 可选 `turn` 或 `paired` | 默认返回项目概况。交互岗位传 `Q2` 或 `current` 跟踪交接与回执。传 `paired:{}` 查批次目录，`paired:{batch:"A",sample:"s2"}` 取原行。目录和批内按 `offset` 翻页，每次至多 20 项。读到的 `X:paired-input/` 固定输入版本，仅代表研究者提供的数据。 |
| `inspect_project_records` | 可选 `scope`、`targets`（登记 PDF、独立附录或工单）、`recipient`、`assignment`，或 `orderId` | 委派维护岗核对指定对象，保留当轮委托和拟交收件人。明确要求全范围时可传 `wholeScope`。只传已有单号可续办或回读原报告。 |
| `inspect_local_hardware` | 空对象 | 采集工作台所在计算机的硬件、磁盘余量和内存快照。优先引用 `memorySummary`，遵循 `memoryGuidance`。 |
| `design_experiment` | 空对象 | 结合当前问题和项目材料形成带预期结果的提案，返回项目状态。 |
| `revise_metric_direction` | `planRef`、`better` | 配对提案按 `higher` 或 `lower` 重订指标与预期，负责人按新版决定是否派单。 |
| `manage_research_goal` | `action`，可选 `objective` | 负责人在研究者要求持续跟进时启用目标，也可按发言暂停或恢复。授权来源绑定实际发言。 |
| `update_research_goal` | `decision`、`note`，首轮登记 `criterion`，可选 `objective`、`completionMode`、`requirementItems`、`refs` | 目标、交付方式和验收范围在首次登记时确定。证据型完成须附本轮回读引用。省略 `requirementItems` 验收整个方向，填编号仅验收该版方向选中的条目，填 `[]` 可交付独立阶段成果。仅需草稿或建议可选 `text`，在会话中交付正文。整体验收检查本目标本版正式实测的最新交付，分项验收同时追溯已复核条目的来源。 |
| `record_direction` | `direction`、`mode`，可选 `limits` | 负责人依据本轮研究者发言记录方向和限制。项目范围为只讨论、仅准备、推进或暂停。调度器按最新决定处理排队与在途作业。 |
| `dispatch_plan` | `planRef`、`scope`，可选 `reason`、`approvalTurn` | 负责人选择给两岗派并行准备单或执行本版实验。工单记录方案、来源轮次与决定。 |
| `run_host_job` | 作业号或本项目 ENV 编号、`reason`，可附 `directionTurn`、`draftRef` 和依赖作业 | 默认绑定当前发言。负责人审阅本机作业，核准冻结清单与所选依赖，按实际就绪情况排队。轮次默认取当前研究者发言，也可指定当前预留轮号或可回查的研究者发言。中断重审时，独占稿可按作业号恢复。多稿共用清单时查 `read_host_job(includeManifest:true)` 的 `draftRefs`，明确指定本次审定的 `draftRef`。重试或恢复需绑定尝试号，主动停止后须有后续发言依据。 |
| `stop_host_job` | 作业 `id`、`reason` | 负责人停止指定作业，保存决定和当前尝试。 |
| `resolve_handoff` | `handoffRef`、`resolution`，可附 `refs`、`kind` | 负责人按当前待办交回办理决定。实际阻塞需可回读的依据；原岗在同一工单复核。 |
| `list_widgets` | 可选 `id` | 查看会话挂件目录，指定 ID 时读单张卡片。 |
| `put_widget` | `id`、`title`，可选正文、字段、位置、阶段 `stage`、状态 `state` | 可保存最多 64 行比较项，默认显示前 8 行，其余可展开。用稳定 ID 更新；阶段可取 explore、experiment、write、project；同一事项完成时标为 done，活跃时为 active。证据入口绑定本轮已读引用或卡上已有引用。 |
| `remove_widget` | `id` | 按 ID 撤下卡片，可重复调用。 |

## 工具分配和写入责任

科研负责人在交互轮使用负责人连接上的工具，由它结合研究问题选择检索、取证、汇报或派单。版本、授权来源及输入条件由实验领域模块在实际派单前校验。相同方案的准备操作可沿已有工单接续，用当前回执判断是否已交付。

实验和资源子会话可以查课题状态、共享论文与历史实验。库内缺材料时，两岗可在线检索公开论文、打开可获取的原件，按页或分段回读。成功取得的 PDF 可供后续登记复用，知识主管负责维护正式条目。实验产物也可以定位到具体作业、执行次数、文件和行。各岗在自己的上下文里取证，交接时可以只传问题和引用。负责人可按需打开原段。两岗处理带工具的委托时，与负责人沿用相同的 20 步单回合预算。

环境工单可以独立于实验提案发起。同一请求并发投递复用原编号。不同委托最终落到同一规格时，复用同一环境作业，此前取得的编号仍可查询。拟案或调度登记受阻时，原单保存原因、已知约束与接续方式。重复申请已就绪的配置会安排后台复核，排队期间可以继续讨论。单纯复核发现漂移时保留上次成功依据，报告当前阻塞；再次要求配置同一规格时，资源岗在当前授权内接续修复一次。主动停止的工单保留原状态，负责人依据停止后的恢复意图接续。授权绑定项目、安装目标、软件源和依赖清单，受理入口在工作台。科研负责人、独立实验岗和独立资源岗使用各自的工具连接与队列，实验岗派单时资源岗可以同时接手。各岗位接下来的任务只带最近几张 ENV 工单号和状态，需要解释器与自检数据再按编号取回。本机作业按 `X:host-job/<项目>/<作业>/<尝试次数>` 留下实测回执，旧环境回执继续沿原引用回读。研究备份可回看该次实测，移到另一台机器后需重新核实当前设备并取得配置授权。环境自检的结果与训练作业的观测各自归档。

负责人调用 `queue_papers` 后可继续查证和答复，无需等待整批入库或轮询进度。后台按提交顺序补全文、精读并交知识主管登记。同一轮重复提交相同条目只交接一次，追加材料独立排队。批次开始前重新核对候选来源和精读稿，跳过已有变化的条目，继续处理其余材料。后台已接手同一版本时，负责人用 `read_paper` 读取整篇会先复用已有成果，尚无成果时返回 `status: "in_progress"`。此时仍可按页或段核对关键论据。

逐篇状态留在知识库。已有完整首答时，负责人仅在研究者要求批量报告，或新证据能修正、限定、补充原判断时追加答复。无需补充时返回 `NO_UPDATE`，工作台不向对话插入进度消息。没有完整首答时，负责人可根据本批证据回应原问题。批次汇报只注册 `lookup`、`read_evidence` 和 `project_state`，证据回读限定为共享库的固定版本。直接调用该轮目录以外的工具会在 MCP 层失败。

在独立 App 中，阅读、知识、实验、资源和维护岗位各自通过岗位会话处理给定资料并交回结果。岗位获得完成当前委托所需的输入，宿主按岗位回执落库。可复制的 `workflow/` 交给外部 Agent 框架时，其宿主另行提供工具。在该形态中，角色分工和证据义务仍由共用的岗位文件说明。

## 维护入口

| 模块 | 维护内容 |
| --- | --- |
| [工具组装](../app/opencode/research.mjs) | 每轮组合各领域工具，持有本轮已供应的引用集合。 |
| [MCP 适配](../app/opencode/tool-server.mjs) | 统一注册、发现、参数校验接线、串行处理、错误和取消。 |
| [论文工具](../app/opencode/reading-tools.mjs) | 查库、公开文献检索、阅读交付、归档与批次接口。 |
| [证据工具](../app/opencode/evidence-tools.mjs) | 固定引用、实验原行、备份中证据的发现和回读。 |
| [环境委托与授权](../app/opencode/environment-tools.mjs) | 资源工单、岗位工具权限、确认和自检交付，调用本机项目环境执行器。 |
| [实验工具](../app/opencode/experiment-tools.mjs) | 方案与确认、资源核对、项目状态，调用已有领域引擎。 |
| [挂件工具](../app/opencode/widget-tools.mjs) | 挂件目录与修改接口，复用统一的挂件数据校验。 |

新增工具时，在对应模块用 `directorTool` 注册名称、简短使用说明、输入约束和处理函数。确实同时供批次汇报使用的能力用 `sharedTool`。同一运行中的工具重名会在组装时失败。对外可见集合由这次注册直接决定。

运行 `npm run test:opencode` 可通过真实 MCP 请求检查两类工具目录、无权调用、批次登记失败后的状态、证据回读以及 OpenCode 宿主接线。模型回复来自本机测试替身。

已授权的正式工单由调度器自动转交具名接手岗核对，有据的补件送回原岗接续。负责人可从 `project_state.handoff` 查接手人和依据，必要时用 `consult_handoff` 补办既有交接。

### 本机后台作业如何回到原对话

本机宿主把每次执行的终态写入作业库。打开项目时，工作台用 `GET /api/jobs/updates?id=项目` 读取这些事实。原派单操作、作业编号和尝试号共同确定回执挂在哪次对话。手动重跑有自己的授权来源。无法可靠归属的旧记录显示在项目级回执中。查看历史回执、材料或恢复工作台都不会启动执行。

迟于负责人答复的实验结果会自动回到原消息。有效模型连接可以通过 `POST /api/jobs/interpret` 解读原问题和该次回执的有限字段。科研负责人按主对话的证据规则检查输出，阅读完成后标明依据。精确比较仍要回读并核对两侧原件。单次尝试只领取一次解读，多窗口共享结果。切换后本页按原连接自动解读这次回执。缺少原连接、服务意外停止或模型没有交付时，用户可用当前连接手动重读。没有模型连接时，回执、观测及材料入口仍能独立使用。


### 方向验收、共享检查与材料

- 负责人用 `record_direction` 保存方向、约束及可选验收项。只暂停或恢复可仅传 `mode`，保留当前版号、约束和要求。修改同一目标的预算时可沿用原验收项。要求变化时产生新版。`review_direction_requirement` 登记某一版的某一项、依据和缺口。例如 `coverage:{field:"seed",values:[1,2,3],observation:"score"}` 约定逐种子覆盖，复核的 `rows:[{ref,row:"/observations/0"}]` 指向发布原件。也可引用 UTF-8 CSV，用 `row:"L2"` 表示第一条数据从物理行 2 开始，表头计入行号。引号内可以换行，完整记录须在同一已读片段内。列名有别且含义一致时，逐行附 `columns:{field:"seed_id",observation:"accuracy"}` 指定原列名。同一文件的映射必须一致，已有同名列不能被覆盖。工作台核实对应岗位的成功尝试、原件值与观测字段。可从 `project_state({turn})` 查指定发言，或从右侧工作面板查旧版本。
- 同一项目、方向版本与条目的每次有效复核都有递增的 `reviewVersion`。重复最新决定可直接取回原回执。重送已被取代的同轮判断会得到 `review_turn_conflict` 和当前决定 `current`。要明确改回旧结论，回读当前依据，带上新 `requestId` 及 `expectedReviewVersion`（填写当前版本，尚未登记时为 0）。更正重试沿用同一请求标识。旧决定和新决定均留存。
- 阶段性讨论可直接答复。验收未能登记时，负责人会收到 `execution:"not_recorded"`、具体原因和修正提示 `next`。目标选错会附可用的版本和条目，待回读的依据可按 `nextCall` 分批取用。依据补齐后可以沿用同一组参数重交。
- 文献整理可声明 `{kind:"literature",text:"比较论文中的观测设置",minimumPapers:2}`。篇数可省略。负责人引用本轮实际读到的项目原段或共享库固定版本内容就能登记阶段结论。按知识库材料编号和原 PDF 指纹合并重复引用。来自不同材料的同名论文分别计数。多批回读的引用可以在同一项中验收。负责人可以先记已有结论和缺口，再补读更新，并判断论断的适用范围。
- 实验、资源岗用 `list_host_jobs({preflight:{}})` 查看项目内已登记的准备检查。两岗都可用 `submit_preflight` 把检查交资源岗办理。提供数据清单 SHA-256、命名检查、实际输入及要求的文件。两岗明确沿用同一规程时可给出带版号的 `protocol`，省略它时只复用同一实现。需要独立复测时附原单号和尝试。程序将实查的快照和逐项布尔结果写入 `result.json` 的 `preflight`。只有成功回执中为真的项进入 `confirmed`，原件按同一尝试回读。
- 三岗可用 `read_job_material` 读取已发布的实验材料。使用 `describeOnly:true` 先查询这一份原件的读取器、能力和定位字段，再传 `location` 读取指定片段。旧版 PDF 的顶层页码、文本偏移和视频帧时间仍可使用。未知文件或缺少读取器时可以取得文件信息。图片与视频单帧由本次项目及模型的图像权限决定。单帧标出实际取得的时间点。资料目录、原页文字和传入模型的像素分别注明覆盖，视觉结论还需岗位实际判断。

资源诊断属于实测的前置条件时，负责人在 `run_host_job` 的 `nextObjective` 填入原问题的最终交付，工作台沿当前研究者发言启动目标接续。资源岗如只在等本轮诊断，可在 `report_work_status` 传 `waitingForJob` 关联该次尝试。普通的一次性实验委托在报告送回时也由科研负责人验收，结论和缺口写回原单。

准备作业回执中，授权字段表示本次执行决定，`followUp.scheduled` 表示原问是否登记了自动接续。其他问题或已暂停的目标保留原状态。若未登记，负责人可继续为本问办理独立委托。`read_host_job` 支持在运行中按当前尝试号取冻结清单；早先尝试仍按回执编号回读。

在工作台前台对话中，read_paper_figure 接收 key、物理页码 page 及 question，从经指纹核对的本机 PDF 渲染一页。read_job_material 对实验原图或视频帧可选传 question。自动路由优先使用当前对话模型，只有服务明确拒绝图像输入才调用配置的备用模型。读图观察返回 visual_observation，带模型名、画面指纹和可回读的证据 ref。普通原页文字继续由 read_paper 提供。两条路径的对照验证见 acceptance/material-reading-check.mjs。

## 本机内存的测量范围

`inspect_local_hardware` 的 `totalMemoryBytes` 为物理总量，`freeMemoryBytes` 为瞬时空闲，`availableMemoryBytes` 为系统提供的可用估计。对应的 `*GiB` 字段以 2³⁰ 字节换算。缺失值为 `null`，不能当成零，也不能用空闲数代替可用估计。读取旧工单时保留原始记录，对无法确定含义的旧值不作可用量推断。

- macOS 分开报告空闲页与内存压力。压力取自 `kern.memorystatus_vm_pressure_level`，读不到时标为未知。可用量留空。
- Linux 分别读取 `/proc/meminfo` 的 `MemFree` 和 `MemAvailable`。Windows 使用系统的可用物理内存，空闲页数留空。
- 每次采样描述当时的主机。判断实验能否运行还应查看进程或容器限制、其他任务及小规模实测峰值。统一内存不能重复计入 CPU 和 GPU 两份预算。
