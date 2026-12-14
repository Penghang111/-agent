# DeepSeek provider

DeepSeek 的流式 `LlmAdapter` 实现。使用 Node 22 全局 `fetch` 调用
`POST /chat/completions`（默认 `stream: true`），provider 本身不引入第三方依赖。
`includeImageAttachments: true` 时，用户消息里的 Markdown 图片会转成 OpenAI
`image_url` 内容块；这类请求自动改用非流式，再把 JSON 结果投影回 chunk 流。

## 环境变量

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `DEEPSEEK_API_KEY` | 是 | 无 | API key；也可通过 `createDeepSeekAdapter({ apiKey })` 传入 |
| `DEEPSEEK_MODEL` | 否 | `deepseek-chat` | 优先于请求里的 `model` |
| `DEEPSEEK_BASE_URL` | 否 | `https://api.deepseek.com` | 适配器自动追加 `/chat/completions` |

推荐把 `.env.example` 复制为 `.env` 后填写；`npm run chat:live` 会用 Node 内置
`--env-file-if-exists=.env` 加载。key 只从参数或环境读取，不写死、不打印。

## 最小示例

```ts
import { createLlmRuntime, createSessionStore, createAgent, createScope, createToolRegistry } from '../../../index'
import { createDeepSeekAdapter } from './index'

const llm = createLlmRuntime([createDeepSeekAdapter({ model: 'deepseek-chat' })])
const session = createSessionStore().create({ title: 'deepseek', cwd: process.cwd() })
const agent = createAgent({
  name: 'DeepSeek Agent',
  instructions: 'Answer concisely.',
  provider: 'deepseek',
  model: 'deepseek-chat',
  llm,
  scope: createScope('deepseek'),
  tools: createToolRegistry([]),
  session,
  cwd: process.cwd(),
})

console.log((await agent.run('你好')).response)
```

CLI 已内置接入点：

```bash
npm run chat:live   # 缺 DEEPSEEK_API_KEY 时启动即退出
```

## 流式映射

| SSE 来源 | 输出 chunk |
| --- | --- |
| `choices[0].delta.content` | `text-delta` |
| `choices[0].delta.tool_calls`（分片累积） | `tool-call`（在 `[DONE]` 时一次性发出） |
| `usage.prompt_tokens` / `completion_tokens` | `usage` |
| `choices[0].finish_reason` + `[DONE]` | `done` |
| `error` 事件 / 非 2xx / 网络失败 | `error` |

SSE 解析位于 `sse.ts`，是纯函数，可离线用录制样本测试（见
`src/tests/deepseek-sse.test.ts`）。

## 图片附件（Harness Bench）

```ts
createDeepSeekAdapter({
  baseUrl,
  apiKey,
  model,
  includeImageAttachments: true,
})
```

- `buildUserContent()` 把 `![附件 1](https://...)` 替换为 `[附件 1]` 文本，并追加
  `{ type: 'image_url', image_url: { url } }`；同一 URL 只发一次。
- 平台视觉服务实测 **流式图片请求返回 503**、非流式成功，因此检测到图片时自动走
  `stream: false`，由 `parseCompletionResponse()` 把 `message.content`、
  `message.tool_calls`、`usage`、`finish_reason` 转回 `text-delta` / `tool-call` /
  `usage` / `done`。
- 默认关闭，避免官方纯文本 endpoint 拒绝图片内容；只有 bench 适配器显式开启。
- `forceNonStreaming: true` 时所有请求都改用 `stream: false`。Harness Bench 的平台
  网关始终返回完整 JSON，bench 适配器启用该选项；否则 SSE 解析会得到空助手消息。

## 常见报错

| 现象 | 原因 / 处理 |
| --- | --- |
| `DeepSeek API key is missing` | 未设置 `DEEPSEEK_API_KEY`，或参数传了空字符串 |
| `401 Authentication Fails` | key 无效或已撤销；检查 `.env` 是否被正确加载 |
| `402 Insufficient Balance` | 账户余额不足 |
| `429 Rate Limit` | 触发限流；降低频率后重试 |
| `400 model not found` | `DEEPSEEK_MODEL` 拼写错误，或账号无权访问该模型 |
| `DeepSeek request failed: fetch failed` | 网络/DNS/代理问题；检查 `DEEPSEEK_BASE_URL` |
| 请求被取消 / `aborted` | 上层调用了 `agent.cancel()`；`AbortSignal` 已转发给 `fetch`，请求会真正中止 |
