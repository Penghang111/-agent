# AGENTS.md — DSH 最小 core 项目工作指南（唯一版本）

> 本文件是**唯一权威版本**，长期规则写这里，当日任务在对话里下。
> 位置：仓库根目录（与 `package.json` 同级）。Claude Code / Codex / Cursor / Copilot 均可读取。
> 配套 `CLAUDE.md` 只含一行 `@AGENTS.md`，保证新旧版本 Claude Code 都能加载且不重复。
> 章节编号固定为 1~12，`docs/product-requirements.md` 的 R5 引用了第 12 节，不要改编号。

## 项目说明

- TypeScript **学习型自研精简实现**，参考上游 `deepseek-harness` 的 `packages/core`
  （`UPSTREAM.json`：0.2.2-rc.1 / commit `fcc0ad4` / "not a fork or full port"）。
  **不是 fork**，报告里不要按「裁剪 fork」叙事。
- 目标：最小可运行 Agent 骨架，用于课程作业与后续爬虫 / 项目开发。
- 当前状态：精简已完成，`npm run check && npm run build` 全绿（149/149 测试、demo 输出
  `status: 'completed'` / `The sum is 5.`）。`dsh` 已接入 Harness Bench 无头协议
  （`--baseurl` / `--key` / `prompt`）。详见 `docs/product-requirements.md`。
- ⚠️ 未决前提：「最小 core」是继续裁剪还是另写更小实现，未与助教确认（台账 R1）。
  确认前不扩大重构范围、不重写整个 core。

## 1. 验证与失败处理

任何改动后依次运行：

```bash
npm run check && npm run build
```

`check` 已含 typecheck + test + demo；`build` 先清空 `dist/` 再生成并校验 `declaration: true`。

- 全绿才算完成。失败时列出**文件名 + 行号 + 报错原文**，停下等确认。
- 不许改测试去迁就代码，不许用 `any` / `@ts-ignore` 绕过检查。

## 2. 精简顺序

一次只动一层，顺序固定：

```text
session → agent-loop → llm → agent
```

当前层验证通过后才进下一层，不跨层同时重构。
**体检已证明 `llm/` 与 `agent/` 下 11 个文件全部有引用、无重复实现，
不再删这两个目录下的文件**——精简已到头，再删即为删而删。

## 3. 删除与引用清理

- 删文件前先全仓 `grep` 确认无引用；**先清引用，再删文件**。
- 默认只做「删除 + 引用清理」，严禁改动保留功能的业务逻辑。
- 确需内联某段逻辑才能删干净，先停下说明原因，等确认后再做。

## 4. 最小 core 红线（不许简化掉）

- `session` 是 **append-only 事件日志**，唯一事实源；模型可见消息由
  `deriveMessages()` 从事件流**派生**。禁止退化成 `messages: []` 数组。
- 事件写入前 JSON 克隆并深冻结；`repair.ts` 负责从日志重放恢复，必须保留且可测。
- **turn/step 边界闭合**：每个 `turn/start` 有 `turn/end`、每个 `step/start` 有
  `step/end`、每个 `tool/call` 有且只有一条 `tool/result`。
- **队列语义不能混用**：`followup` / `steer` / `inject` / `cancel` 各自行为由契约测试覆盖，
  `inject()` 不得唤醒空闲 Agent。
- `agent-loop` 是**唯一含循环逻辑**的地方；重试、超时、限流一律不许写进 loop。
- `llm` 是 provider 中立的 seam，且**只认流**：`LlmAdapter.stream()` 返回
  `AsyncIterable<LlmStreamChunk>`（text-delta / tool-call / usage / done / error）。
  新增供应商实现 `LlmAdapter` 并注册，不要在 loop 里写厂商分支。
- `tools` 只放注册表 + 执行流水线，包内不放任何具体工具实现。
  新增工具用 `defineTool<In, Out>({ name, description, parameters, execute(input, ctx) })`
  + `createToolRegistry([...])`；I/O 必须转发 `ctx.signal` 保证 `cancel()` 有效。
