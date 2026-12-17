# agent-harness

一个学习型自研的 TypeScript Agent 运行时精简实现，参考
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) `packages/core`
的 turn/step 与事件溯源机制。`UPSTREAM.json` 写明 not a fork or full port，本项目不是
官方 monorepo 的分支。

核心目标是把“智能体运行时”真正跑起来，而不只是接口占位：

- **事件溯源 Session**：append-only 事件日志是唯一事实来源，模型历史由日志推导。
- **顺序队列 Agent**：`followup()`、`steer()`、`inject()` 分别进入下一 turn / 下一步，取消时清空收件箱。
- **turn/step 循环**：一个 turn 可包含多个 step；每个 step 是一次模型流式请求和可选的工具批次。
- **流式 LLM 适配器**：核心只依赖 `LlmAdapter.stream()`，自带 Scripted / Function / Echo 离线适配器。
- **真实 provider 插件**：`src/plugins/providers/deepseek/` 用 Node 全局 `fetch` + SSE 接入 DeepSeek，核心保持 provider 中立。
- **Websearch 插件**：`src/plugins/websearch/` 包结构，默认免 key 的 HN 公开搜索；backend 由宿主配置，工具参数只有 `query` / `limit`，输出 `{ provider, results }`。
- **工具调用**：注册、JSON 参数解析、错误结果回投和 `tool/call` / `tool/result` 日志。
- **repair**：未闭合的 turn、step 和缺失的工具结果用合成事件补齐。
- **可观测事件**：直接订阅 `session.onEvent()`，Agent 层不维护第二套事件系统。
- **交互式 TUI**：`npm run chat` / `./dsh` 四区布局、流式行内重绘、上下历史与 Ctrl+C 取消；非 TTY 自动回退纯文本。

## 目录结构

```text
agent-harness/
├── src/
│   ├── app/
│   │   ├── index.ts            # main(argv): help / prompt / interactive
│   │   ├── config.ts           # argv、provider 白名单、key 校验
│   │   ├── runtime.ts          # Agent/Session/tools/LLM 装配
│   │   ├── prompt.ts           # 单次 prompt 执行
│   │   ├── trace.ts            # JSONL trace（.dsh/traces）
│   │   ├── llm-observe.ts      # 流式观察装饰器
│   │   ├── bench/              # Harness Bench：参数/轨迹/结果/无头执行
│   │   ├── tui/                # 四区终端 UI（state/view/theme/editor）
│   │   ├── presets/            # 能力 preset（default / ops / bench）
│   │   └── README.md           # app 层职责与依赖方向
│   ├── plugins/
│   │   ├── attachment/         # 内存附件
│   │   ├── providers/
│   │   │   └── deepseek/       # DeepSeek SSE 适配器
│   │   ├── websearch/          # websearch 插件（types/tool/backends）
│   │   └── crawler/            # 爬虫通用工具（fetch/parse/save/load）
│   ├── core/
│   │   ├── agent/              # 队列与驱动
│   │   ├── agent-loop/         # turn/step 循环
│   │   ├── llm/                # 流式 LLM 适配器
│   │   ├── scope/              # 作用域
│   │   ├── session/            # 事件溯源会话
│   │   ├── system-prompt/      # 系统提示词组装
│   │   └── tools/              # 工具注册表
│   ├── tests/                  # 运行时契约测试
│   ├── utils/
│   ├── index.ts                # 公共导出
│   ├── demo.ts                 # 离线端到端示例
│   └── main.ts                 # CLI 薄入口（只调用 app main）
├── dsh                         # 本地启动脚本；保持 cwd，可直接给 Harness Bench 调用
├── docs/
│   ├── product-requirements.md # 产品需求与验收台账
│   ├── tui-style.md            # TUI 风格规范
│   └── websearch.md            # websearch 能力/配置/后端接入
├── tests/
│   ├── app/
│   │   ├── bench.spec.ts       # bench 参数/轨迹/产物/无头端到端（离线）
│   │   └── presets/            # default / ops / bench capability 断言
│   └── plugins/
│       ├── websearch/          # tool.spec.ts + backends.spec.ts
│       └── crawler/            # 4 个工具 + 端到端 + books recipe .spec.ts
├── fixtures/
│   ├── websearch/sample.json   # websearch 真实搜索样本（离线测试）
│   └── crawler/                # 手写样本 + books/quotes 真实首页样本（离线测试）
├── recipes/
│   ├── books.json              # recipe #1：站点/选择器/字段/存储/频率
│   └── quotes.json             # recipe #2：新增爬虫只加配置，代码 0 改动
├── .editorconfig
├── .env.example
├── .gitignore
├── AGENTS.md
├── CLAUDE.md
├── LICENSE
├── README.md
├── UPSTREAM.json
├── agent.md
├── package-lock.json
├── package.json
├── tsconfig.json
└── tsconfig.test.json          # 顶层 tests 与 src 一起 typecheck
```

