# app 层

`src/app/` 是唯一允许做“终端交互 + 组装”的层。它只调用 `core/` 与
`plugins/` 的公开接口；**`core/` 不得反向 import `app/` 或 `plugins/`**。

## 职责

| 文件 | 职责 |
| --- | --- |
| `index.ts` | `main(argv)`：bench 检测 → 解析 → 校验 → 建 runtime → 分发 help / prompt / interactive；interactive 调用 `startTui(runtime)` |
| `config.ts` | `parseArgs()` 纯函数；provider 白名单、缺 key、`--config` 存在性校验；非法输入返回明确错误 |
| `bench/args.ts` | Harness Bench 六参数解析：`--baseurl`、`--key`、`prompt`；key 不出现在错误信息 |
| `bench/trace.ts` | session 事件 → 严格 JSONL：system turn 0、tool call/result 合并、seq 连续、key 脱敏 |
| `bench/result.ts` | 收集 `write_file` / `save_csv` 产物，格式化唯一 `<hb_result>` 块 |
| `bench/index.ts` | `runBench(argv)`：模型发现、bench preset、单题执行、写轨迹、stdout 结果与退出码 |
| `runtime.ts` | `createRuntime(config, hooks)`：组装 Agent / Session / tools / LLM，暴露 `cancel()`、`whenIdle()`、`lastError()` |
| `prompt.ts` | `runOnce(runtime, text)`：单次执行，只把最终回答写 stdout，错误写 stderr |
| `trace.ts` | `createTrace(config)`：JSONL trace，默认 `.dsh/traces/<timestamp>.jsonl` |
| `llm-observe.ts` | `createObservingLlmAdapter()`：逐 chunk 转发给 Agent Loop，同时把 `text-delta` 交给 `onDelta`；不改变流式协议 |
| `cli.ts` | **兼容 shim**：仅为现有 `src/tests/cli.test.ts` 的 `createChatAgent` 导入保留，能力已全部在 `runtime.ts`；测试迁移后可删除 |
| `tui/index.ts` | `startTui(runtime)`：订阅 session 事件与 runtime delta，增量渲染、提交/steer、退出清理；非 TTY 回退纯文本 |
| `tui/state.ts` | 纯状态 reducer：Session 事件 + delta → 消息、流式缓冲、工具状态、步骤计数、错误 |
| `tui/view.ts` | 四区纯渲染：状态栏 / 会话区 / 输入区 / 快捷键行；固定符号与颜色 |
| `tui/theme.ts` | 8 个语义色 token、ANSI、`stripAnsi`、`NO_COLOR` / `TERM` 降级 |
| `tui/editor.ts` | raw mode 多行输入、Shift+Enter、上下历史、Ctrl+C/Ctrl+D/Esc |

## 三种模式共用同一套装配

```text
dsh                 -> parse/resolve -> createRuntime -> startTui (TUI; 非 TTY 回退纯文本)
dsh prompt "..."    -> parse/resolve -> createRuntime -> runOnce -> stdout
dsh --help          -> parse/resolve -> help（不建 runtime，不需要 key）
dsh --baseurl ... --key ... prompt "..." -> bench/run -> bench preset -> trace + <hb_result>
```

bench 模式由 `isBenchInvocation()` 在普通 `parseArgs()` 之前分流，因此离线 CLI
不会因为新增参数而改变行为。

`config.ts` 的校验发生在 runtime / TUI / readline 创建之前，因此缺 key、
未知 provider、非法参数不会把非交互进程卡在 stdin 上。

## 输出与 trace

- interactive：TUI 四区布局；流式 delta 只重绘当前助手行；`/exit`、Ctrl+D 正常退出，
  Ctrl+C 走 `cancel + whenIdle + 清理 + exitCode 130`。
- prompt：stdout 只有最终回答正文；错误与诊断信息只走 stderr。
- bench：stdout 只有一组 `<hb_result>{answer,outputs,trace}</hb_result>`；轨迹写到
  当前工作目录的 `dsh_trace_<timestamp>_<pid>.jsonl`（每题一个文件，已被
  `.gitignore` 忽略）。每题启动前直接删除上一题的 `dsh_trace*.jsonl`，不保留
  历史 trace 或答案，当前工作目录保持干净；模型只使用本题会话内的
  搜索结果，不读取上一题的轨迹或答案。**明确禁止记忆**：不得凭预训练知识直接
  回答，所有事实必须由本题检索结果支撑，每题至少检索一次；本题没有
  websearch/deep_search/webfetch 调用会被强制重检，仍无则拒绝提交。临时 key 会从轨迹和
  最终回答中脱敏；提示词里的 Markdown 附件链接只保留 `附件 N` 标签，不把带签名的
  URL 写进轨迹。图片附件先通过一次非流式视觉请求提取文字/实体/梗图线索/数字日期，
  主循环只带文本走非流式（平台网关返回完整 JSON）；视觉请求失败时才回退为带图非流式。
  `dsh` 优先使用本机 Node 24+，由 Node 原生处理 Runner 的 `HTTP(S)_PROXY` /
  `NODE_USE_ENV_PROXY=1` / `NODE_EXTRA_CA_CERTS`；Node <24 才加载 `bench-proxy.cjs`。
  `DSH_BENCH_DEBUG=1` 可写
  只含时序/大小/图片分析长度的调试 JSONL，便于排查单题超时。
- trace：写到 `.dsh/traces/`（已被 `.gitignore` 忽略），只记录事件类型、序号、模式等元数据；
  不写 API key、完整 prompt 或消息正文，字符串还会做二次脱敏。
- TUI 风格与交互细节见 `docs/tui-style.md`。

## 相关命令

```bash
./dsh --help
./dsh
./dsh prompt "用一句话介绍你自己"
npm run prompt -- --provider deepseek "用一句话介绍你自己"
npm run chat:live
# Harness Bench（由 Runner 调用，需要平台临时 key）
./dsh --baseurl http://127.0.0.1:PORT/v1 --key demo-key prompt "把 42 写入 answer.txt"
```
