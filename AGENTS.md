# AGENTS.md

## 项目说明

本项目是参考上游 deepseek-harness 的 `packages/core` 的学习型自研精简实现（UPSTREAM.json 写明 not a fork or full port），不是 fork，核心代码位于 `src/core/`。

目标是把框架精简为**最小可运行骨架**，后续用于爬虫和项目开发。当前按「最小骨架」推进；验收口径未与助教确认前，不要扩大重构范围。报告里不要按「裁剪 fork」叙事。

## 1. 验证与失败处理

任何改动后，依次运行：

```bash
npm run check && npm run build
```

两者全部通过才算完成（`check` 已含 typecheck + test + demo）。

如果失败：

1. 列出文件名、行号和报错原文；
2. 立即停下，等待确认；
3. 不许改测试去迁就代码；
4. 不许用 `any` 或 `@ts-ignore` 绕过问题。

## 2. 精简顺序

精简任务一次只动一层，顺序固定为：

```text
session → agent-loop → llm → agent
```

当前层验证通过后，才能进入下一层。不要跨层同时重构。

## 3. 删除与引用清理

- 删除文件前，先全仓 `grep` 确认没有引用。
- 先清理引用，再删除文件。
- 默认只做删除和引用清理，严禁改动保留功能的业务逻辑。
- 如果必须内联某段逻辑才能删干净，先停下说明原因，等待确认后再做。

## 4. 最小 core 红线

以下能力不允许在精简中移除或弱化：

- `session` 是 append-only 事件日志，消息必须由 `deriveMessages()` 派生；
- `repair.ts` 保留，并且可测试；
- `agent-loop` 是唯一包含循环逻辑的地方；
- 重试、超时、限流只允许放在 LLM adapter 内部；
- `tools` 包内不放任何具体工具实现；
- 系统提示词每轮重新拼接，但必须保持字节级稳定；
- 循环必须保留四种终止条件（均已实现）：
  a) 模型不再请求工具（正常完成）
  b) `cancel()` 中止（项目真实队列语义，见 `agent.md`）
  c) 达到 `maxSteps`（防死循环）
  d) 工具连续失败 N 次（防抖动空转烧 token；阈值 `maxConsecutiveToolFailures`，默认 3）
  工具报错时把错误信息回喂给模型，让它自己决定换方法，不要直接崩溃。

## 5. 已移除能力

以下能力已经移除，不要恢复：

- fork
- `request/header`（仅为历史记录，代码中已无此符号）
- `session/end-seed`、`isSeeded`、`inheritedEventCount`、`TurnEndReasonKind` 的 `'forked'`（仅为历史记录，代码中已无此符号）
- surface
- tool-history
- seq-ranges
- 权限审批体系
- `SessionStore.fork()`
- `snapshot()`
- `toolHistory()`
- `requestHeader()`

## 6. 能力沉淀

- 可复用能力做成注册工具，一个工具一个文件，`agent-loop/` 零改动。
- 跑通的任务固化成 `recipes/<name>.json`。
- 涉及网络的任务，先用 `load_fixture` 本地样本跑通。
- 生成后自己运行测试并修到全绿；全绿前不许说完成。
- 不做模型微调。

## 7. 爬虫合规

- 遵守 `robots.txt`；
- 只抓取公开数据；
- 控制抓取频率；
- 不绕过反爬机制；
- 不碰登录态和个人信息。

## 8. 代码约定

- API key 只走环境变量，不写进代码或仓库。
- TypeScript 严格模式，不使用 `any` 或 `@ts-ignore` 绕过检查。
- 代码、注释、README 必须同步修改。
- 项目已有 `createScriptedLlmAdapter` / `createFunctionLlmAdapter` / `createEchoLlmAdapter` 三种离线适配器，禁止另建 `MockAdapter` 或第二套 mock。

## 9. 每步输出与提交

每完成一步，汇报：

1. 改了哪些文件；
2. 为什么改；
3. 怎么验证；
4. diff 摘要。

如果改崩了，用 `git checkout` 回退。不要自动 `git commit`；每完成一层，提示确认后提交一次。

## 10. 当前已知事项

- 事件词汇表、README.md 和 agent.md 的旧描述已同步清理；seed/fork 相邻符号已清除。
- 仓库根目录有 agent.md（小写单数），不是 AI 自动加载的指令文件；保留为开发者维护指南，内容变更需同步。

## 11. 效率指标（实验报告要用）

每完成一层记录：文件数 / 总行数 / 最长函数行数 / 最大嵌套深度 /
LLM 调用次数 / 总 token / 端到端耗时 / 新增一个工具需改几个文件 /
能否离线 mock 测试。改前数值从 refactor 分支初始 commit 7dba0ea 取。
注意：该 commit 是在两轮精简之后才 git init 的，不含被删的 fork.ts 等文件，
只能作为后续 A~E 阶段基线，不能作为「精简前 vs 精简后」的对比。
若 UPSTREAM.json 记录了上游地址，可另行从上游重建精简前基线。

## 12. 任务台账自动维护

- `docs/product-requirements.md` 是本项目的任务台账，指标、里程碑状态、风险表都记在那里。
- 每完成一轮任务，必须同步更新它：把本轮实际改动填入指标「当前值」、
  把完成的里程碑标为「已完成」，并在风险表补充本轮新发现的风险。
- 只填真实测得的数据；查不到写「未取得」，严禁编数字或把「计划」写成「已完成」。
- 每轮结束顺带检查 `AGENTS.md` 本身是否与代码一致（尤其终止条件、命令、
  已移除能力清单），不一致就一并更新，并在汇报里说明改了哪几处。
- 台账更新与本轮代码一起提交，但不要自动 commit。