## 快速开始

### 离线（无需 API key）

```bash
npm install
npm run check && npm run build
npm run demo
npm run chat
./dsh
./dsh prompt "用一句话介绍你自己"
```

### 接入真实 provider

```bash
npm install
cp .env.example .env   # 取消注释并填入 DEEPSEEK_API_KEY 等真实值
npm run chat:live
```

`npm run chat:live` 通过 Node 22.9+ 内置的 `--env-file-if-exists=.env` 注入环境变量，
不引入 `dotenv`；缺少对应 key 时会在启动阶段提示并退出。live 模式使用
`src/plugins/providers/deepseek/` 的真实 SSE 适配器，默认 `deepseek-chat`；
详见该目录的 README。

### 接入 Harness Bench

`dsh` 已支持 Runner 的固定调用协议：

```bash
dsh --baseurl <模型地址> --key <临时凭据> prompt "<完整提示词>"
```

该模式无 TUI、不读 stdin、不要求人工确认；启动后领取一道题、自动完成后退出。行为如下：

- 模型地址按 OpenAI 兼容协议请求 `<baseurl>/chat/completions`，凭据只走
  `Authorization: Bearer`，不写日志、不打印；
- 模型名优先取 `DSH_BENCH_MODEL`，否则尝试 `GET <baseurl>/models` 取第一个；
  两者都没有时使用 `default`（平台代理若固定模型会忽略该字段）；
- 提示词里的 Markdown 图片附件先做一次非流式视觉预处理：提取可见文字、人物/作品/
  梗图出处、日期和数字；主循环只带文本走非流式（平台网关返回完整 JSON），
  避免每步重复发送图片；
- bench 主循环固定 `temperature: 0`；第 6 次模型调用后自动去掉工具、强制作答
  （`BENCH_FORCE_ANSWER_AFTER=6`）；研究类工具预算是 8 次（`BENCH_TOOL_BUDGET=8`），
  被禁用的 webfetch 尝试不占用预算；对显式要求网页抓取的任务（启动预检）缩短链路：
  主循环最多 3 次模型调用/20s 时限、webfetch 最多 2 次、maxSteps 5；图片预处理超时 20s；
- `dsh` 优先使用本机 Node 24+ 运行时（`/root/autodl-tmp/node-v24*/bin/node`）：
  Runner 设置的 `HTTP(S)_PROXY`、`NODE_USE_ENV_PROXY=1` 和 `NODE_EXTRA_CA_CERTS`
  由 Node 原生处理；Node <24 才回落到 `bench-proxy.cjs`（undici ProxyAgent）；
- 使用 `bench` preset：websearch（Tavily，默认且**硬上限 3 条**、单后端 5s；
  正文 1200 字、自动摘要仅作线索；不使用 360 后端——Runner 临时代理对 www.so.com 的
  TLS 校验会中止整题）、deep_search（硬上限 2 条结果、每条 1500 字、
  总 4000 字，只返回搜索内容/摘要、不抓取第三方页面）、webfetch（仅当题目明确要求“网页抓取工具/打开原文”时启用，预检题会启用；正式题禁用，只用搜索返回内容）
  和锁定当前工作目录的 `write_file`；不挂 crawler/read_file/DDG/HN（Runner anticheat 会在
  目标 HTTPS 证书验证失败时中止整题，所以 deep_search 不抓第三方页面）；
- `dsh` 会加载仓库 `.env`，因此 bench 可使用本机 `TAVILY_API_KEY`；模型临时凭据仍只
  从 `--key` 传入；
- 在**当前工作目录**写 `dsh_trace_<timestamp>_<pid>.jsonl`（每题一个，便于跑后逐题分析），并只在 stdout 输出一组
  `<hb_result>{answer,outputs,trace}</hb_result>`，成功退出码 0，失败非 0；
- 每题启动前直接删除上一题的 `dsh_trace*.jsonl`，不保留历史 trace 或答案，
  工作目录清空；模型只使用本题会话内的搜索结果，不复用上一题的轨迹或答案；
