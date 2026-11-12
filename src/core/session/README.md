# core/session

事件溯源会话层。`Session` 只有一条 append-only 事件日志；模型消息历史由
`deriveMessages()` 在读取时从日志推导，不维护第二份可变消息数组。

## 事件模型

事件格式：

```ts
interface SessionEvent {
  type: string;   // 例如 turn/start、assistant/message
  seq: number;    // 从 0 开始连续递增
  time: number;   // epoch milliseconds
  data: unknown;  // 由 SessionEventMap 按 type 约束
}
```

当前事件词汇：

`turn/start`、`turn/end`、`step/start`、`step/end`、`system/message`、
`user/message`、`assistant/message`、`tool/call`、`tool/result`。

- 每次 `append()` 都先 JSON 克隆再深冻结，调用方无法修改已经落库的数据。
- `turn/start` / `step/start` 建立边界；`turn/end` 用结构化 reason 关闭。
- 工具调用先写 `tool/call`，再写唯一一条 `tool/result`。
- `createSession({ seed })` 可注入连续 seq 的事件前缀；种子事件只读且不可变。

## 投影与查询

| 方法 | 来源 | 用途 |
| --- | --- | --- |
| `deriveMessages()` | `system/message`、`user/message`、`assistant/message`、`tool/result` | 下一次模型请求的完整历史 |
| `openFrame()` | turn/step 边界 | 检查日志是否截断在 turn/step 中 |
| `nextTurnNumber()` | `turn/start` | 计算下一个 turn 编号 |
| `events` | append-only 日志 | 历史回放与诊断 |

## Repair

- `repair()` 只追加合成关闭事件，不修改已有事件。
- 缺失的工具结果会补成 `isError: true` 的 `tool/result`。
- 未闭合的 step 补 `step/end`，未闭合的 turn 补 `turn/end`。
- `repairSession(events)` 是纯函数版本，返回修复报告和合成事件。

## 文件职责

| 文件 | 职责与主要接口 |
| --- | --- |
| `types.ts` | 事件映射、事件信封、`SessionHeader`、`TurnEndReason`、`SessionMessage` 与类型守卫。 |
| `index.ts` | `Session` 类、`SessionStore`、`createSession()`、`createSessionStore()`、`deriveMessages()` 与 `repair()`。 |
| `known-event-types.ts` | 事件词汇表、描述注册表和 `isKnownSessionEventType()`。 |
| `repair.ts` | `openTurnClosers()`、`repairSession()`，生成合成关闭事件。 |
| `README.md` | 本文件。 |

## 数据流

1. Agent Loop 追加 `turn/start` 和 `step/start`。
2. 系统提示、用户输入、assistant 消息、工具调用/结果依次追加。
3. 下一步调用 `deriveMessages()` 得到请求历史，不读取任何外部可变缓存。
4. 结束后 `turn/end` 关闭；崩溃或中断时由 repair 补齐边界。

## 当前边界

- 仅内存存储；持久化、远端事件流和并发写入仲裁由 Host 负责。
- 不支持 surface replace/上下文压缩。
- repair 只处理开放 turn/step 与缺失工具结果，不做任意历史重写。
