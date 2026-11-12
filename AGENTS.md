# AGENTS.md

## 项目说明

本项目是 TypeScript 版 deepseekharness fork，核心代码位于 `src/core/`。

目标是把框架精简为**最小可运行骨架**，后续用于爬虫和项目开发。当前按「裁剪 fork」推进；验收口径未与助教确认前，不要扩大重构范围。

## 1. 验证与失败处理

任何改动后，依次运行：

```bash
npm run build && npm test && npm run demo
```

三者全部通过才算完成。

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
- 循环必须保留三种终止条件：正常完成、取消、达到最大步数（`maxSteps`）；错误作为失败路径记录。

## 5. 已移除能力

以下能力已经移除，不要恢复：

- fork
- `request/header`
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

## 9. 每步输出与提交

每完成一步，汇报：

1. 改了哪些文件；
2. 为什么改；
3. 怎么验证；
4. diff 摘要。

如果改崩了，用 `git checkout` 回退。不要自动 `git commit`；每完成一层，提示确认后提交一次。