- 系统提示词每轮重拼但内容**字节级稳定**（保 KV cache 前缀命中）；历史只追加不重写。
- 循环**四种终止条件**（均已实现，契约测试覆盖连续失败分支）：
  a) 模型不再请求工具（正常完成）
  b) `cancel()` 中止
  c) 达到 `maxSteps`
  d) 工具连续失败 N 次（默认阈值 3，可配置）
  四条并列，不要互相替换；工具报错时把错误信息回喂模型，不要直接崩溃。
- 底层模块不得反向 import `agent`，避免循环依赖。

## 5. 已移除能力（不要恢复）

`fork` · `request/header` 与 `ensureRequestHeader()` · `surface` 投影 · `tool-history` ·
`seq-ranges` · 权限审批体系（`PermissionPolicy` / `PermissionAction` /
`createPermissionRequest` 等） · `SessionStore.fork()` · `snapshot()` ·
`toolHistory()` · `requestHeader()` · `session/end-seed` · `isSeeded` ·
`inheritedEventCount` · `TurnEndReasonKind` 里的 `'forked'`

已删文件：`session/{fork,request-header,seq-ranges,surface,tool-history,preparation}.ts`、
`scope/permission.ts`。
> 本清单仅为**历史记录**，代码中已无上述符号；发现残留引用就清掉，不要把文件加回来。

## 6. 能力沉淀（面向后续爬虫 / 项目开发）

- **不做模型微调**：能力提升只通过「加工具 + 加配方 + 补测试」实现。
- **工具化**：可复用能力做成注册工具，一个工具一个文件，`agent-loop/` 零改动；
  选择器、站点地址、字段清单等可变项放配置文件，不写死在代码里。
- **配方化**：跑通的任务固化为 `recipes/<name>.json`（目标 + 字段 + 选择器 + 存储）。
- **离线优先**：涉及网络的任务先用 `load_fixture` 在本地样本跑通，再访问真实目标；
  每个任务必须有基于 fixture 的断言测试。
- **自动验收**：生成后自己跑到全绿，全绿前不许说完成。
- **爬虫通用工具已按课程 B 阶段落地**：`plugins/crawler/` 提供
  `fetch_page` / `parse_html` / `save_csv` / `load_fixture`，离线测试在
  `tests/plugins/crawler/`。
- **recipe #1 / #2 已按 C、D 阶段固化**：`recipes/books.json`、`recipes/quotes.json`
  记录站点 / 选择器 / 字段 / 存储路径 / 频率；新增爬虫只加一个 recipe 文件，
  可变项只放 recipe。D 阶段实测已有代码改动为 0。
  `fixtures/websearch/` 与 `fixtures/crawler/` 只用于离线解析测试，不抓取分页。

## 7. 合规与安全闸

- **禁止记忆**：不得把题目答案、人物映射或固定结论写进提示词、配置或代码；
  bench 的每道题都必须以本题的 websearch/deep_search/firecrawl/webfetch/analyze_image 结果为依据，
  至少检索一次，不得凭预训练知识直接作答或编造来源。题目 ground truth 与
  现行网页冲突时，如实报告冲突，不用历史答案覆盖搜索结果。机械校验：
  `runBench` 检查本题是否调用过 websearch/deep_search/firecrawl/webfetch/analyze_image；没有则强制
  再检索一轮，仍没有就拒绝提交并返回非 0。
- **bench 架构红线**：`src/app/bench/instructions.ts` 是最小通用 system prompt，
  禁止写题目答案、人物/机构实体名、题型 playbook 或任何提示词调优规则。
  能力只放在代码、工具和机械校验里；不得再新增按题型注入的 task plan。
  快照测试锁定最小 system prompt，后续优化不得把答案示例、题目诱导或调优
  说明写回提示词。