- **明确禁止记忆**：不得凭预训练知识直接回答，所有事实性答案必须由本题的
  websearch/deep_search/webfetch 结果支撑，每题至少检索一次；提示词和代码里
  不写入题目答案、人物映射或固定结论；机械校验：本题未出现
  websearch/deep_search/webfetch 调用时自动强制重检，仍无调用则拒绝提交并返回非 0；
- `dsh` 脚本不再 `cd` 到仓库目录，因此 Runner 的每题临时工作目录就是答案目录；
  通过 PATH 或符号链接调用也能回到仓库加载 `ts-node`。

Runner 首次跑分命令（登录需要参赛者自己的私有 User ID，本项目不代填）：

```bash
harness-bench login https://bench.ainami.tech:3071
harness-bench run --data-id websearch-bench@v1 -- dsh
```

`check` 已包含 typecheck、测试和 demo；`build` 先清空 `dist/` 再产出，避免陈旧产物。`npm run chat` / `./dsh`
启动四区 TUI，默认使用离线 Scripted 适配器，输入 `/exit` 或 Ctrl+D 退出，Ctrl+C 取消当前轮（退出码 130）。
非 TTY 输入会自动回退为纯文本循环。
`./dsh` 是同一入口的本地脚本；`./dsh prompt "..."` 单次执行且 stdout 只有正文，
`./dsh --help` 查看 Commands / Arguments / Options。

`npm run demo` 运行 `src/demo.ts`，使用离线脚本适配器完成一次真实工具调用，并验证：

1. 注入提示 + followup 输入被同一 turn 的首个 step 消费；
2. 模型首先发起 `add` 工具调用；
3. 工具执行并写入 `tool/result`；
4. 第二轮模型请求从事件日志推导出工具结果；
5. 最终回复写入 `assistant/message` 并由 `turn/end` 关闭。

`npm run check` 会先做严格类型检查，再执行 99 个离线契约测试和示例；全部通过后再运行
`npm run build`。

## 核心数据流

```mermaid
graph TD
  entry[src/index.ts] --> agent[core/agent]
  entry --> loop[core/agent-loop]
  entry --> llm[core/llm]
  entry --> session[core/session]
  entry --> scope[core/scope]
  entry --> tools[core/tools]
  entry --> prompt[core/system-prompt]
  entry --> attachment[attachment]
  entry --> utils[utils]

  agent --> loop
  agent --> session
  agent --> scope
  agent --> tools
  agent --> prompt

  loop --> llm
  loop --> session
  loop --> tools
  loop --> scope

  session --> llm
  tools --> llm
  tools --> scope
  prompt --> llm
  attachment --> utils
```

一次完整 turn 的可持久化过程：

```text
turn/start
  step/start
    system/message        系统提示词首次出现或变化
    user/message          followup / steer / inject 输入
    assistant/message     流式分片组装后的单条消息
    tool/call             每个工具调用先落日志
    tool/result           每个调用都有且只有一个结果
  step/end
  step/start             有工具调用或新 steer/inject 时继续
  ...
  step/end
turn/end                  completed / aborted / failed / max-steps / tool-failures
```

模型下一次请求只调用 `session.deriveMessages()`，不维护第二份可变消息数组。

## 队列语义

| 方法 | 队列 | 空闲时唤醒 | 运行中消费时机 |
| --- | --- | --- | --- |
| `followup(text)` | next-turn | 是 | 当前 turn 结束后开启新 turn |
| `steer(text)` | next-step | 是 | 下一个 step 开始时 |
| `inject(text)` | next-step | 否 | 若正在运行，下一个 step；空闲时保持等待 |
| `cancel(reason?)` | - | - | 中止当前 turn，并清空两个队列 |
| `whenIdle()` | - | - | 等待当前 driver 结束 |

Agent 层只保留三件事：两个队列、一个 driver、把 turn 交给 Agent Loop。实时观察请用
`session.onEvent()`；历史回放直接读取 `session.events`。

## 文件与职责

