# Knowledge UI

这个浏览器组件负责目录搜索、笔记阅读、原文回查与关联导航。调用方可以是任意模型的应用、本地文件服务或静态数据。阅读和搜索无需模型调用。

将 knowledge-ui.js 与 knowledge-ui.css 放在同一静态目录，通过 HTTP 提供。JavaScript 已包含 Fuse.js。组件使用 Shadow DOM 隔离页面样式。

## 会话精读进度

工作台侧栏的「知识库」显示当前会话的精读进度。后台可在负责人撰写首答时开始阅读。此时如果只知道本批提交了多少篇，侧栏就只显示阶段和提交数。取得逐篇记录后，进度显示已入库篇数和清单总数。已入库篇数包含仅登记摘要的论文。

知识库顶部的队列属于当前会话，即使共享目录还是空的，也能显示已保存的清单。展开队列可区分全文入库、仅摘要和未入库，查看正在处理的论文及未能入库的原因。共享目录只列已发布的读本。

在「研究手记 → 论文」中点击精读进度，可以直接打开队列。对话中也能从最近一次提交清单的回答进入。展开「研究过程」，点击知识主管的进度即可。

独立嵌入时，宿主可调用 `ui.setQueue(queue)` 更新进度，调用 `ui.revealQueue()` 展开详情。切到没有清单的会话时传 `ui.setQueue(null)`。工作台用 `paperQueueStatus` 提供阶段、标题、说明、三类计数和逐篇状态。组件只展示宿主提供的进度。

登记后调用 `ui.refreshCatalog()` 仅刷新目录，保留当前文章、搜索词和阅读位置。工作台在项目更新、页面重新可见时刷新。本机工作台打开知识库期间每 12 秒复查目录。

## 最小接入

```html
<div id="reader" style="height: 85vh"></div>
<script type="module">
  import {mountKnowledgeUI} from './knowledge-ui.js';
  const paper = {ref:'paper-1', id:'P1', title:'采样预算与评测', tags:['采样']};
  const ui = mountKnowledgeUI(document.querySelector('#reader'), {
    source: {
      catalog: () => [paper],
      note: ref => ({
        ...paper, claim:'四步与八步需要分别比较。', limit:'仅用于这组设置。',
        coverage:'已登记一段评测说明。',
        scopes:[{key:'evaluation', heading:'评测说明'}]
      }),
      scope: (ref, key) => ({body:'基线与候选使用相同步数比较。'})
    }
  });
  await ui.show();
</script>
```

## 数据与事件

三个读取函数均可返回 Promise。用稳定的字符串 ref 标识具体读本版本。catalog 返回含 ref、title 的列表，note 返回对应读本，scope 只返回选中分段的 body 和可选 anchor。可用 source 和 pdfUrl 指定论文链接及 PDF 地址。PDF 原页对照使用同页摘录的标题，例如「PDF 第 7 页」。

读本可提供 uses 和 experiments。uses 中每项含 id、title、turns，讨论含 index、question 和引用的 scopes 键。会话直接引用共享读本、但没有本地知识节点时，附上 `citationOnly: true`。读者可以回到该轮对话，挂载个人稿件时则只能选择保存了对应版本的项目。experiments 中每项可含 experiment、order、projectId、conclusion、limit 和 related。related 为共同引用的论文列表，每项含 ref、title。仅提供实际存在的关系。

传入 onOpenProject(projectId, target) 接管跳转，target.turn 为从零开始的轮次，target.experiment 为实验编号。默认切换笔记只在组件内部进行；若需应用路由，传入 onSelect(ref)，由路由回调 ui.show(ref)。数据更新后调用 ui.show(ref, {refresh:true})。卸载用 ui.destroy()。可选 storageKey 用于持久化收藏，建议按使用者与数据源隔离。

通过宿主元素的 CSS 变量调整配色，包括 --kb-ink、--kb-paper、--kb-muted、--kb-border、--kb-accent、--kb-rail 和 --kb-selected。

## Wiki 导航

ui.show() 打开总索引。ui.show(null, {topic:'采样'}) 打开主题索引。条目正文的 claim 支持 [[稳定ref|显示文字]] 或 [[唯一的完整标题]]。找不到或标题有歧义时保留原标记。catalog 的每个条目可提供 links 字符串数组，列出该版本显式链接的目标 ref，供页面显示反向链接。共同引用同一实验的条目独立展示。

有应用路由时同时提供 hrefFor(ref, view) 和 onSelect(ref, view)。view.topic 对应主题，view.section 支持 reading、evidence、links。将解析后的参数传入 ui.show(ref, view)，即可收藏或分享固定章节。独立嵌入默认在组件内部导航。

## 研究者笔记

论文入库时知识主管按版本交付一篇 Markdown 解读，并将主张定位到该节点的证据分段。human 章节可打开主管笔记，点击文内引用查看原段。只有摘要时交付摘要导读。相同版本沿用成稿，人工附注另行挂载。独立数据源可在 note.article 中返回 title、body、coverage 以及 refs，正文用 [[范围键]] 引用 source.scope 可读取的范围。研序将稿件保存在所选项目知识节点的 humanAnnotations，随该项目导出和恢复。正文、证据表、图源说明和审校记录都可作为 Markdown 挂载。单文件上限 1 MiB。同名但内容变化的稿件另行保留。图片可使用来源链接。

独立应用可给 note 返回 humanAnnotations 数组，每项包含 title 和 body（Markdown 正文）。如果按项目保存，note.uses 列出项目的 id 和 title，source.readerNotes(note, projectId) 按需读取，source.attachReaderNote(note, projectId, {title, body}) 负责保存。将组件包中的 markdown.js 与 knowledge-ui.js 放在同一目录。

论文版本可提供 questionUnits 数组，每项含 question、authorClaim、conditions、interpretation、limit、refs。refs 只写当前版本中可回读的原文键。section=questions 定位到该版本的问题目录。问题单元和精读稿中的引用均可展开摘录；对应版本提供 pdfUrl 且分段标题登记了 PDF 页码时，读者可从摘录直接打开原页。
