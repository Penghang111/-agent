# TUI 交互说明

## 会话选择器

按 **Tab** 打开历史会话列表（Tab 在普通聊天模式中原本未占用）：

- `↑` / `↓`：移动高亮，到顶/到底不越界
- `Enter`：载入高亮话题，显示该话题完整历史（含工具调用行）
- `N`：新建话题并进入
- `1`–`9`：直接选择第 N 条
- `Esc`：取消并返回原话题；输入框草稿会恢复

选择器顶部显示“历史会话”，每项为“标题 · N 条 · 时间”，底部是键位提示。
选择器打开时输入框草稿会暂存；Esc 恢复，Enter/N 进入新话题时清空。

## 普通聊天键位

| 键 | 作用 |
| --- | --- |
| `Enter` | 发送 |
| `Shift+Enter` | 换行 |
| `Tab` | 打开会话选择器 |
| `↑` / `↓` | 输入历史/光标移动 |
| `Shift+↑` / `Shift+↓`（兼容 Ctrl） | 会话区逐行滚动 |
| 鼠标滚轮 / Ctrl+滚轮 | 会话区逐行滚动 |
| `PageUp` / `PageDown` | 会话区翻页 |
| `Home` / `End` | 会话区跳到最顶/最底 |
| `Ctrl+C` | 取消当前轮（cancel + whenIdle + 退出码 130） |
| `Ctrl+D` / `/exit` | 退出 |

## 会话命令（非交互兜底）

`/new`、`/list`、`/switch <id>`、`/close`、`/title <文字>` 保留；
选择器只是更顺手的入口。会话存储在 `.sessions/`，已 gitignore。

## 模块

- `state.ts`：聊天状态、picker 模式与纯状态转换
- `view.ts`：四区渲染、picker 列表、噜噜、scrollback
- `editor.ts`：raw mode 输入、键位、picker 键位、鼠标模式
- `index.ts`：runtime 切换、会话保存/恢复、picker 控制器
- `session.ts`：topic JSON 持久化（messages + core events）


## 多轮工具调用显示

- 每个 `tool/call` 先显示 `• name({json})`，`tool/result` 到达后保留调用行并追加
  `✓/✗ tool/result · name · <耗时 ms> · 摘要`，同一 turn 内所有轮次都保留在 transcript。
- 助手回复不再插入大型吉祥物（吉祥物只用于空会话启动页），避免几轮工具调用被挤出视口。
- 提交新问题时自动 `follow` 到底部；用户手动滚动查看历史时位置保持，直到再次提交或按 End。
- 非 TTY 的 plain 回退同样会打印工具调用与结果行。


## 默认工具名（截图检查）

TUI 默认 preset 只注册 `web-search` 和 `web-fetch`（内部复用 websearch/webfetch 实现，
但不暴露 `fetch_page` 等其它工具），确保工具调用记录和画面中显示的名称与要求一致。
