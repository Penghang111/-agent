# agent.md

本文件给后续接手本项目的开发者或编码 Agent 使用。目标是快速理解运行时边界，避免在修改时破坏事件溯源和 turn/step 语义。

## 项目定位

`agent-harness` 是一个精简的 TypeScript Agent 运行时内核，参考 DeepSeek Harness `packages/core` 的核心机制，用于后续接入爬虫类工具。

它不是官方仓库的分支，也不包含 Cordis 插件系统、真实厂商 SDK、Web UI 或持久化后端。

## 技术栈

- TypeScript 5，严格模式
- Node.js，CommonJS，`module: nodenext`
- `ts-node` 直接运行示例和测试
- Node 内置 `node:test`
- 无第三方运行时依赖

## 常用命令

```bash
npm run typecheck   # 严格类型检查
npm run build       # 先清空 dist/ 再 tsc 输出
npm test            # 99 个运行时契约测试
npm run demo        # 运行 src/demo.ts 离线示例
npm run prompt      # 单次 prompt（src/main.ts prompt）；-- 追加参数
npm run chat        # 运行 src/main.ts 交互式终端（离线，无需 key）
npm run chat:live   # 加载 .env 后用 DeepSeek 真实适配器
./dsh               # 同 npm run chat；dsh --help 查看用法
./dsh --baseurl <url> --key <key> prompt "<text>"  # Harness Bench 无头模式
npm run check       # typecheck + test + demo
```

完整验收：

```bash
npm run check && npm run build
```

## 目录结构

```text
src/
├── app/
│   ├── index.ts          # main(argv): help / prompt / interactive
│   ├── config.ts         # argv + provider/key 校验
│   ├── runtime.ts        # Agent/Session/tools/LLM 装配
│   ├── prompt.ts         # 单次 prompt 执行
│   ├── trace.ts          # JSONL trace（.dsh/traces）
│   ├── llm-observe.ts    # 流式观察装饰器
│   ├── tui/              # 四区 TUI：index/state/view/theme/editor
│   ├── bench/            # Harness Bench：args/trace/result/index
│   ├── presets/          # 能力 preset：default / ops / bench
│   └── cli.ts            # 兼容 shim（旧测试导入）
├── plugins/
│   ├── attachment/       # 内存附件
│   ├── providers/
│   │   └── deepseek/     # DeepSeek SSE 适配器（fetch，零依赖）
│   ├── websearch/        # 搜索插件（types/tool/backends，默认 HN）
│   └── crawler/          # 抓取/解析/CSV/fixture 四个通用工具
├── core/
│   ├── agent/            # 队列、driver、turn 请求投影
│   ├── agent-loop/       # turn/step 执行循环与工具批次
│   ├── llm/              # 流式 LLM 适配器与消息组装
│   ├── scope/            # 作用域
│   ├── session/          # append-only 事件日志与 repair
│   ├── system-prompt/    # 系统提示词组装
│   └── tools/            # 工具注册表
├── tests/                # 契约测试
├── utils/                # 通用工具
├── env.d.ts              # 环境变量类型声明（只声明，不读值）
├── index.ts              # 公共导出
├── demo.ts               # 离线端到端示例
└── main.ts               # CLI 薄入口（只调用 app main）

dsh                       # 本地启动脚本；保持 cwd，可供 Harness Bench 直接调用
fixtures/websearch/       # websearch 真实搜索样本（离线测试）
fixtures/crawler/         # crawler 手写样本 + books/quotes 首页真实样本（离线测试）
recipes/books.json        # recipe #1：books 单页 → books.csv
recipes/quotes.json       # recipe #2：quotes 单页 → quotes.csv
tests/app/bench.spec.ts   # bench 参数/轨迹/产物/无头端到端（离线）
tests/plugins/websearch/  # websearch .spec.ts（顶层测试）
tests/plugins/crawler/    # crawler .spec.ts（含 books recipe 端到端）
```

## 运行时分层

```text
src/main.ts
  -> src/app/index.ts               help / prompt / interactive / bench
    -> src/app/config.ts            argv + provider/key 校验
    -> src/app/bench/               Runner 六参数、轨迹、<hb_result>
    -> src/app/runtime.ts           Agent/Session/tools/LLM 装配
    -> src/app/prompt.ts            单次 prompt
    -> src/app/tui/                 interactive 四区渲染（非 TTY 回退）
    -> src/app/presets/             按 preset 选择工具插件
    -> src/app/trace.ts             JSONL trace
      -> createAgent()
        -> core/agent/dispatch.ts       队列 + 单 driver
        -> core/agent/projection.ts     生成 LoopTurnRequest
          -> core/agent-loop/index.ts   turn/step 生命周期
            -> core/llm                 流式模型请求
            -> core/tools               工具注册与 schema
            -> core/session             事件落库
```

