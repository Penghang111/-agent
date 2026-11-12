# core/session

事件溯源会话层。`Session` 只有一条 append-only 事件日志；消息历史、surface、请求头、
工具声明和诊断快照都是从日志折叠出的投影，不维护第二份可变消息数组。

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

已知事件：`turn/start`、`turn/end`、`step/start`、`step/end`、`system/message`、
`user/message`、`assistant/message`、`tool/call`、`tool/result`、`request/header`、
`session/end-seed`。

- 每次 `append()` 都先 JSON 克隆再深冻结，调用方无法修改已经落库的数据。
- `turn/start` / `step/start` 建立边界；`turn/end` 用结构化 reason 关闭。
- 工具调用先写 `tool/call`，再写唯一一条 `tool/result`。
- `request/header` 只在 provider/model/工具声明发生变化时追加，重放时折叠最新值。

## 投影

| 方法 | 折叠来源 | 用途 |
| --- | --- | --- |
| `deriveMessages()` | `system/message`、`user/message`、`assistant/message`、`tool/result` | 下一次模型请求的完整历史 |
| `surface` | 消息事件的 seq 列表 | UI / 上下文管理可见节点 |
| `requestHeader()` | 最近的 `request/header` | 恢复模型与工具配置 |
| `toolHistory()` | `request/header` | 最近工具声明 |
| `snapshot()` | 以上全部 | 持久化/诊断只读快照 |
| `openFrame()` | turn/step 边界 | 检查日志是否截断在 turn/step 中 |

当前 surface 只有 append 节点，没有官方 Harness 的 `replace(startSeq, endSeq)` 压缩操作。

## Fork 与 repair

- `buildForkSeed(events, boundary)` 复制闭区间前缀，追加 `session/end-seed`，
  再用 `openTurnClosers()` 补齐 fork 边界处的开放 turn/step 和缺失工具结果。
- `session/end-seed` 记录父会话和闭区间 boundary；子会话是新的独立日志。
- `SessionStore.fork(parent, options)` 用种子创建子会话，`inheritedEventCount` 表示原样复制的事件数。
- `repairSession(events)` 只检测并返回报告/合成关闭事件；不修改已有事件。
- 合成工具结果始终标记 `isError: true`，避免恢复后的模型误以为调用成功。

## 文件职责

| 文件 | 职责与主要接口 |
| --- | --- |
| `types.ts` | 事件映射、事件信封、surface/header/snapshot、`SessionMessage` 与类型守卫。 |
| `index.ts` | `Session` 类、`SessionStore`、`createSession()`、`createSessionStore()`、投影与 fork。 |
| `known-event-types.ts` | 事件词汇表、描述注册表和 `isKnownSessionEventType()`。 |
| `seq-ranges.ts` | 闭区间合并、`encodeSeqRanges()` / `decodeSeqRanges()`、范围集合。 |
| `surface.ts` | 消息事件识别、`foldSurface()`、`deriveEventMessage()`、surface 构建。 |
| `request-header.ts` | `createRequestHeader()`、规范化、结构比较、折叠与校验。 |
| `preparation.ts` | `prepareSessionRequest()`、`isPreparedSessionReady()`，不写入事件。 |
| `tool-history.ts` | `foldToolHistory()`、增量投影、工具调用统计。 |
| `repair.ts` | `openTurnClosers()`、`repairSession()`，生成合成关闭事件。 |
| `fork.ts` | `sliceForkPrefix()`、`buildForkSeed()`、`forkSession()`。 |
| `README.md` | 本文件。 |

## 数据流

1. Agent Loop 追加 `turn/start` 和 `step/start`。
2. 系统提示、用户输入、请求头、assistant 消息、工具调用/结果依次追加。
3. 下一步调用 `deriveMessages()` 得到请求历史，不读取任何外部可变缓存。
4. `requestHeader()` / `toolHistory()` 恢复 provider 和工具声明。
5. 结束后 `turn/end` 关闭；崩溃或 fork 时由 repair 补齐边界。

## 当前边界

- 仅内存存储；持久化、远端事件流和并发写入仲裁由 Host 负责。
- 无 surface replace/压缩，也不支持多模态附件内容块。
- repair 只处理开放 turn/step 与缺失工具结果，不做任意历史重写。
