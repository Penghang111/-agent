# TUI 风格规范（Codex CLI 风格）

> 本文是 `src/app/tui/` 的设计基线。当前只定义风格、布局、颜色、符号与交互，
> 不包含 TUI 实现代码。

## 1. 整体气质

安静、少装饰、信息密度适中。参考 Codex CLI / Claude Code 一类的终端交互：

- 只用字符边框与语义色，不用色块背景，不用闪烁。
- 分区清晰，正文与元信息有明确层级。
- 状态变化靠符号与颜色表达，不靠大面积高亮。
- 中文与英文混排时保持单行信息可读，窄终端允许按宽度折行。

## 2. 布局四区

从上到下固定四个区域：

| 区域 | 行数 | 内容 |
| --- | --- | --- |
| 顶部状态栏 | 1 行 | `agent-harness · <provider>/<model> · turn N · trace <时间后缀>` |
| 中部会话区 | 弹性 | 空 session 时显示启动区；有对话时显示消息流 |
| 输入区 | 1~N 行 | 当前输入草稿；多行时随内容增长 |
| 底部快捷键行 | 1 行 | `Enter 发送 · Shift+Enter 换行 · /exit 退出 · Ctrl+C 取消` |

分区之间使用字符边框：

```text
─ │ ┌ ┐ └ ┘ ├ ┤
```

不绘制全屏备用缓冲区，不隐藏滚动历史；边框只用于分区，不做装饰性花纹。

### 2.1 区域与文件对应

| 区域 | 数据/状态 | 渲染 | 颜色 | 事件与刷新 |
| --- | --- | --- | --- | --- |
| 顶部状态栏 | `state.ts`：provider、model、turn、trace 时间后缀 | `view.ts`：`renderStatusBar()` | `theme.ts`：accent / muted / text | `index.ts`：每 turn 刷新一次 |
| 中部会话区 | `state.ts`：消息列表、当前流式助手行、是否为空 session | `view.ts`：`renderStartup()` / `renderTranscript()` / 工具行渲染 | `theme.ts`：text / muted / success / error / code | `index.ts`：收到 `text-delta` 时只重绘当前助手行 |
| 输入区 | `state.ts`：输入草稿、streaming 锁定标志 | `editor.ts`：readline 输入、多行编辑、历史；`view.ts`：输入区边框与内容 | `theme.ts`：accent（`›`）/ text / border | `editor.ts` 提交/换行；`index.ts` 分发 |
| 底部快捷键行 | 静态文案 | `view.ts`：`renderShortcuts()` | `theme.ts`：muted / border | `editor.ts` 定义按键语义；`index.ts` 安装监听 |

## 3. 状态栏

固定格式，单行：

```text
agent-harness · <provider>/<model> · turn N · trace <时间后缀>
```

- `agent-harness`：项目名，使用 `accent`。
- `<provider>/<model>`：当前 provider 与 model，使用 `text`。
- `turn N`：当前 turn 序号；启动时为 `turn 0`，每完成一个 turn 递增。
- `trace <时间后缀>`：当前 trace 文件名中的时间部分，使用 `muted`。
- 中间的 `·` 分隔符使用 `muted`；外框使用 `border`。
- 状态栏**每 turn 刷新一次**，不随每个 text-delta 刷新。

示例：

```text
agent-harness · deepseek/deepseek-chat · turn 2 · trace 08-41-35
```

## 4. 启动区

空 session 时，中部会话区显示启动区；内容固定为三行：

```text
agent-harness — 命令行智能体
你好，今天想做点什么？
试试：/1 用 websearch 查一下 TypeScript 热点、/2 解释一下这个项目的 core 结构、/3 写一段快速排序
```

- 第三行是单行内容；窄终端按宽度折行时不得改变文字与标点。
- 启动区正文使用 `text`，不额外加背景色或高亮块。

## 5. ASCII 示意

### 5.1 启动态

