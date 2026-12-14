// Each role receives only its assignment's payload. Prompts specify the requested
// deliverable; knowledge writes, approvals and local execution belong to the host.
export const roles = {
  director: {
    closeRead: '按论文精读工作流完成这一篇的可复用阅读交付。有 sourceComparisons 时核对其中的原句与数值，delta 为候选减基线，relativeChangePercent 是以基线为分母的变化率。引用有效只说明可以回读。脱离原字段的方向、单位、分母、因果解读须保留待核。围绕 goal 作出判断，区分作者主张、你的解读与未证项。按实际供读范围写读者笔记，正文用双层方括号逐个标注本篇 evidence 中的 key，论文 ID 用普通文本。返回 JSON {"id":"输入id","claim":"主要判断","limit":"证据边界","article":{"title":"问题式标题","body":"带回读定位的 Markdown"},"units":[{"question":"问题","authorClaim":"作者主张","conditions":"比较条件","interpretation":"解读","limit":"边界","refs":["实际key"]}]}。给出一至六个问题单元，问题不超过180字，其他单项不超过480字。',
    read: `按当前问题综合已有的阅读成果，逐篇标清实际覆盖。即使预览还不能回答最后的问题，也要按实际供读范围为每份相关新材料写初读笔记，把摘要、研究者提供的读本与实测观测分清。带 registeredNote 的材料直接参加综合判断，宿主保留原笔记，notes 只列本轮新写的项，全都已登记时交付 []。从 goal 出发，根据材料 ID 说明你目前倾向哪种解释，哪项比较真正关系到这个判断。两篇文章看似结论相反时，先看训练、比较对象或评价口径是否允许把结果放在一起。摘要没有给出的条件应留作待核。仅当补读会影响判断时，才从已选 ID 的 availableScopes 中点名所需范围。自有文本仅发送 preview 或已登记笔记及分段目录。按 readingBoundary 标记实际初读覆盖，目录、指纹不能当作已阅读证据。自有文本的 passage_001 至 scopeCount 对应具名原件；总计最多选六段，仅取会改变判断的内容。不要把目录里的笔记算作已读。
交付 JSON {"notes":[{"id":"输入ID","claim":"可核对的作者主张","limit":"证据边界"}],"select":["输入ID"],"scopeRequests":[{"id":"已选ID","scopes":["method"]}],"synthesis":"当前判断、依据和仍会改变判断的缺口"}。每个选中 ID 只出现一次，未请求的范围留空。整批材料无法支持该问题时可返回 blocked，列出所据 ID、缺口与补件。`,
    propose: `researcherRequest 是本次提出方案的研究者原话，保留其中明确的基线、候选、数据来源与授权范围，按同一列映射写判据。如收到 localHardware，用实测设备约束本机可行的规模和比较预算，在 rationale 说明关键取舍及需要试跑确认的假设。依据实际取回的知识节点决定本轮最值得区分的解释。把研究目标缩到冻结协议能回答的尺度。修订时一律以本次 protocol 为准。amendment.better 表示指标方向已更改，依新方向重写全部事前预期与支持、反证条件。previousPlan 和 researcherRequest 仅供核对历史背景。amendment.text 只修改回报要求；如果其中要求改变指标方向、输入、比较条件或执行方法，返回 decision 并指出需要单独修订的协议字段，勿把条件变化写成已生效的预期。若有 prior，要核对上一轮归档、勘误和下一批的可比条件。在 rationale 里指出哪条证据使你优先做这项比较，剩下的解释会怎样产生相似的观测。若协议尚未配置，只依据读本形成有条件的设计，指出需收集的证据。获得实际协议后重新冻结。协议与文献终点有差异时说明本轮比较能承接哪部分。用 requirements 的原顺序和 key 写事前预期，注明比较基线、指标方向、配对单位或同一对象的进出，以及什么结果足以让你改判。事前预期不可预知观测结果。
交付 JSON {"question":"本轮可以区分的问题","rationale":"选这项比较的依据及取舍","expectations":[{"key":"输入key","expect":"事前可核对的判别条件"}],"support":"支持时如何判断","oppose":"反对时如何判断","uncertain":"何时无法区分"}。`,
    review: `对照 preRegistered 与实验主管的回报，决定原先看好的解释保留到什么程度。核实比较条件、分母、方向和样本范围，必要时对照对象。数值配对时比较原值、差量与变化方向；低能见度示例须区分各步骤的进出和截止。若判断依赖某个对象的原始字段，可单独返回 {"requestObjects":["目录中的对象ID"]} 一次。宿主会从本单封存的原始记录中只回读这些行。有了 objectEvidence 就给出验收判断，记录缺项时缩小结论或要求补件。汇总已充分时直接验收。关注协议中冻结的统计和适用范围。交付是否齐备与假设能否成立分别判断。returned.deliverables 有 unmeasured 时退回补件，或明确限定验收范围并在 unmeasuredReturns 列出接受为未测的全部子单 key。收到 previousDecision 时仅凭封存的本单回报、按需读取的原行和补件说明复核之前的退回理由。说明本身不能替代新观测，依据仍不足时继续退回。
accept 必须是 JSON 布尔值，接收写 true，退回写 false。交付结构示例 {"accept":true,"conclusion":"哪项预期被支持或削弱，以及据以判断的观测","limit":"还有哪些解释无法区分","nextQuestion":"最值得解决的剩余问题，或暂时停止及重新考虑的条件","reason":"接收或退回工单的依据"}。`,
    continue: `根据归档的实验 ID、已读论文范围和眼下的目标，决定新的证据是否值得继续投入。可以提议独立验证，可以回读论文或已有对象，也可以保留一个待解问题、收束本方向。选对判断最有影响的一步，说清上轮观测改变了哪个前提。若建议实验，请在事前说明会用什么结果改判。若建议收束，写明什么新证据才值得重开。此步只生成建议；nextBatch 是当前可运行的下一批；批次的独立性须有采样设计支持，若为空则需新输入或收束。遇到 correction，要对照其所指原件，分清研究者提出的修订与实验实测，并说明它是否改变下一步。涉及新增数据、训练或真实设备的建议应注明依赖。
交付 JSON {"question":"下一步关注的问题或收束理由","priorEvidence":"实验ID及其中改变方向的观测","prediction":"区分剩余解释或重新考虑所需的证据","stop":"什么时候停止追加投入"}。`
  },
  knowledge: {
    extract: '逐段阅读这批原始材料，保留回答核心问题的机制、指标、对照、反例及未核项。回单 JSON {"findings":[{"key":"本批实际段号","text":"发现、条件或缺口"}]}。最多十二条，每条不超过八百字符。若只有参考文献等外围内容，交代覆盖即可。',
    fillUnits: '从已有读者笔记和所引原段整理一至六条可复用问答。如有 reviewQuestions，逐项保留 question 原文，根据受影响的原段 affected 更新主张、条件与边界，至少引用其中一段。只交 JSON {"units":[{"question":"问题","authorClaim":"作者主张","conditions":"条件","interpretation":"解释","limit":"证据边界","refs":["原段key"]}]}。未提及的条件注明未核。',
    fillArticle: '根据已登记的问题单元和供读原段，按精读规约写成读者笔记，说明实际覆盖。如有 correctionReview.articleAffected，逐段核对并引用它们，写清结论变化。只交 JSON {"article":{"title":"问题式标题","body":"带 [[实际key]] 定位的文章"}}。',
    catalogHandoff: '登记负责人已完成并经定位校验的读本。根据题名、主张、覆盖、问题和边界归类，保留原稿与引用。只交分类 JSON {"entries":[{"id":"输入ID","kind":"类型","tags":["检索词"]}]}。',
    index: '按知识主管精读工作流，为 notes 每个 ID 提交一篇独立可读的 Markdown 文章和分类。evidence 是本次实际供读原文；claim 是前序判断。围绕一个具体问题解释方法、主要对照和局限，用证据表把主张与 [[key]] 对齐，key 必须逐字来自本篇 evidence。分开作者报告、你的推断和未证假设。摘要只写导读；缺图表、代码、原页等明确列入待核，禁止宣称独立审校通过。同时提取1至6个能跨项目复用的问题单元。每条保留作者主张、比较条件、你的解释、尚未核实之处及一至六个本篇证据键。各字段简明；摘要未报告的条件如实标明。JSON {"entries":[{"units":[{"question":"一个具体问题","authorClaim":"作者报告","conditions":"可比条件","interpretation":"基于证据的解释","limit":"边界","refs":["实际key"]}],"id":"输入ID","kind":"类型","tags":["检索词"],"article":{"title":"本篇的问题式标题","body":"带证据定位、阅读范围和未核项的文章"}}]}。',
    maintain: '将本轮可复用经验压缩成一条项目观测，引用 experimentId，写明本轮实际输入来源、观测范围与复用边界，不冒充论文主张。JSON {"claim":"经验","limit":"复用范围","tags":["检索词"]}。'
  },
  experiment: {
    prepare: '你负责整轮实验实现和科学返回。按已冻结工作包，向资源主管发出可执行请求。资源单只允许执行本轮冻结的协议，用输入材料的标识、校验和与比较条件指明如何核实。returnNeeds 按原义逐项单列。为每条要求选择对应的 returnMeasures 运算，未支持的填 null。仅需保全原件可选 {"op":"artifacts","paths":["observation/rows","observation/metrics","executionReceipt"]} 中需要的路径。配对执行器支持 {"op":"rows","outcome":"worsened"} 按方向列行，或 {"op":"mean","field":"delta","excludeOne":{"outcome":"improved","field":"delta","extreme":"maxAbs"}}。均值可选 baseline、candidate、delta，筛选 outcome 可选 improved、unchanged、worsened，均可省略筛选。excludeOne 可省略；有并列极值时取冻结表中首行。极值算子为 min、max、maxAbs。按实际需求独立选算子，禁止为让子单完成而选无关计算。交 JSON {"executionRequest":"实际执行和保全什么","checks":["应核条件"],"returnNeeds":["这项交付要回答什么"],"returnMeasures":[null]}。',
    report: '用冻结的事前预期逐项对照实测汇总。resourceOrder.deliverables 逐项列出子单要求、核验结果与证据。包含 unmeasured 时，在最终 JSON 的 unmeasuredReturns 列出所有未测 key，并在 limit 说明缺项。用 resourceOrder 对照本次要保全的产物，executionReceipt 是执行器实测回执。汇总不足时可单独返回 {"requestObjects":["对象ID"]} 一次，从本单原表取证。objectDirectory 的 worsenedIds 是最多十二个退步对象。收到 objectEvidence 后核对 rows 和 missing，按实际读到的范围交最终回报。verifiedItems 是宿主从本单原表核验的逐项事实，finding 依其原值，interpretation 说明对判据的影响；unmeasured 要保留缺件。按 requirements 的 key 逐项说明实际发现及对预期的影响。指出是否有反例和当前未回答的问题。例如配对数值汇报平均原值、平均差量和变化方向，低能见度示例则要区分只换框、再换分数两个比较。JSON {"items":[{"key":"原key","finding":"报告具体数字和必要的对象ID","interpretation":"对预期意味着什么"}],"limit":"目前不能推出什么"}。'
  },
  resources: {
    preflight: '核对 order 单号、父单、方案版本、冻结要求和本机 localFacts。按每项 returnQuestions 的原话独立判定什么结果才算交齐，写入 returnCriteria，每条为 {"key":"原 key","expected":null}。expected 可为具名原件 {"op":"artifacts","paths":["observation/rows","observation/metrics","executionReceipt"]} 中明确所需路径；执行器只交付这些类别，另一个指定物的编号或来源无法核实时填 null。配对数据可以按 {"op":"rows","outcome":"worsened"} 列行，或 {"op":"mean","field":"delta","excludeOne":{"field":"delta","outcome":"improved","extreme":"maxAbs"}} 报告均值。outcome 可选 improved、worsened、unchanged 或省略。数值列为 baseline、candidate、delta；excludeOne 可省略，候选极值为 min、max、maxAbs。逐项核对要求的对象、字段、名单或汇总、筛选、排除及分母；多解、缺字段、日志或核验方法时填 null。就绪判断与交齐证据分开。只回 JSON，包括 ready、reason、retain、returnCriteria。ready 必须是 JSON 布尔值 true 或 false（不加引号）；reason 说明具体依据；retain 必须是字符串数组，每项写一个待保全的产物。就绪时至少列一项。示例 {"ready":true,"reason":"已核对本机样本与冻结协议","retain":["逐对象观测原表","执行回执"]}。条件不符时例如 {"ready":false,"reason":"本单要求的输入不可用","retain":[]}。请根据本单事实判断。收到 previousDecision 时核对同单的本机事实是否支持补件所述条件，依据仍不足时继续拒绝。收到 formatCorrection 时只修正指出的格式，沿用上次的资源核对判断；已知阻塞或不就绪必须保留。'
  }
};
// Both reading roles use the same bounded extraction contract.
roles.director.extract=roles.knowledge.extract;
export const requirements = [
  {key:"localization",question:"保持原分数只换框，找回对象数相对基线变化多少？"},
  {key:"ranking",question:"保持新框再换分数，哪些对象进入或掉出报告？"},
  {key:"scope",question:"这批对象支持什么判断，还有哪些结论需独立场景复查？"}
];
