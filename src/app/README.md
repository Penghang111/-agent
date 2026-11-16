# app 层

`src/app/` 是唯一允许做“终端交互 + 组装”的层。它只调用 `core/` 与
`plugins/` 的公开接口；**`core/` 不得反向 import `app/` 或 `plugins/`**。

## 职责

| 文件 | 职责 |
| --- | --- |
| `index.ts` | `main(argv)`：解析 → 校验 → 建 runtime → 分发 help / prompt / interactive；interactive 调用 `startTui(runtime)` |
| `config.ts` | `parseArgs()` 纯函数；provider 白名单、缺 key、`--config` 存在性校验；非法输入返回明确错误 |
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

## 两种模式共用同一套装配

```text
dsh                 -> parse/resolve -> createRuntime -> startTui (TUI; 非 TTY 回退纯文本)
dsh prompt "..."    -> parse/resolve -> createRuntime -> runOnce -> stdout
dsh --help          -> parse/resolve -> help（不建 runtime，不需要 key）
```

`config.ts` 的校验发生在 runtime / TUI / readline 创建之前，因此缺 key、
未知 provider、非法参数不会把非交互进程卡在 stdin 上。

## 输出与 trace

- interactive：TUI 四区布局；流式 delta 只重绘当前助手行；`/exit`、Ctrl+D 正常退出，
  Ctrl+C 走 `cancel + whenIdle + 清理 + exitCode 130`。
- prompt：stdout 只有最终回答正文；错误与诊断信息只走 stderr。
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
```