```text
┌──────────────────────────────────────────────────────────────┐
│ agent-harness · scripted/scripted-chat · turn 0 · trace 08-41-35 │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  agent-harness — 命令行智能体                                 │
│  你好，今天想做点什么？                                       │
│  试试：/1 用 websearch 查一下 TypeScript 热点、               │
│        /2 解释一下这个项目的 core 结构、                      │
│        /3 写一段快速排序                                      │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│ ›                                                            │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│ Enter 发送 · Shift+Enter 换行 · /exit 退出 · Ctrl+C 取消     │
└──────────────────────────────────────────────────────────────┘
```

### 5.2 对话中（含工具调用与流式当前行）

```text
┌──────────────────────────────────────────────────────────────┐
│ agent-harness · deepseek/deepseek-chat · turn 2 · trace 08-42-10 │
├──────────────────────────────────────────────────────────────┤
│ › 帮我搜一下 TypeScript 热点                                  │
│                                                              │
│ ● 我先用 `websearch` 查一下。                                 │
│   • websearch({"query":"TypeScript","limit":5})              │
│   ✓ tool/result · hackernews · 5 条                           │
│                                                              │
│ ● 最热的是《A 10x Faster TypeScript》，1827 points。          │
│                                                              │
│ › 现在写一段快速排序                                          │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│ Enter 发送 · Shift+Enter 换行 · /exit 退出 · Ctrl+C 取消     │
└──────────────────────────────────────────────────────────────┘
```

说明：

- 中文按双宽字符显示；实际绘制按终端宽度重排，不改变四区顺序。
- 流式输出时，光标停在当前 `●` 助手行末尾；只重绘该行，不清屏。
- 助手回复保持紧凑（不重复绘制大型启动吉祥物），确保多轮工具调用能在同一屏查看；新提交时视口自动回到底部。
- 代码块缩进 2 空格，不做语法高亮；行内代码使用反引号与 `code` 色。

## 6. 语义色 token（8 个）

配色值固定如下；hex 是设计值，落地时转成 ANSI。

| Token | Hex | 用途 |
| --- | --- | --- |
| `text` | `#E6E6E6` | 助手正文、普通文本 |
| `muted` | `#8B8B8B` | 快捷键、工具摘要、时间戳 |
| `accent` | `#5E9EFF` | 用户输入前缀 `›`、状态栏项目名 |
| `border` | `#3A3A3A` | 分隔线与边框：`─ │ ┌ ┐ └ ┘ ├ ┤` |
| `success` | `#3FB950` | `✓` 工具成功 |
| `warning` | `#D29922` | `!` 警告 |
| `error` | `#F85149` | `✗` 错误 |
| `code` | `#A5D6FF` | 工具参数 JSON、行内代码 |

### 6.1 ANSI 落地

- truecolor 终端使用 24-bit 前景色；对应值如下：

| Token | ANSI truecolor |
| --- | --- |
| `text` | `\x1b[38;2;230;230;230m` |
| `muted` | `\x1b[38;2;139;139;139m` |
| `accent` | `\x1b[38;2;94;158;255m` |
| `border` | `\x1b[38;2;58;58;58m` |
| `success` | `\x1b[38;2;63;185;80m` |
| `warning` | `\x1b[38;2;210;153;34m` |
| `error` | `\x1b[38;2;248;81;73m` |
| `code` | `\x1b[38;2;165;214;255m` |

- 256 色终端映射到最接近的 xterm-256 索引；色彩基准仍以本表 hex 值为准。
- 每段着色结束后恢复默认色 `\x1b[0m`，不泄漏色状态到下一区。

## 7. 前缀符号与内容格式

符号固定，不可替换：

| 场景 | 形式 | 颜色 |
| --- | --- | --- |
| 用户输入 | `› ` + 内容 | `›` 使用 `accent`；内容使用 `text` |
| 助手输出 | `● ` + 内容，流式逐字追加 | `●` 与正文使用 `text` |
| 工具调用 | `• ` + `name({json})` | `•`/`name` 使用 `text`；JSON 参数使用 `code` |
| 工具成功 | `✓ tool/result · <工具名> · <耗时 ms> · 摘要` | `✓` 使用 `success`；名称/耗时/摘要使用 `muted` |
| 工具失败 | `✗ tool/result · <工具名> · <耗时 ms> · 错误摘要` | `✗` 与错误摘要使用 `error` |
| 错误 | `✗ ` + 错误信息 | `error` |
| 警告 | `! ` + 警告信息 | `warning` |
| 行内代码 | `` `code` `` | `code`；反引号本身不额外着色 |
| 代码块 | 缩进 2 空格 | 不做语法高亮；正文默认 `text` |