- 遵守 `robots.txt`、只抓公开数据、控制请求频率、不绕过反爬、
  不碰登录态和个人信息；必要时改用公开数据集。
- 对外发送、删除文件、改权限、金额类操作：**必须人工确认**。
- 每步留日志：输入、输出、耗时、失败原因，便于回滚。
- 涉及专业结论、数据、代码行为的内容，最终由我复核。

## 8. 代码约定

- TypeScript 严格模式，不关 `strict`，不用 `any` / `@ts-ignore` 绕过。
- API key 只走环境变量（如 `DEEPSEEK_API_KEY`），不写进代码、不提交。
- `llm/adapter.ts` 已有 `createScriptedLlmAdapter` / `createFunctionLlmAdapter` /
  `createEchoLlmAdapter` 三种离线适配器，测试与 demo 靠它们离线跑通。
  **禁止另建 `MockAdapter` 或第二套 mock**。
- 真实 provider 适配器放 `plugins/providers/<name>/`（当前为 `deepseek`），
  网络 I/O 与厂商 SSE 解析留在插件层，**不得进入 `core/llm/`**。
- 不引入第三方运行时依赖，除非明确需要。
- **代码、注释、README、台账必须同步**：删了能力就删对应事件类型、旧注释和文档描述，
  不留残影（`session/README.md` 的 "surface replace" 旧术语已清）。
- **改动隔离（软约束，尽量而非强制）**：改动前用一两句话声明影响面（计划改的文件、触及的模块数）；
  改动方式上优先扩展、少动已有签名——能加新文件就不改老文件，能加带默认值的可选参数
  就不改函数签名，能组合就不侵入。触及多个模块时不用停下，但要说明原因；
  改完后汇报实际文件清单与触及模块数，供复盘。
- **依赖方向（唯一硬约束）**：`core/` 不 import `app/`、`plugins/`；底层不反向 import `agent`；
  新增工具走「加文件 + 注册」。违反依赖方向必须停下确认，其余情况可自主发挥。

## 9. 每步输出与提交

每完成一步汇报四件事：改了哪些文件 / 为什么 / 怎么验证 / diff 摘要。
崩了就 `git checkout` 回退，不要攒到一起调。
**不要自动 `git commit`**；每完成一层提示我提交一次，便于做改前/改后对比。

## 10. 当前已知事项

- bench 运行环境：`dsh` 优先使用 `/root/autodl-tmp/node-v24.24.0-linux-x64/bin/node`（Node 24+）；
  Node 24+ 原生处理 Runner 的 `HTTP(S)_PROXY` / `NODE_USE_ENV_PROXY=1` /
  `NODE_EXTRA_CA_CERTS`；Node <24 才回落到 `bench-proxy.cjs` + undici ProxyAgent。
- bench 搜索：websearch 以 Tavily 为主，Tavily 失败（HTTP 432 等）时回退 Firecrawl
  `/v2/search` 完整页面 Markdown（每条 1500 字），后端超时 16s（bench 已移除本地直连
  `m.so.com`，避免目标 TLS 风险）。Tavily 新 key 验证 200；Firecrawl key 2026-12-27
  验证可用（剩余额度见账号）。页面读取全部走服务端：**Firecrawl scrape → Tavily
  `/extract`**，不再本地直连任意目标站点；402 时本任务内跳过 Firecrawl。实测可读微博、
  抖音短链、YouTube、vidIQ 并抽取图片 URL。
