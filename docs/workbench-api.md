# 独立 App 的本机接口

工作台默认监听 `http://127.0.0.1:18731`。前端与后端同源。设置 `PORT` 可以换端口，`YANXU_OPENCODE_HOME` 可以隔离项目、原件和模型宿主数据。本文适用于 `npm run workbench` 启动的本机服务。纯静态网页在浏览器内保存项目。

## 接入与契约

本机服务通过 `GET /api/openapi.json` 提供完整接口描述，可导入兼容 OpenAPI 3.1 的客户端。仓库内与运行中的服务使用同一份文件。契约列出请求字段、内容类型、大小上限、成功响应与错误码。服务依其方法和媒体类型分派请求。科研判断、方案授权与项目并发版本由对应的领域和运行模块校验。[OpenAPI JSON](openapi.json) · [规范](https://spec.openapis.org/oas/v3.1.1.html)

第三方界面启动后，可先请求 `GET /api/projects?view=list`，选择项目再用 `GET /api/project?id=…` 读取研究数据。发起对话用 `POST /api/run?background=1`，记录 `op` 后按下文轮询。模型密钥只随该次运行请求传入。公开接口只接受本机服务地址和同源浏览器请求。Agent 的运行时工具通道另以临时身份保护。

## 项目、知识和原件

| 方法与路径 | 输入 | 成功响应 |
| --- | --- | --- |
| GET /api/projects?view=list | 无 | 项目摘要数组，每项含 id、goal、serial。去掉 view 可读取完整项目数组 |
| GET /api/project?id=… | 项目 id | 完整项目，含 papers、工作流检查点 cp 和当前 serial |
| GET /api/goal?id=… | 本机会话 id | 返回科研目标、验收条件、推进状态、最近进展和时间 |
| POST /api/goal | id、action（start、pause、resume）；启动可附 objective，启动及恢复传当前 model | 目标开始、暂停或恢复。等待期间按岗位回报重新唤起，服务重启后显式恢复 |
| GET /api/sidebar | 无 | 侧栏项目分组及会话归属、置顶设置 |
| POST /api/sidebar | 分组或会话 ID，加 createGroup、updateGroup、deleteGroup 或 updateSession 操作 | 返回更新后的完整侧栏。移除分组后，其中的会话回到独立会话，并保留各自的置顶状态 |
| GET /api/feedback?id=… | 项目 id | 本机对各条回答的评价，如 `{"ratings":{"Q1":"up"}}` |
| GET /api/experiment-board?id=… | 项目 id | `mandates` 按目标返回主责、方案、验收要求、状态和所关联的办理记录。保留五岗状态、两岗明细及历史回执 |
| POST /api/feedback | id、turnId、rating | 返回 turnId 与 rating。up 表示有用，down 表示无用，null 撤销。重复提交同一选项可安全重试 |
| POST /api/save | JSON 对象，含 id、goal、papers、cp、serial | 保存后的项目及新 serial。新项目用 0 或省略 serial。只更新客户端拥有的项目内容，保留服务端岗位会话 |
| GET /api/library | 可选 ref 与 scope | 无 ref 返回论文目录；指定版本返回节点目录、用途和关联实验；同时指定范围则返回对应原件内容 |
| POST /api/pdf | application/pdf，最大 24 MiB | 含 SHA-256 的 hash 字段。以相同原件重复上传沿用同一身份 |
| GET /originals/{hash}.pdf | PDF 原件哈希 | PDF 字节 |
| GET /api/backup-scope?id=… | 项目 id | 本次 ZIP 的 PDF 名称、指纹核对结果、文本材料和仅保存片段的来源 |
| GET /api/export?id=… | 项目 id | application/zip，含项目记录及该项目登记的 PDF 原件 |
| POST /api/restore | application/zip，最大 256 MiB | 创建独立项目后返回新项目。调用一次创建一份副本。旧项目与实验的证据身份沿既有恢复规则保留 |

在分组内新建会话时，首次保存可传入同级字段 `sidebarGroupId`，会话和归属同时生效。移动已有会话使用 `updateSession`。这些导航设置独立于研究上下文、实验授权和单会话导出。

实验看板的 `progress.roles` 汇总五个岗位的当前办理状态和来源。`progress.alerts` 保留受阻原因、接续动作和稳定编号。受阻后岗位还在工作时也能回报。同一阻塞从在办转到终态沿用同一编号。界面与对话通过 `currentWorkAlerts(progress)` 突出仍待处理的交接和岗位当前失败，历史尝试可在工单详情回查。

项目 ZIP 同时带走目标正文、验收条件和最近结论。恢复到新会话后，未完成的目标处于暂停状态。

单独上传 PDF 返回内容哈希。项目中的材料引用和知识主管入库各有自己的保存步骤。工作台从原件提取带页码的正文，连同 `id`、`title`、`url`、`coverage`、`sourceKind` 和 `original` 放入项目的 `papers`。其中 `original` 是上传返回的哈希，历史字段 `abstract` 保存实际提取得到的文本。按当前 `serial` 保存后，负责人可按需阅读并登记。对接客户端可从一次 `talk` 建立项目，再读取该项目的 `cp` 与版本号来补充材料。

作业详情与指定尝试的回执通过 `materials` 返回文件目录。每项包含项目、来源回执、稳定文件身份、名称、大小、SHA-256、按文件名判断的格式以及本机下载地址。新回执包含格式目录中的 `formatId`，未识别的文件使用 `file`。旧回执允许省略该字段。安装或移除格式只影响呈现提示，原件身份、归属和下载路径沿用同一回执。列表省略文件正文。文本的引用可以在材料身份后追加具体行段。浏览器或插件取文件时复用原下载接口的项目、尝试及指纹校验。格式提示本身无法证明模型读过图片、文档或视频。 作业 PDF 在打开预览时获取经校验的原件字节，由浏览器按选择的页绘制。显示的总页数来自 PDF。关闭预览或切换项目会释放文档。遇到损坏、密码保护或渲染失败时，用户可以下载原件。

首次向 `POST /api/save` 保存新会话可传 `continueFrom`，值为来源会话 id，`papers` 传空数组。服务端按当时保存的版本创建独立空白检查点，`cp.continuation` 记录来源、版号、研究方向、判断和摘录引用。摘录最多八轮，回答超过 2400 字时以 `truncated` 标记。摘录可独立导出和回读。原会话发生新进展不会改写已有摘录。已有会话不能再次传入该字段。

项目保存保留服务端的阶段判断、接续引用和已取证的输入快照。冻结后替换原配对输入返回 `invalid_request`。新批次和观测勘误沿原执行协议办理。未提交的草稿按会话留在标签页，刷新后需重选实际文件。

## 对话、派单与停止

按原发言查执行可取 `GET /api/execution-task?id=项目&turn=Q1`。返回岗位交接、环境单、作业尝试和答复状态。当前正在办理的对话也可传 `turn=current`。详见[执行系统](execution-system.md)。

实验看板可在会话运行期间独立读取。 `active` 表示工作台正在办理本项目的一项操作。每个 `lanes[].active` 表示岗位正在处理请求或其后台作业正在执行，`sessionId` 来自已建立的子会话。工单接手状态和交接历史保存在项目中，岗位空闲与服务重启后仍可查阅。准备单和执行单各自保留回执。 `plan.protocol` 列出当前版本实际冻结的条件，`authorization` 只对应这个版本。需跨岗核实的交接可沿 `handoffs[].refs` 打开实际记录，已归档实验见 `archives`。

本机环境工单在 `environmentOrders` 中，项目和实验看板都可读取。每张 ENV 工单列出项目虚拟环境的依赖、PyTorch 软件源通道、受理状态和自检回执。通常由科研负责人通过作业工具核准。研究者在看板手动接管时，客户端提交工单编号与指纹。资源主管在本项目环境安装并实测。软件源字段 `spec.torchChannel` 与张量验收目标 `spec.targetDevice` 分开，例如 PyPI 分发的包也能要求实际 CUDA 张量运算。未指定目标时，CPU 和 CUDA 专用源各自验收该设备，PyPI 按本机可用设备实测。拟案受阻时规格与指纹为空，工单展示缺口；取得可执行规格后才能授权。失败或中断可用同一份规格重试。改依赖或软件源要重新核准。环境授权和工作目录属于当前安装，恢复为新项目后须在目标机重新准备。

回答编号沿用 `cp.discussionLog[].id`。缺少编号的历史记录从第一条起依次使用 Q1、Q2。评价独立存放在本机项目库，可以在下一轮回答期间提交。它不会改变项目版本，也不进入模型上下文或研究备份。

POST /api/run 接收 JSON 对象。id 是项目身份，serial 取最近读到的项目版本，op 是客户端为本次操作生成的唯一编号，action 选择下表动作。项目 id 和 op 各为 1–80 个字母、数字、下划线或连字符。model 提供本次连接的 base、model、token、protocol。App 从当前连接取得这些值。页面内的连接编号不进入模型请求。显式调用 POST /api/goal 的 resume 时，目标在方向与权限一致的前提下采用这次提交的连接。执行中的回合沿用原模型，等待中的目标仍按原唤醒条件继续。

| action | 主要输入与作用 |
| --- | --- |
| talk | question 为本轮研究问题，可直接开一个空项目，也可接续已有项目。新文档用 documents 随同 attachments 一起提交 |
| confirm_plan | `first.planRef` 绑定方案，如 `P1@1`。指定 `first.scope` 为 `prepare` 时只安排实验、资源两岗准备，为 `execute` 时复用或完成准备，再按本版冻结协议运行 |
| provision_environment | 资源主管配置本机项目环境。传入当前环境工单的 `first.ref` 与界面展示的 `first.fingerprint`，例如 ENV1 与其 SHA-256 规格指纹。同一安装动作重送须复用 `op`。首次请求与安装尝试一起落盘，失败后再次决定重试才使用新的 `op` |
| advance | `first` 传阶段操作。授权执行用 `{"approve":true,"expectedRevision":1}`，版本须与当前待执行方案一致。修订方案单独传 `amendment` |
| resume_papers | 接续现有论文清单 |
| maintenance | 将文件与归档检查委托给项目维护岗 |

新客户端应明确发送 `first.scope`。兼容旧版确认按钮时，省略 scope 的 HTTP 请求在 `awaiting_data` 只准备，在 `awaiting_approval` 进入执行。显式的 `prepare` 在两个阶段都只准备。`execute` 要求处于 `awaiting_approval`。过期方案、无效范围或缺数据时提交执行，会在受理前返回 HTTP 400，上一条运行记录仍可查询。同版准备单沿用原编号，重试只补未交付的岗位。

产品内负责人根据对话决定何时调用 `dispatch_plan`。它提交当前 `planRef`，选择 `prepare` 或 `execute`，可附决定理由。省略范围时只安排准备。`approvalTurn` 可引用同一方案的历史发言，当轮决定仍绑定当前研究者发言和方案版本。执行条件齐备时，负责人可以在对话中安排整轮运行与归档；研究者也可在看板手动接管。

同步调用在处理结束后返回项目。交互客户端使用 `POST /api/run?background=1`，收到 HTTP 202 与 `{"op":"…"}` 表示已登记。轮询 `GET /api/status?id=…` 取得 serial、op、stage 和 dispatch。空闲时后三项为 null。收到空闲状态后读取完整项目，按 lastRun.op 和 lastRun.state 判断本次操作的结果。操作失败的原因在 lastRun.message。

### 后台精读

工作台在 `queue_papers` 保存清单后立即交给后台，负责人可同时撰写答复。`GET /api/status?id=…` 的顶层 `stage` 表示前台进展，独立的 `paperBatch` 可在首答前出现，也可在前台空闲后继续运行。客户端分别跟踪两者。

- `paperBatch.operation` 对应发起轮次的 `op`。`requestIds` 标识本批条目，`activeId` 标识当前处理项。条目标识优先取 `requestId`，缺省取 `title:` 后接原始题名。后续批次在 `waiting` 中只列操作和条目标识，不传模型配置。
- `step` 是阶段名，`stage` 是可显示的说明。首答前尚无本批持久化进度时，确认项目和操作匹配且 `state` 为 `running` 后，可按 `requestIds.length` 展示提交数。此时入库数未知。已有进度时按项目、操作和版本匹配临时阶段，不将其写回项目。
- 后台开工时重新核对提交的条目。候选来源、材料编号或精读稿已变化的条目会被跳过，`skippedCount` 记录跳过数。其余条目继续办理。全部跳过时批次返回 `failed`，需核对材料再接续。

前台答复保存后，`cp.discussionLog[].paperRequest` 记录该轮提交的条目标识。项目版本前进后重读项目，按 `cp.paperQueue[].status` 区分全文入库（`full`）、仅摘要入库（`abstract`）和未入库（`pending`）。保存的 `paperBatch.state` 为 `finished` 表示本批已结束，仍需逐项核对入库情况。`failed` 表示受阻，`interrupted` 表示中断，另有 `stopRequested: true` 时为主动停止。实时字段消失或对话中没有汇报都不能作为完成依据。

### 答复与引用核验

普通讨论可先交付已有依据支持的回答。仅涉及论文证据时，若部分引用未通过核验，工作台可分段保留能够讨论的内容，注明待核部分。此时发言带有 `outcome: "partial"` 和 `verification`，`cited` 只列交付内容中的有效引用。无法保留正文且校对未通过时，只交付可核实的进度和材料。答复的引用状态不改变后台批次状态。

已有完整首答时，后台仅在本批有新发现或研究者要求汇报时追加答复。补充答复的引用未通过核验时，`paperBatch.verification` 记录原因，批次可正常结束，对话中不追加这条答复。缺少完整首答时，后台仍可根据本批材料回应原问题。

### 后台作业

后台作业以作业号和尝试号为身份。环境安装与科学计算可在对话空闲、页面刷新或用户继续交谈时推进。客户端查询作业接口取得真实状态，实验看板的 `hostJobs` 提供同一份摘要。

| 接口 | 用途 |
| --- | --- |
| `GET /api/jobs?id=…` | 列出本项目作业的状态、负责岗、进度和尝试号。 |
| `GET /api/jobs/detail?id=…&job=…` | 审阅完整冻结清单，取得指纹、当前授权和最新回执。 |
| `POST /api/jobs/approve` | 提交 `projectId`、`id` 和 `fingerprint`。同一清单重复批准沿用已登记的执行。 |
| `POST /api/jobs/stop` | 提交 `projectId`、`id`、`expectedAttempt`，只停止这一尝试。尚未启动的工单使用 0。 |
| `POST /api/jobs/retry` | 提交上列三个字段和 `fingerprint`，按相同范围开启新尝试。 |
| `GET /api/jobs/receipt?id=…&job=…&attempt=…` | 读取某次终态及证据引用。 |
| `GET /api/jobs/artifact?id=…&job=…&attempt=…&name=…` | 从该尝试下载回执内登记、经指纹核对的文件。 |

上述研究者控制接口使用同源本机连接，无需随请求提供模型密钥。第三方页面集成时，先向研究者展示即将执行的代码、冻结输入、环境及时限。恢复 ZIP 可查看过去的观测，重新运行需登记本机作业。

活动中的状态响应另含可选的 `activity` 数组。每条含本次操作内递增的 `id`、阶段 `stage`、显示给研究者的 `text` 与 ISO 时间 `at`。客户端按 `op` 区分两次提问，每次轮询用返回的最近 32 条真实进展刷新记录。空闲时省略此字段。新完成的回答将本轮公开进展按顺序保存在 `cp.discussionLog[].activity`，展开回答上方的「研究过程」即可从第一步回看。`lastRun.activity` 保存最近一次操作的末尾 32 条以内。回合与运行记录的可选 `startedAt` 和 `finishedAt` 为 ISO 时间，只有两者都存在时才展示用时。旧项目只有工具记录时仍可展开查看，工作台意外退出的任务可能缺少结束时间。

发送后断线，应先用原项目和原 op 核对。后台接口对仍在运行或最近已结束的同一 op 重复返回收据，包含最近一次失败的操作。主动接续失败工单时，重读项目，使用新 op 和最新 serial。客户端须为每个新动作生成新 op；此接口仅保存近期身份，不提供永久操作历史去重。同步重放最近一次未完成操作会报告 run_incomplete。只发生后台论文合并时，交互运行可以接受自上次交互以来的项目版本；保存项目内容始终检查准确版本。

`POST /api/stop` 接收 id 和可选 op。建议传 op，使迟到的停止请求只影响指定操作。省略时停止项目当前的交互运行。`POST /api/stop-papers` 接收 id，作用于该项目的后台入库批次。两者都返回空对象，最终状态从项目读回。

单独撤回岗位调查用 `POST /api/delegations/stop`，传项目 `id` 和这份委托完整的 `ref`。排队中的调查直接记为 `stopped`。已接手的岗位先返回 `stopping`，实际退出后可从项目或原发言的任务记录读到 `stopped`。重复撤回会返回当前状态。传入其他项目的委托返回 404。

## 错误处理

普通 JSON 请求上限为 96 MiB。公共 /api 接口的失败响应含可读的 error 和供客户端判断的 code。既有前端可以继续显示 error。

| HTTP | code | 客户端处理 |
| --- | --- | --- |
| 400 | invalid_request、invalid_serial | 核对请求、模型配置或当前工作流阶段。serial 必须为非负安全整数 |
| 403 | forbidden | 核对工作台地址、请求来源或内部工具身份 |
| 404 | not_found | 核对路由、项目或原件身份 |
| 405 | method_not_allowed | 按 Allow 响应头改用正确方法 |
| 409 | stale_project、project_busy、run_incomplete | 刷新项目，检查版本、占用岗位及最近一次操作后再决定是否接续 |
| 413、415 | payload_too_large、unsupported_media | 检查大小及 Content-Type |
| 500 | storage_error | 检查本机数据目录可写性和空间，再重读项目 |

## 在哪里修改

- `bin/opencode-workbench.mjs` 组装服务，负责监听地址、环境和生命周期。
- `app/opencode/workbench-http.mjs` 将 [OpenAPI 契约](openapi.json) 的 operationId 绑定到处理函数并传递请求。新增公共接口时一并更新契约、处理函数与验收用例。
- `app/opencode/workbench-runs.mjs` 管理操作受理、停止、岗位过程和论文批次，按已有工作流调用科研工具。
- `app/opencode/project-store.mjs` 管理 SQLite 项目版本、写入、启动恢复与批次合并。共享论文和实验索引继续由 `app/storage/shared-knowledge.mjs` 维护。
- `app/opencode/workbench-library.mjs` 为 Wiki 组合固定论文版本、实际 PDF、项目用途和实验反向链接。
- 产品内 Agent 的工具在 `app/opencode/research.mjs` 注册。/internal/tools 使用当次运行的临时身份。新增科研能力应在工具和领域模块实现；HTTP 层只负责传递请求和结果。

运行 `node acceptance/workbench-api-check.mjs` 会使用临时数据和真实 HTTP 服务校验每个公开操作，包括普通 JSON、二进制原件、备份恢复、202 回执及错误响应。运行 `npm run test:opencode` 可在隔离目录用实际本机服务和模拟模型验证上述调用、冲突、重试和恢复。


### 对话与作业的耗时

对话记录的 `stageTiming` 记录实际进入资料工具或主管工作的占用时长。同一环节的并发和嵌套调用计一次，跨环节的并集另列为 `coveredMs`。这些观测只覆盖有计时入口的工作。整个对话经过的时间仍由该轮起止时间给出。

后台岗位调查随研究者发言登记。按原轮次读取项目任务可同时看到各岗的单号、当前状态、派单时的方向版、尝试次数和已取得的证据。用 `POST /api/delegations/stop` 提交项目 `id` 和单项 `ref` 可单独停止。项目 ZIP 恢复的是回执和随附证据。恢复副本里的历史委托可回看，需重新发起调查才能产生新的办理记录。

作业回执的 `timing` 按项目、原委托与尝试号给出排队、作业执行、完成至开始最近一次解读的等待时间以及该次解读的用时。等待前置作业包含在排队时间内。缺少端点、服务重启后发现中断或旧记录缺少起止时间时，对应的时长为 `null`。

当原对话中的回执进入前台标签页视口，工作台向 `POST /api/jobs/visible` 发送项目、操作、作业与尝试编号。只对启用计时后入队的作业采集。服务端保存第一次确认的时间，重复打开返回原值。从执行结束算到该次确认的时间也包含用户离开工作台的时间和请求往返中的上行延迟。这一指标只能确认浏览器展示了回执。它无法证明用户已阅读，也不能据此推断一次追问是否必要。


### 关闭网页后的回执解读

使用者可在本机通用设置里单独勾选下一条问题的后台解读。客户端随这一次 `talk` 发送 `reviewAfterClose:true`。若准入阶段返回 `project_busy` 或 `stale_project`，本页保留原会话和原连接上的一次性许可。回执丢失导致是否受理不明时，客户端不自动复用许可。本机服务仅在内存中短暂持有该模型连接，对照这一轮负责人已放行的实验作业与尝试。原答复保存后最多等待 30 分钟；停止或暂停会撤销，服务重启失效。网页和后台同时领取共用同一份解读。前台自动领取需匹配本页原会话、操作与原连接的凭据代次。用户手动要求解读时使用当前连接。其他作业、后续研究问题和新尝试需要自己的授权。没有解读时仍能回查实际回执和原件。

`GET /api/execution-task` 上的 `directions` 返回该次发言适用的目标版本，包含同一项目后来对该版验收项登记的复核。`requirementReviews` 只列本条发言实际提交的复核。配置了实测覆盖的验收项可以回读 `coverage.matched`、`missing`、`rows` 与原件位置。

后台科学拟单沿原问题的执行记录返回 `workType: scientific_draft`、阶段和宿主观测的时间。代码冻结后有 `jobId` 和 `fingerprint`，负责人作出决定后有理由和审阅时间。状态为已放行时，用该作业号读取运行尝试和产物。停止拟单只影响该委托，已经启动的进程有单独的停止入口。

点击研序标志打开项目选择页。桌面折叠后和移动端可从顶栏进入。首页支持搜索项目名和会话名，选择项目后列出该项目的会话。已置顶的会话在侧栏只出现一次，项目页仍保留它的归属。正在办理时打开其他会话只能预览，返回对话会回到原任务。

前端路由使用 `#home`、`#home/<编码后的项目 ID>`、`#knowledge`、`#experiments` 和无片段的对话页。`createWorkspaceNavigation` 提供 `current()`、`sync()` 与 `run(action, id)`。`home`、`knowledge`、`experiments` 和 `chat` 用于切换视图。`session`、`new`、`create`、`restore`、`preferences` 交给宿主处理。新入口沿用这个调用方式，不用另存会话或另建 HTTP 接口。

项目与会话目录通过 `/api/sidebar` 修改。两者支持置顶、重命名与归档。恢复入口在侧栏底部的「设置 → 已归档」。会话显示名保存在目录内。项目归档时保留成员关系与原置顶状态，单独归档的会话由其自己的恢复操作控制。归档不会中断后台作业。

新会话只能加入可见的项目分组。保存前分组已归档或移除时，带过期分组的创建返回 404 并回滚。工作台刷新目录后将草稿存为独立会话。

`POST /api/model/test` 接收模型地址、协议、模型名和密钥。它发送固定的 JSON 探测，不创建会话。连接测试与本机 OpenCode 对话共用地址解析，完整的 Anthropic Messages 路径如 `/proxy/messages` 保持原样。成功返回 `{"ok":true}`，鉴权、协议或连接错误通过标准错误响应返回。

模型测试可选 purpose=vision，用内置色块验证图像输入。前台 talk 接收 attachments，含已有或随本轮提交的文档 ID，或带文件名的 PNG、JPEG、WebP 图片。model.imageInput.routing=auto 时首选当前对话模型。服务明确拒绝图片时，已有 reader 连接执行读图并向负责人交付具名观察。认证失败、限流和连接错误沿原连接报错。旧客户端省略 routing 时沿用其读图工具路由。

## 目标推进期间带附件提问

`POST /api/run` 的 `talk` 支持可选 `documents`。新文档与已有文档都在 `attachments` 以 `{kind:"document",id}` 引用，最多 12 个附件。只将新材料放入 `documents`。发送时携带当前 `serial` 与本次唯一 `op`。工作台等自动回合让出负责人，将新材料与待处理问题一起保存到最新项目。重复操作沿用同一 `op`。其他窗口已改变前台进度时会收到 `stale_project`，需刷新后核对。

- 文本提交 `title`、`abstract`、`coverage`、`sourceKind`（使用者提供的阅读文本）和 `id`。编号为 `DOC-` 加 UTF-8 文件名、换行符 LF 及正文拼接后的 SHA-256 前 24 位小写十六进制。
- PDF 先通过 `POST /api/pdf` 上传原件，`original` 为返回的完整哈希，`id` 为 `PDF-` 加哈希前 24 位。提交文件名、页数 `pageCount`、正文、覆盖说明和类型。有文本时类型为「PDF 原文文本」并带 `textPageCount`，无文本时类型为「PDF 原页」且正文为空。
- 已有材料仍可直接引用。独立编辑项目时 `POST /api/save` 仍按完整快照和版本校验，运行期间可能返回 `project_busy`。
