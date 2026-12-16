# 维护研序 DSH 插件

在本目录使用 Node.js 24 运行测试。第一条只调用 Node 标准库和包内模块。第二条需要已经安装的 DSH CLI，使用隔离的临时目录和离线模型回复，会启动真实 Web 宿主并在测试后关闭。

```sh
node test/check.mjs
node test/run-web.mjs
npm pack --ignore-scripts
```

可通过 DSH_BIN 指定 CLI 路径。安装验收可在测试进程上设置 YANXU_TEST_PACKAGE 指向已核实的打包文件。请勿在自己的研究项目中运行验收，或把 API 密钥、会话、论文及产物放入插件目录。

- 测试工具权限时分别使用 DSH Web 0.2.2-rc.5 和 0.3.0-rc.2。检查四个主管实际能看到的工具，再尝试从每个主管会话直接调用负责人专用工具。旧版工具声明、切换后的岗位和确认阶段都不能绕过执行校验。
- 宿主适配在 host.mjs，角色和工具注册在 index.mjs。项目边界、投递和事务分别见 project.mjs、team.mjs 与 storage.mjs。
- 论文读取见 papers.mjs 和 paper-worker.mjs。pdf.min.mjs、pdf.worker.min.mjs、pdf-license.txt 原样来自 pdfjs-dist 6.5.438 的 legacy/build 目录和 LICENSE。升级时核对原包，保留许可证。
- kit.json 是这个插件版本的初始化快照。更新其中的工作流时同步核验内嵌的 yanxu-kit.json。项目按当前版本初始化，已有研究不应被覆盖。
- 工作记录的整理见 context.mjs。文件回执、验收和异议分别见 receipts.mjs 与 review.mjs。协议变更请覆盖新项目、接续、同一工单重复投递和失败恢复。
- 打包以 package.json 的 files 为准。发行前核对打包清单、在空目录中验证安装与接续，并核对索引中的版本、提交和安装路径。请使用合成样例复现问题。
