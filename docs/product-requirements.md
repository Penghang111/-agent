# 产品需求与验收台账

最后更新：2026-11-16

## 1. 项目定位

参考上游 deepseek-harness 的 `packages/core` 的最小可运行 Agent 骨架（见 `UPSTREAM.json`，not a fork or full port），用于课程作业与后续项目开发。

## 2. 可验收指标

| 编号 | 指标 | 验收方式 | 当前值 | 状态 |
| --- | --- | --- | --- | --- |
| M-01 | 核心源码规模 | 与上游 `packages/core` 对比 | 核心 2,438 行 / 上游 14,673 = 16.6%；src 总计 4,917 行（app 333 / plugins 1,019） | 已达成 |
| M-02 | 扩展成本 | 新增一个工具需改几个文件 | 1 个工具文件 + 1 处注册（CLI），agent-loop 0 改动；websearch 实测 | 已达成 |
| M-03 | 离线可复现 | 测试与 demo 是否联网 | 24/24 测试 + demo + CLI 全离线，无 API key | 已达成 |
| M-04 | 测试覆盖 | 契约测试数量 | 24 个（基线 4 个，+20） | 已达成 |
| M-05 | 文档一致性 | `AGENTS.md` / `agent.md` / `README.md` 与代码是否一致 | 2026-11-16 自检通过：三份文档与代码一致（含 CLI / 环境变量 / 插件） | 已达成 |
| M-06 | 效率：LLM 调用次数 | 同一 demo 改前改后 | 2 次（demo，2 个 step）；改前可比数据未取得 | 未取得 |
| M-07 | 效率：总 token | usage 统计 | 未取得（Scripted 适配器不提供 usage） | 未取得 |

数据说明：M-01 的核心值为 `src/core/**/*.ts` 行数（本轮未变），`src` 总计含 app / plugins；上游值为 `packages/core/*/src/**/*.ts` 行数，上游 commit `fcc0ad4`。M-03/M-04 来自 2026-11-16 的 `npm run check` 实测。

## 3. 里程碑

| # | 内容 | 状态 |
| --- | --- | --- |
| M0 | 地基：最小 core 骨架 + 事件溯源 + turn/step + 工具注册 | 已完成 |
| M1 | 精简：删 fork / request-header / surface / tool-history / seq-ranges / 权限体系 | 已完成 |
| M2 | 对齐：补 3 个契约测试、清残留、文档与代码一致 | 已完成 |
| M3 | 收尾：第四条终止条件（工具连续失败 N 次）+ seed/fork 残留 | 已完成（2026-11-12） |
| M4 | 爬虫工具与配方 | 待开始（等课程安排，暂不执行） |
| M5 | 交互式 CLI：app 层适配器装饰器 + 同一 Agent/Session 多轮对话 | 已完成（2026-11-16） |
| M6 | 环境加载与 key 注入：内置 `--env-file-if-exists` + 启动校验 | 已完成（2026-11-16；真实 key 经 `chat:live` 验证；收口见 M9） |
| M7 | DeepSeek provider 插件 + attachment 归位 `plugins/` | 已完成（2026-11-16） |
| M8 | Websearch 工具：`defineTool` + provider 接口 + HN 公开搜索 + fixture 离线测试 | 已完成（2026-11-16；真实 HN 调用验证） |
| M9 | websearch 工具 + CLI + 真实 provider 链路 | 已完成（2026-11-16；DeepSeek 实际调用 websearch 并回答） |
| M10 | app 重构：config/runtime/prompt/trace/index + dsh / prompt 模式 | 已完成（2026-11-16；16/16，core/plugins/tests 0 改动） |
| M11 | TUI：四区布局 + 8 色 token + 自管 editor + 降级/回退 | 已完成（2026-11-16；24/24，core 0 改动） |
| M12 | websearch 包化 + 顶层 tests + tsconfig.test.json | 已完成（2026-11-16；24/24，agent-loop/core 0 改动） |

> 口径说明：M6 仍指环境加载 / key 注入；本轮要求的「websearch 工具 + CLI + 真实 provider」收口记为 M9。

## 4. 风险与开放问题