补充约定：

- 助手正文中的粗体只用终端 bold 属性，不改变语义色。
- 工具调用参数必须保留为 JSON 文本，不做换行美化；过长时整体折行。
- 工具成功/失败的摘要单行显示，超出宽度截断并保留行内省略。
- 同一 turn 内状态符号与文字前缀不得互换。

## 8. 交互约定

### 8.1 输入

- `Enter`：发送当前输入。
- `Shift+Enter`：在当前输入中换行。
- 空行（trim 后为空）不发送。
- `↑` / `↓`：历史回看由 `src/app/tui/editor.ts` 自管（raw mode + StringDecoder），上下箭头翻历史、草稿可恢复，不依赖 Node readline。T1 阶段用 readline 的历史，T3 换 TUI 后已由 editor 接管。
- 多行输入时，输入区从 1 行扩展为 N 行，其他三区位置不变。

### 8.2 退出与取消

- `/exit` 与 `Ctrl+D`：正常退出。
- `Ctrl+C`：取消当前轮，语义与 T1 完全一致：
  `cancel()` + `whenIdle()` + `rl.close()` + `exitCode 130`。
- 流式期间输入区不可编辑，但 `Ctrl+C` 仍然有效。

### 8.3 流式与刷新

- 每来一个 `text-delta`，只重绘助手当前行，不整屏刷新。
- 流式结束后补齐该行换行，不重新打印整段回复。
- 状态栏每 turn 刷新一次，不随 delta 刷新。
- 工具调用、工具结果、错误作为独立行追加到会话区。
- 不使用全屏备用缓冲区，不闪烁。

## 9. 降级策略

满足以下任一条件时进入无色模式：

- `NO_COLOR=1`；
- `TERM` 不包含 `256color` 或 `truecolor`。

无色模式下：

- 所有语义色 token 输出空字符串，不产生任何 ANSI ESC 序列。
- 结构符号仍然保留：`› ● • ✓ ✗ ! ─ │ ┌ ┐ └ ┘ ├ ┤`。
- 边框、前缀、状态层级只靠字符与位置表达。
- 不在运行时重新解释 Markdown 或改写正文。

## 10. 模块职责（src/app/tui/）

| 文件 | 职责 |
| --- | --- |
| `index.ts` | 四区编排与事件循环：安装 editor 监听、分发提交/取消/退出、调度流式局部重绘、每 turn 刷新状态栏；不直接实现颜色或绘制细节 |
| `state.ts` | 纯状态：session 消息、当前流式助手行、输入草稿、turn 序号、provider/model、trace 时间后缀、streaming 锁定标志 |
| `view.ts` | 纯渲染：状态栏、启动区、消息流、工具调用/结果、错误、输入区、快捷键行；只接收 state 与 theme，返回字符串，不做 I/O |
| `theme.ts` | 8 个语义色 token 与 ANSI 解析、`NO_COLOR` / `TERM` 降级、结构符号常量；不包含布局 |
| `editor.ts` | 基于 Node readline 的输入：Enter/Shift+Enter、空行、历史上下键、Ctrl+C/Ctrl+D、多行输入与 streaming 锁定；不重写历史 |

依赖方向：`index.ts` 组合 `state` / `view` / `theme` / `editor`；
`tui/` 只调用 `app/runtime` 与 `app/prompt` 的公开接口，不 import `core/` 的内部实现。
`core/` 与 `plugins/` 不得反向依赖 `tui/`。

## 11. 不做什么

- 不引入第三方 TUI 库。
- 不做鼠标支持。
- 不做多窗口或分屏。
- 不做全屏备用缓冲区（alternate screen）。
- 不做 Markdown 完整渲染；只处理行内代码与粗体。
- 不做语法高亮。
- 不用色块背景，不做闪烁。