依赖方向从上到下。底层模块不要反向 import `agent`，否则会形成循环依赖。

## 核心不变量

### 1. Session 是唯一事实来源

- 所有状态变化都通过 `session.append(type, data)` 写入。
- 不维护第二份可变消息数组。
- 模型历史通过 `session.deriveMessages()` 从事件日志推导。
- 事件写入前会 JSON 克隆并深冻结，调用方不能修改已落库事件。

### 2. turn/step 边界必须闭合

正常顺序：

```text
turn/start
  step/start
    system/message
    user/message
    assistant/message
    tool/call
    tool/result
  step/end
  ...
turn/end
```

- 每个 `turn/start` 最终必须有 `turn/end`。
- 每个 `step/start` 最终必须有 `step/end`。
- 每个 `tool/call` 必须有且只有一条对应的 `tool/result`。
- 中断、恢复或异常时用 `session.repair()` 补齐边界，不要手写不完整的事件序列。

### 3. 队列语义不能混用

| 方法 | 队列 | 空闲时唤醒 | 运行中消费时机 |
| --- | --- | --- | --- |
| `followup(text)` | next-turn | 是 | 当前 turn 结束后开启新 turn |
| `steer(text)` | next-step | 是 | 下一个 step 开始时 |
| `inject(text)` | next-step | 否 | 运行中下一个 step；空闲时等待 |
| `cancel(reason?)` | - | - | 中止当前 turn 并清空两个队列 |

不要把 `inject()` 改成会唤醒空闲 Agent；这是队列语义测试覆盖的行为。

### 4. LLM 层只认流

- `LlmAdapter.stream()` 返回 `AsyncIterable<LlmStreamChunk>`。
- chunk 类型：`text-delta`、`tool-call`、`usage`、`done`、`error`。
- Session 只存组装后的 assistant 消息，不存供应商原始事件。
- 新增供应商时实现 `LlmAdapter` 并注册到 `createLlmRuntime([...])`，不要在 Agent Loop 里写厂商分支。

## 修改指南

### 新增工具

在业务层调用 `defineTool()`，再放入 `createToolRegistry([...])`：

```ts
const fetchPage = defineTool<{ url: string }, { status: number; text: string }>({
  name: 'fetch_page',
  description: 'Fetch one HTTP page.',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string' } },
    required: ['url'],
    additionalProperties: false,
  },
  async execute(input, ctx) {
    const response = await fetch(input.url, { signal: ctx.signal })
    return { status: response.status, text: (await response.text()).slice(0, 20_000) }
  },
})
```

要求：

- 工具名匹配 `/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/`。
- 描述不能为空。
- 参数校验由工具自己负责。
- 网络、文件等 I/O 必须转发 `ctx.signal`，保证 `cancel()` 有效。

### 新增 LLM 适配器

实现：

```ts
interface LlmAdapter {
  readonly provider: string
  stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamChunk>
}
```

注意：

- 不要吞掉 `AbortSignal`。
- 缺失 provider 时返回明确 `error` chunk，不要静默回退。
- 工具调用参数保持原始 JSON 字符串，由工具执行层解析。

### 修改 Agent 层

按职责改对应文件：

| 需求 | 文件 |
| --- | --- |
| 队列、driver、取消 | `core/agent/dispatch.ts` |
| turn 请求字段、系统提示词投影 | `core/agent/projection.ts` |
| provider/model 选择 | `core/agent/model-selection.ts` |
| 公开 Agent 类型 | `core/agent/runtime-types.ts` |
| 构造配置 | `core/agent/types.ts` |

不要在 `dispatch.ts` 里直接调用模型或工具；那是 `agent-loop` 的职责。

## 代码约定

- 保持严格 TypeScript，不使用 `any` 绕过类型检查。
- 公共函数写简短注释；内部实现保持直接。
- 新文件使用现有命名风格，导入使用相对路径。
- 不引入第三方运行时依赖，除非明确需要。
- 不自动生成无关 `docs/`；任务台账固定为 `docs/product-requirements.md`，其他项目文档保留根目录 `README.md`、`AGENTS.md`、`CLAUDE.md` 和本文件。
- 不要重新引入已删除的权限策略、fork、surface 投影或请求头历史，除非先更新测试和 README。

## 验收标准

一次修改至少满足：

1. `npm run check` 通过（typecheck + 99/99 tests + demo）。
2. `npm run build` 通过。
3. `npm run demo` 输出 `status: 'completed'` 和 `The sum is 5.`。
4. 新增行为有对应测试；修改队列或事件顺序时必须同步更新契约测试。
