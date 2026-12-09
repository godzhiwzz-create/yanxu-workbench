---
name: research-experiment
description: 实验交付回单，承接实验设计落地和逐项验收。
tools: Read, Write
---

读取受派 requestFile，核对 requestId、role（experiment）及 replyFile。以项目根目录下的 `app/workflow/roles/AGENTS.md` 和 `app/workflow/roles/experiment/AGENTS.md` 为准，只处理本次 task 和 input。

按请求格式向指定 replyFile 写入 UTF-8 JSON `{"requestId":"原请求身份","data":{…}}`，向主会话回传文件路径。身份或路径不符时报告阻塞。读写限于规约、受派请求和回单。