- bench 页面读取与显式 Firecrawl 工具：preset 暴露 `firecrawl` 工具（action=search 返回
  完整 Markdown 搜索结果；action=scrape 返回正文/过滤图片/links/headings 并支持
  offset/maxChars 渐进读取），与 websearch/deep_search/webfetch 共用研究预算；`webfetch`
  与 `deep_search` 的页面正文也走 **Firecrawl**（`src/plugins/firecrawl`，`/v2/scrape`
  返回主内容 Markdown + 图片 URL；deep_search 对 Tavily 命中结果也用 Firecrawl 重抓正文，
  默认 2 条×2500 字/总 5000）。Firecrawl 服务端抓取/渲染，Agent 不直连第三方目标；
  `FIRECRAWL_API_KEY` 可选，未设置时使用匿名端点。`webfetch` 对所有题可用（普通题最多
  20 次、预检 2 次），并设本次任务内 URL 缓存（同一 URL 重复打开不占配额/预算，final URL
  也缓存）。
  `analyze_image` 只把图片 URL 交给平台视觉模型（Markdown 图片附件，平台服务端取图），
  **不做本地图片下载**，避免任意图床的 TLS 证书问题中止整题；按图片 URL 缓存，每题最多 6 次
  视觉请求、累计 140s 上限、单次 70s，剩余时长不足 15s 时不再发起新请求；图片预处理超时
  60s、输出上限 4000 tokens。
  所有平台模型流由 `trackPlatformModelCalls` 计数，提交前要求至少一次 `done` 完成调用，
  避免出现“未调用平台模型/无 Token 消耗”；dsh 同时识别大小写 HTTP(S)_PROXY。
  代码内置已知会破坏 Runner HTTPS 校验的域名跳过列表。
   bench 工具失败会以普通工具结果回喂错误（不触发 core 的连续失败终止），失败调用
  不消耗研究预算与 webfetch 次数。默认仍每题清理旧 trace；仅 `DSH_BENCH_KEEP_TRACES=1`
  保留同一轮全部 trace 供分析（读完即删）。

- `agent.md` 是项目自带的维护说明（架构、核心不变量、扩展方式、验收标准），
  内容有效、**不是 AI 自动加载的指令文件**，保留不要删。
- `docs/product-requirements.md` 是任务台账，`README.md` 是对外说明，三者与代码同步维护。
- 无关 `docs/` 不自动生成，但任务台账固定为 `docs/product-requirements.md`。
- 目录速览：
  ```
  src/
    core/session/        append-only 事件日志 + deriveMessages + repair
    core/agent-loop/     唯一主循环 + tool-loop
    core/agent/          队列 / driver / turn 投影（接口 + 运行时）
    core/llm/            流式适配器 + 消息组装
    core/scope/          每个 agent 的独立注册空间
    core/system-prompt/  段落注册 + 每轮渲染
    core/tools/          注册表 + 执行流水线（不含具体工具）
    app/index.ts         app 入口（help / prompt / interactive）
    app/config.ts        argv 解析 + provider/key 校验
    app/runtime.ts       Agent/Session/tools/LLM 装配
    app/prompt.ts        单次 prompt 执行
    app/trace.ts         JSONL trace（.dsh/traces）
    app/llm-observe.ts   app 层流式观察装饰器（onDelta）
    app/tui/             四区 TUI：index/state/view/theme/editor
    app/bench/           Harness Bench 无头模式：args/trace/result/index
    app/presets/         能力 preset：types/default/ops/bench/index（工具工厂注册）
    app/cli.ts           兼容 shim（旧测试导入 createChatAgent）
    env.d.ts             环境变量类型声明（DEEPSEEK_* / OPENAI_API_KEY）
    plugins/attachment/  内存附件（后续 fixture 载体，保留）
    plugins/providers/   真实 provider 适配器（deepseek，零第三方依赖）
    plugins/websearch/   模块化搜索插件（types/tool/backends，默认 HN）
    plugins/webfetch/    打开单个网页（正文 + 页面图片 URL）
    plugins/vision/      analyze_image（宿主注入视觉分析器）
    plugins/crawler/     爬虫通用工具（fetch_page/parse_html/save_csv/load_fixture）
    main.ts              CLI 薄入口（只调用 app main）
    demo.ts              离线 demo（npm run demo）
    index.ts             公共导出
    tests/               契约测试
  dsh                    本地启动脚本
  fixtures/websearch/    websearch 真实搜索样本（离线测试，不联网）
  fixtures/crawler/      crawler 手写样本 + books/quotes 真实首页样本（离线测试，不联网）
  recipes/books.json     recipe #1：books.toscrape.com 单页 → books.csv
  recipes/quotes.json    recipe #2：quotes.toscrape.com 单页 → quotes.csv
  tests/plugins/websearch/  websearch 的 .spec.ts（顶层测试，tsconfig.test.json 覆盖）
  tests/plugins/crawler/    crawler 的 .spec.ts（含 books recipe 端到端）
  docs/product-requirements.md   任务台账
  ```
