# core/llm

LLM 接入层，负责隔离 Agent 运行时与具体模型供应商。核心只认识“消息 + 请求 + 流式 chunk”，
不依赖任何厂商 SDK。

## LlmRuntime 与 `ctx.lln`

`LlmRuntime` 提供：

- `resolve(provider)`：按供应商名称查找适配器。
- `stream(provider, request, signal)`：返回该适配器的 `AsyncIterable<LlmStreamChunk>`。
- `complete(provider, request, signal)`：消费整个流并组装成 `LlmResponse`。
- `adapters`：已注册适配器的只读映射。

`createLlmContext()` 返回同时带 `lln` 与 `llm` 别名的上下文对象，保留骨架文档中的 **`ctx.lln`**：

```ts
const ctx = createLlmContext(runtime);
for await (const chunk of ctx.lln.stream('provider-name', request)) {
  // text-delta / tool-call / usage / done / error
}
```

## 流式适配器

`LlmAdapter` 的唯一方法是一个异步流：

```ts
interface LlmAdapter {
  readonly provider: string;
  stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamChunk>;
}
```

chunk 类型：

| chunk | 含义 |
| --- | --- |
| `text-delta` | 增量文本，用于实时 UI |
| `tool-call` | 一个完整工具调用（id/name/JSON 参数） |
| `usage` | 可选 token 统计 |
| `done` | 终止原因 `stop` / `tool-call` / `length` / `error` |
| `error` | 流内错误，组装时抛出 |

`assembleAssistantMessage()` 把 chunk 重放为一条不可变的 assistant 消息：文本合并，
工具调用变为 `tool-call` content block。Session 只存这条最终消息，不存供应商原始事件。

## 离线适配器

- `createScriptedLlmAdapter(provider, script)`：按请求顺序返回预设文本/工具调用，适合示例和测试。
- `createEchoLlmAdapter()`：回显最后一条 user 消息，用于 smoke test。
- `createFunctionLlmAdapter(provider, handler)`：用自定义异步生成器接入任意流。
- `createUnconfiguredAdapter()`：缺失 provider 时产生明确错误 chunk。

这些适配器都不是生产模型客户端。真实供应商应实现 `LlmAdapter` 并注册到 `createLlmRuntime([...])`。

## 文件说明

| 文件 | 职责 |
| --- | --- |
| `types.ts` | 内容块、消息、请求、流式 chunk、适配器、运行时和 `LlmContext` 契约。 |
| `adapter.ts` | 适配器注册表、Scripted/Echo/Function 适配器与缺失 provider 占位实现。 |
| `message.ts` | 消息创建、工具结果、文本/调用提取和流式 chunk 组装。 |
| `index.ts` | 运行时、`ctx.lln`、流收集与模块组合入口。 |
