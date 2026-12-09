# 研究看板接口

将要展示的一份运行记录（科研会话中打印的 JSON 路径）登记到本机看板。前端可以从同一份数据展示每轮谈话产生的证据、提案修订、岗位交接和实验结果。

```sh
npm run board -- --run current="/路径/研究记录.json" --origin http://localhost:5173
```

默认监听 `127.0.0.1:8795`。可用 `--port` 指定端口，或重复 `--run 编号=路径` 明确选择多个研究。运行保存后，刷新即可读取变化。接口只读。外部前端使用本机开发地址时，用 `--origin` 声明实际来源。

## 请求

| 请求路径（GET） | 返回 |
| --- | --- |
| `/api/v1/runs` | `{version:1,runs:[{id,board}]}`。编号绑定启动时登记的文件。 |
| `/api/v1/runs/:id/board` | 最新 `research-board/1`。支持 `?at=提交游标`。 |
| `/api/v1/runs/:id/events` | `{cursor,history,events}`，支持相同的 `at`。 |
| `/api/v1/runs/:id/events/:cursor` | 该次提交完成时的完整看板，与 `board?at=:cursor` 相同。 |
| `/api/v1/runs/:id/evidence?ref=原件身份&at=提交游标` | `{format:"research-board-detail/1",cursor,ref,kind,data}`。原件只能在已产生的时点读取。 |

看板里的 `summary` 和 `roles` 适合概览，`knowledge` 给出论文身份、版本和已登记范围，`plans`、`orders`、`experiments` 分别给出提案、工单和归档。`requirements` 可按轮次、要求编号对照其所在提案、实际工单、实验回报、归档和下一轮引用。`calls` 和 `usage` 提供实际登记的岗位调用与模型用量；`usage.totals` 对缺少供应商计量的字段给出 `null`，`usage.reported` 保留已报告部分与覆盖调用数。

每次获取 `board` 后保存其 `cursor`。从 `history.cursors` 或事件的 `cursor` 选择可显示的历史提交。新运行使用 `C1`、`C2` 等；旧导出按保留下来的快照返回 `S1`、`S2` 等。单份旧检查点只支持保存下来的状态。一个提交可以含多条 `evt-*` 交接事件，事件编号和提交游标有各自的用途。历史回看时固定游标，避免定时刷新的最新状态改变正在查看的内容。


## 例：从实验结论回到依据

```js
const api = 'http://127.0.0.1:8795/api/v1/runs';
const board = await fetch(api + '/current/board').then(r => r.json());
const experiment = board.experiments.at(-1);
if (experiment) {
  const params = new URLSearchParams({ref: experiment.id, at: board.cursor});
  const result = await fetch(api + '/current/evidence?' + params).then(r => r.json());
  console.log(result.data);
}
```

将 `ref` 换成看板中实际出现的知识版本、工单、冻结的协议或原始行，即可在同一时点回查。配对实验的行包括对象身份、基线值、候选值、差值和改善方向。尚未执行的实验没有归档或实测行。追问使用的文献或实验引用在 `discussions`，便于把负责人的回答连回当时可见的证据。

轮询可使用 `ETag` 和 `If-None-Match`，响应 304 时沿用上一次内容。未知的运行、游标或证据返回 404，历史不足返回 409，指定文件暂不可读返回 503。错误代码与信息在 `error` 对象中。

在已有工作台的浏览器中，可加载 `app/workflow/workbench-source.mjs`，用 `openWorkbenchSource()` 读取同源项目保存的正式会话。独立前端也可直接导入 `projectBoard` 和 `readBoardDetail`，对获准使用的运行文件作同样的只读投影。