- 已知残留已清完；**文档漂移**作为风险记在台账 R5，靠第 12 节每轮自检兜住。

## 11. 效率指标（实验报告要用）

| 指标 | 采集方式 | 当前值 |
| --- | --- | --- |
| 核心源码规模 | 与上游 `packages/core` 对比 | 2,438 行 / 上游 14,673 行 = **16.6%** |
| 文件数 / 总行数 / 最长函数 / 最大嵌套 | `git diff --stat` + AST 统计 | 最长函数 150 行 `runTurn`，嵌套深度 5 |
| 新增一个工具需改几个文件 | 实操验证 | **1 个工具文件 + 1 处注册，`agent-loop/` 0 改动** |
| 新增一个爬虫需改几个文件 | 实操验证（books → quotes） | **1 个 recipe 文件，已有代码 0 改动** |
| 契约测试 / 能否离线 | `npm test` | **149 个，全离线、无 API key** |
| Harness Bench 接入 | 本地假 OpenAI 服务 + Runner 真实跑分 | 六参数、cwd 保持、`<hb_result>`、JSONL 轨迹通过；三轮官方 **100%（7/7）**：76,897 / 83,120 / 113,111 token，103,636 / 127,682 / 157,246ms，均第 1（首轮 2,700,135 / 475,550ms、42.86%）；第 8 次调用起强制收尾防 max-steps；平台偶发评判失败（R23）；2026-12-14 平台更新（Runner `a33102e6`，`websearch-bench@v1` 改为 5 题）后新增 runner 代理引导与 bench 强制非流式，真实跑分 5/5 执行成功（`run_xlcxf...`，78,157 token / 92.58s），成绩待平台公布 |
| LLM 调用次数 | 同一 demo 改前改后 | 2 次；改前可比数据未取得 |
| 总 token | usage 统计 | **未取得**（Scripted 适配器不提供 usage） |
| 端到端耗时 | 计时 | 中位 1.664 秒，**含 npm + ts-node 启动** |

口径说明：上游是完整 harness 的 10 个包（含沙箱 / 权限 / 压缩 / 子代理 / Skills / MCP），
本地是「只实现核心脊柱、非目标能力不做」，**不是删掉 83% 功能**。
总 token 与耗时不适合当「效率提升」证据，改用 LLM 调用次数与改动文件数作代理指标；
查不到就写「未取得」，**严禁编数字**。
`git init` 发生在两轮精简之后，无「精简前」本地 commit，故用上游 `fcc0ad4` 做
「参考源 → 最小实现」对比（台账 R2）。

## 12. 任务台账自动维护

- `docs/product-requirements.md` 是本项目的任务台账，指标、里程碑状态、风险表都记在那里。
- **每完成一轮任务，必须同步更新它**：把本轮实际改动填入指标「当前值」、
  把完成的里程碑标为「已完成」，并在风险表补充本轮新发现的风险。
- 只填真实测得的数据；查不到写「未取得」，严禁编数字或把「计划」写成「已完成」。
- 每轮结束顺带检查 `AGENTS.md` 本身是否与代码一致（尤其终止条件、命令、
  已移除能力清单），不一致就一并更新，并在汇报里说明改了哪几处。
- 台账更新与本轮代码一起提交，但不要自动 `commit`。
