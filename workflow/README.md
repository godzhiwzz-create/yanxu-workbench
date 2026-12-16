# 研序科研班底

在宿主中打开含本文件的目录，直接说「我想研究……」。可以附 PDF，也可以只聊问题。主会话负责研究判断和验收，首次建立四个独立主管会话，工作按需派发。使用宿主已有模型和权限，无需安装研序 App。

## 从这里接手

1. 读取 [AGENTS.md](AGENTS.md)、[共同规约](rules/AGENTS.md)、[科研负责人](rules/director/AGENTS.md)和[当前页](handoff.md)。当前页若没有项目标识，分配一个本地唯一标识。旧项目先沿原入口和原单接续。指定共享库时从当前页读取入口，核对可访问范围。没有绑定时用内置的空论文库。
2. 按[会话接入](sessions.md)创建或接续[四位主管](team.md)。选择当前宿主，先建会话，再分别发第二问核对原会话记忆。若 `setup.py init --host` 已返回四岗通过，直接沿用。在聊天中简报到位和缺席的岗位。无需为此制造工单、示例数据或运行实验。
3. 开始回答研究问题。能用已读论文或已有实验回答的部分先回答。明确了方向后，负责人自行选择任务、安排独立岗位并验收。遇到换会话或中断，先从当前页定位原单及原件。

## 宿主入口

| 宿主 | 项目级入口 |
| --- | --- |
| Codex | `AGENTS.md` 和 `.codex/agents/*.toml`。如新建配置尚未发现，在宿主信任的研究项目根新开会话后复查。 |
| Claude Code | `CLAUDE.md` 引入根约定，岗位在 `.claude/agents/`。 |
| Qoder | `AGENTS.md` 和 `.qoder/agents/`。使用 Agent 对话。 |
| WorkBuddy | 项目模式读取 `.codebuddy/CODEBUDDY.md` 和 `.codebuddy/agents/`。 |

只支持文件的宿主可由主会话沿原单办理。是否能独立执行、后台运行和跨会话恢复，以宿主的实际能力为准。

## 本地安装与核对

在临时目录解压，按实际客户端运行 `python3 -I -B setup.py init "研究目录" --host codex`，其他宿主分别用 `claude`、`qoder`、`workbuddy`。不传宿主时只安装文件。直接把模板作为研究目录时，先按上文分配项目标识，再执行 `team.py connect`。Windows 可用 `py -3`。可选 `--library "已有论文库的索引文件"` 只绑定入口。使用 Python 3.8 以上标准库。非空目录自动选用其中的 `yanxu-research/`，已识别的项目复用原位置。

用 `python3 -I -B setup.py check "项目根目录"` 只读核查文件。核查不启动岗位。若报告已有改动，保留定制和原件。文件型交接见[交接手册](host-guide.md)，示例见[可以直接讨论的问题](prompts.md)。