| 文件 | 职责与主要接口 |
| --- | --- |
| `src/index.ts` | 公共入口，统一导出各模块，提供 `HarnessDescriptor`、`createAgentHarness()`。 |
| `src/main.ts` | 薄入口：只调用 `src/app/index.ts` 的 `main()`。 |
| `src/demo.ts` | 离线端到端示例：脚本 LLM、工具调用与事件日志（`npm run demo`）。 |
| `src/app/index.ts` | `main(argv)`：校验后分发 help / prompt / interactive；interactive 调 `startTui()`。 |
| `src/app/tui/index.ts` | `startTui(runtime)`：session + delta 订阅、增量渲染、退出清理、非 TTY 回退。 |
| `src/app/tui/state.ts` | 纯状态：消息、流式缓冲、工具状态、步骤计数、错误。 |
| `src/app/tui/view.ts` | 四区渲染：状态栏 / 会话区 / 输入区 / 快捷键行；固定符号与颜色。 |
| `src/app/tui/theme.ts` | 8 个语义色 token、ANSI、`stripAnsi`、`NO_COLOR` / `TERM` 降级。 |
| `src/app/tui/editor.ts` | raw mode 多行输入、Shift+Enter、上下历史、Ctrl+C / Ctrl+D / Esc。 |
| `src/app/presets/types.ts` | `Preset` / `ToolPluginFactory`；`persona`/`prompt` 预留未消费。 |
| `src/app/presets/default.ts` | default preset：websearch + crawler 工具工厂。 |
| `src/app/presets/bench.ts` | bench preset：搜索/抓取 + cwd 作用域文件工具，供 Harness Bench 使用。 |
| `src/app/presets/index.ts` | `getPreset(id)` / `listPresets()`；default / ops / bench。 |
| `src/app/presets/README.md` | preset 概念、与 DSH/Cordis 的边界、新增 preset 步骤。 |
| `src/app/bench/args.ts` | Runner 六参数解析：`--baseurl` / `--key` / `prompt`，错误不回显 key。 |
| `src/app/bench/trace.ts` | 从 session 事件投影 bench JSONL：system turn 0、tool call/result 合并、key 脱敏。 |
| `src/app/bench/result.ts` | 收集 `write_file` / `save_csv` 产物并格式化唯一 `<hb_result>` 块。 |
| `src/app/bench/index.ts` | 无头执行：模型发现、bench preset、写轨迹、输出结果与退出码。 |
| `src/app/config.ts` | `parseArgs()` 纯解析 + provider 白名单 / 缺 key / `--config` 校验。 |
| `src/app/runtime.ts` | `createRuntime()`：Agent/Session/tools/LLM 装配，暴露 `cancel` / `whenIdle` / `lastError`。 |
| `src/app/prompt.ts` | `runOnce()`：单次执行，正文写 stdout，错误写 stderr。 |
| `src/app/trace.ts` | JSONL trace，默认 `.dsh/traces/<timestamp>.jsonl`，不写 key / prompt 正文。 |
| `src/app/llm-observe.ts` | 流式观察装饰器：转发全部 chunk，同时暴露 `text-delta`。 |
| `src/app/cli.ts` | 兼容 shim：仅为现有测试保留 `createChatAgent` 导入。 |
| `src/env.d.ts` | 环境变量类型声明（`DEEPSEEK_*` / `OPENAI_API_KEY`），只声明不读值。 |
| `src/tests/runtime.test.ts` | 8 个契约测试：工具循环、队列、取消、repair、边界闭合、重放一致性、新工具零改 agent-loop、工具连续失败上限。 |
| `src/tests/cli.test.ts` | CLI 离线冒烟测试：两轮上下文与事件边界闭合。 |
| `src/tests/deepseek-sse.test.ts` | DeepSeek SSE 离线测试：录制样本映射、分片一致性、缺 key 报错。 |
| `tests/app/bench.spec.ts` | 6 个离线测试：六参数解析、轨迹投影/脱敏、产物收集、`runBench` 无头端到端、bench preset 与模型覆盖。 |
| `tests/plugins/websearch/tool.spec.ts` | websearch 解析、畸形输入、插件注册、参数 schema（无 `provider`）。 |
| `tests/plugins/websearch/backends.spec.ts` | fixture backend → scripted tool-call → 最终回答，校验 tool 配对与边界。 |
| `tests/plugins/crawler/*.spec.ts` | 21 个离线测试：`fetch_page` 注入 fake fetch（超时/取消/截断）、`parse_html` fixture 提取与选择器边界、`save_csv` RFC 4180、`load_fixture` 越界/上限，以及 `load_fixture → parse_html → save_csv` 端到端。 |
| `tests/plugins/crawler/books-recipe.spec.ts` | recipe #1：读取 `recipes/books.json`，用 fixture 跑通三工具链路，断言 20 行 CSV、逗号书名转义、tool 配对与边界闭合。 |
| `tests/plugins/crawler/quotes-recipe.spec.ts` | recipe #2：读取 `recipes/quotes.json`，断言 10 行 CSV、引号/逗号转义、tool 配对与边界闭合。 |
| `recipes/books.json` | recipe #1：`books.toscrape.com` 单页 → 书名/价格/评分 → `books.csv`；含频率与合规约束。 |
| `recipes/quotes.json` | recipe #2：`quotes.toscrape.com` 单页 → 名言/作者/标签 → `quotes.csv`；新增爬虫只加此配置，已有代码 0 改动。 |
| `src/tests/tui-state.test.ts` | TUI 状态：流式、tool/call → tool/result 中间态、错误与非流式回复。 |
| `src/tests/tui-theme.test.ts` | 8 个色值与 tui-style.md 对齐、NO_COLOR 降级、stripAnsi。 |
| `src/tests/tui-integration.test.ts` | scripted 一轮 → 帧渲染：`›` / `●` 前缀、正文、ANSI 闭合。 |
| `src/tests/tui-editor.test.ts` | Shift+Enter、提交、上下历史、Ctrl+C / Ctrl+D。 |
| `src/plugins/websearch/index.ts` | `createWebsearchPlugin({ backend, defaultLimit })` 入口与注册。 |
| `src/plugins/websearch/types.ts` | `SearchBackend` / `SearchRequest` / `SearchResult`。 |
| `src/plugins/websearch/tool.ts` | `defineTool`、query/limit 参数、输出 schema 与 render。 |
| `src/plugins/websearch/backends/hackernews.ts` | 默认 HN backend + 纯解析函数。 |
| `src/plugins/websearch/README.md` | 配置、挂载、结果语义、能力边界、后端接入。 |
| `src/plugins/crawler/index.ts` | `createCrawlerPlugin({ cwd, fixtureDir, fetchImpl, ... })` 入口，一次注册 4 个工具。 |
| `src/plugins/crawler/{fetch-page,parse-html,save-csv,load-fixture}.ts` | 抓取（转发 `ctx.signal`）、正则选择器提取、RFC 4180 CSV、fixtures 读取。 |
| `src/plugins/crawler/README.md` | 参数、配置、能力边界（非 DOM 引擎）与合规说明。 |
| `src/plugins/providers/deepseek/adapter.ts` | DeepSeek `LlmAdapter`：fetch + SSE 流，转发 `AbortSignal`，零第三方依赖。 |
| `src/plugins/providers/deepseek/sse.ts` | 纯 SSE 解析器：文本/usage/工具调用/终止/错误 chunk。 |
| `src/plugins/providers/deepseek/index.ts` | `createDeepSeekAdapter()` 与 SSE 解析器导出。 |
| `docs/product-requirements.md` | 产品需求与验收台账：指标、里程碑状态和风险表。 |
| `src/core/llm/types.ts` | 消息/内容块、请求、流式 chunk、`LlmAdapter`、`LlmRuntime`、`LlmContext`。 |
| `src/core/llm/message.ts` | `createLlmMessage()`、工具结果消息、`assembleAssistantMessage()`、文本/调用提取。 |
| `src/core/llm/adapter.ts` | `AdapterRegistry`、Scripted / Echo / Function 适配器、缺失 provider 占位实现。 |
| `src/core/llm/index.ts` | `createLlmRuntime()`、`collectLlmStream()`、`createLlmContext()`。 |
| `src/core/session/types.ts` | 事件映射、事件信封、`SessionHeader`、`TurnEndReason` 和消息类型。 |
| `src/core/session/index.ts` | `Session` append-only 日志、`deriveMessages()`、`repair()`、`SessionStore`。 |
| `src/core/session/known-event-types.ts` | 事件词汇表、描述注册表与类型守卫。 |
| `src/core/session/repair.ts` | 检测未闭合 turn/step 与缺失工具结果，生成合成关闭事件。 |
| `src/core/agent/types.ts` | `AgentConfig`。 |
| `src/core/agent/runtime-types.ts` | `Agent`、`AgentStatus`、`QueuedInput`、`AgentRunResult`。 |
| `src/core/agent/dispatch.ts` | `RuntimeAgent`：两个输入队列、单 driver、`run()/cancel()/whenIdle()`。 |
| `src/core/agent/projection.ts` | 把配置和队列状态投影为 `LoopTurnRequest`。 |
| `src/core/agent/model-selection.ts` | 解析 provider/model/temperature/maxTokens。 |
| `src/core/agent-loop/types.ts` | turn/step 请求、事件、结果和 `AgentLoop` 契约。 |
| `src/core/agent-loop/index.ts` | `DefaultAgentLoop`：输入落库、请求组装、流式消费、工具批次和边界写入。 |
| `src/core/agent-loop/tool-loop.ts` | 顺序执行工具批次，处理 JSON、未知工具、异常与结果回投。 |
| `src/core/agent-loop/event-emitter.ts` | 类型化、隔离异常的事件发射器。 |
| `src/core/scope/types.ts` | `Scope`、`ScopeManager` 与作用域标识契约。 |
| `src/core/scope/index.ts` | `createScope()`、`createScopeManager()`。 |
| `src/core/tools/index.ts` | `defineTool()`、`ToolRegistry`、JSON Schema 声明、`createNoopTool()`。 |
| `src/core/system-prompt/index.ts` | `assembleSystemPrompt()`、工具索引与环境段落生成。 |
| `src/plugins/attachment/index.ts` | 内存附件存储与 `renderAttachments()` 文本投影。 |
| `src/utils/index.ts` | ID、JSON 克隆/深冻结、截断、abort 检查、deferred、工具输出序列化。 |