| # | 类型 | 风险 | 缓解 |
| --- | --- | --- | --- |
| R1 | 验收口径 | 「最小 core」是继续裁剪还是另写更小实现，未与助教确认 | 问一句确认，避免方向返工 |
| R2 | 基线 | `git init` 在两轮精简之后，无「精简前」本地 commit | 用上游 `fcc0ad4` 做「参考源 → 最小实现」对比 |
| R3 | 数据 | 总 token / 端到端耗时不可比（无 usage、耗时含启动） | 改用 LLM 调用次数、改动文件数作代理指标，如实写未取得 |
| R4 | 合规 | 后续爬虫可能碰到登录鉴权 / 反爬 / 用户协议限制 | 遵守 `robots.txt`、只抓公开数据、控制频率，必要时改用公开数据集 |
| R5 | 文档漂移 | 多份文档（`AGENTS.md` / `agent.md` / `README.md` / 台账）可能随代码变化而过期 | 每轮按 `AGENTS.md` 第 12 节做一致性自检，发现即改 |
| R6 | 未完成能力 | 已实现 DeepSeek provider；OpenAI 等其他 provider 仍未接入 | 未知 provider 启动即提示「尚未实现」；新增 provider 走 `plugins/providers/<name>/`，不进 core |
| R7 | 真实链路 | 已关闭：2026-11-16 使用真实 `DEEPSEEK_API_KEY` 运行 `npm run chat:live`，完成流式对话；同日再次以 websearch 场景复验 | 后续修改 provider 时按同法复验；汇报只贴实际输出，不编造，不打印 key |
| R8 | 搜索范围 | 默认 `websearch` backend 仅覆盖 Hacker News 公开数据，不是通用网页搜索；Tavily / Serper 只预留 `SearchBackend` 接口 | 需要通用搜索时实现 `SearchBackend` 并通过 `createWebsearchPlugin({ backend })` 注入；key 从环境读取，工具不写死不打印 |
| R9 | 搜索源频率 / ToS | HN Algolia 公开 API 有速率限制与使用条款；高频调用可能被限流或封禁 | 串行调用、最小间隔 1 秒、`limit` 上限 10；只查公开信息，不绕反爬、不碰登录态 |

2026-11-12 自检发现并修正：README 目录树漏列 `docs/` 与根目录文档；AGENTS 第 10 节对 `agent.md` 的描述已过期；session README 仍使用 `surface` 旧术语。
2026-11-16 新增交互式 CLI 后，同步 AGENTS.md / README.md / agent.md 与台账，测试数更新为 9。
2026-11-16 CLI 实测：scripted 两轮上下文、turn/step 边界闭合、delta 拼接一致均通过；echo 分支可用，未知 provider 退出码 1；Ctrl+C 经 pty 验证走 `cancel()`，退出码 130。
2026-11-16 环境加载：Node v22.11.0 使用内置 `--env-file-if-exists=.env`，未引入 dotenv；`npm run chat` 离线无需 key，`npm run chat:live` 缺 key 时打印提示并以退出码 1 结束；临时 `.env` 注入验证通过后已删除。
2026-11-16 DeepSeek 插件：SSE 纯解析 3 个离线测试通过；本地 mock SSE 验证 fetch、usage、abort（服务端 socket 关闭）。`attachment` 已迁至 `src/plugins/attachment/`，全仓引用同步。
2026-11-16 真实链路验证：使用真实 `DEEPSEEK_API_KEY` 运行 `npm run chat:live`，完成一轮真实流式对话，R7 关闭。
2026-11-16 websearch：`fixtures/websearch/sample.json` 为真实 HN Algolia 响应（query=TypeScript，5 条）；离线测试 3 项通过（5 条结果字段、畸形输入、注册表）；真实 HN 单次调用返回 3 条；`agent-loop/` 改动 0 文件。
2026-11-16 收口：`build` 改为 `clean + tsc`，清理后 dist 108 个产物与 36 个源码文件一一对应、无缺失/多余；新增 websearch 离线 E2E 测试（tool/call 1 条、tool/result 1 条、边界闭合），全量 16/16；真实 `chat:live` 中 DeepSeek 调用 websearch（limit=10）并基于结果回答，输出未打印 key。
2026-11-16 app 重构：拆出 `app/{config,runtime,prompt,trace,index}.ts`，新增 `dsh` 与 prompt 模式；`main.ts` 变薄、旧 demo 迁 `src/demo.ts`；`cli.ts` 保留兼容 shim（因测试仍 import，且本轮禁止改 tests）。实测 Ctrl+C 退出码 130、缺 key/未知 provider 在 readline 前退出 1、prompt stdout 只有正文、trace 9 行合法 JSON 且无 key / prompt 正文；16/16 测试通过，core/plugins/tests 0 改动。

2026-11-16 TUI：按 docs/tui-style.md 实现 `app/tui/{theme,state,view,editor,index}.ts`；四区字符画、`› ● • ✓ ✗`、8 色 token 与 NO_COLOR/TERM 降级；自管 Shift+Enter/历史/Ctrl+C/Ctrl+D；非 TTY 回退纯文本。实测 TUI 两轮、上下历史、Ctrl+C 退出码 130 且复位光标/颜色、NO_COLOR 无颜色 ESC；prompt stdout 仍仅正文；24/24 测试，core/plugins 0 改动。

2026-11-16 websearch 包化：拆为 `plugins/websearch/{types,tool,index,backends/hackernews}.ts`；工具参数移除 `provider`（后端由宿主配置）；测试迁至顶层 `tests/plugins/websearch/{tool.spec.ts,backends.spec.ts}`，新增 `tsconfig.test.json` 与 `{src/tests,tests}` glob；测试仍为 24 个，`agent-loop/` 与 `core/` 0 改动。
