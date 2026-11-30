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