## Websearch 工具

`src/plugins/websearch/` 是包结构插件，通过 `createWebsearchPlugin({ backend, defaultLimit })`
导出；CLI/runtime 用 `plugin.register(tools)` 挂载，`agent-loop/` 零改动。

- backend 是**宿主配置**，不是工具参数；模型只能传 `query` 与 `limit`
- 默认 backend：`hackernews`（HN Algolia 公开 API，免 key，串行调用 + 1 秒最小间隔）
- 输出：`{ provider, results: [{ title, url, snippet }] }`，`provider` 用于溯源
- 解析：`parseHackerNewsSearchResponse()` 为纯函数；fixture 测试不联网
- 新增 Tavily / Serper 等后端：新建 `backends/<name>.ts` 实现 `SearchBackend`，
  通过 `createWebsearchPlugin({ backend })` 注入；`tool.ts` 不需要改

详见 `src/plugins/websearch/README.md` 与 `docs/websearch.md`。

## 后续接爬虫 Agent

Core 不包含任何爬虫逻辑。爬虫能力应作为工具注入，这样 Session、Agent Loop 和 LLM
适配器都不需要为了抓取网页而修改：

```ts
import {
  createAgent,
  createLlmRuntime,
  createScope,
  createToolRegistry,
  defineTool,
} from './src'

const scope = createScope('crawler')
const llm = createLlmRuntime([])

const fetchPage = defineTool<{ url: string }, { status: number; text: string }>({
  name: 'fetch_page',
  description: 'Fetch one HTTP page and return its status and truncated text.',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string' } },
    required: ['url'],
    additionalProperties: false,
  },
  async execute(input, ctx) {
    const response = await fetch(input.url, {
      redirect: 'follow',
      signal: ctx.signal,
    })
    const text = (await response.text()).slice(0, 20_000)
    return { status: response.status, text }
  },
})

const tools = createToolRegistry([fetchPage])
const agent = createAgent({
  provider: 'your-provider',
  model: 'your-model',
  llm,
  scope,
  tools,
})
```

建议后续把爬虫策略放在边界层，而不是 Core：

- 在工具层限制允许的 origin，防止任意 SSRF；
- 使用 `ctx.signal` 让 `cancel()` 能中断网络请求；
- 工具返回截断后的正文、状态码、最终 URL，避免撑爆上下文；
- 队列调度、去重、robots/rate limit 放在爬虫 Host 或工具层；
- 需要持久化时，订阅 `session.onEvent()` 或直接序列化 `session.events`。

## 当前边界

已实现：

- 事件命名和 turn/step 生命周期；
- `followup` / `steer` / `inject` 的队列与唤醒差异；
- 消息历史从事件日志推导；
- LLM 流式适配器与工具调用回投；
- 工具连续失败达到阈值时提前终止；
- 交互式 TUI：四区布局、流式行内重绘、历史、Ctrl+C 取消与非 TTY 回退；
- 未闭合 turn/step 的 repair。

刻意未包含：

- Cordis 插件/依赖注入体系、官方 379 个包和真实 Host/Client；
- 真实厂商模型适配器、网络请求、重试与限流；
- 权限策略、fork、surface 投影、请求头历史；
- 并行工具执行、sandbox、持久化后端、上下文压缩；
- 完整 JSON Schema 校验、多模态传输和 UI。
