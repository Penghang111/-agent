# websearch 插件

`websearch` 是一个普通模块插件：模型调用 `websearch` 工具，具体搜索源由宿主在构造插件时配置，
**模型不能选择后端**。本项目没有引入 Cordis；与课件 Cordis 插件的对应关系是
**插件入口即 `index.ts`**，用普通 ESM/CJS 导出挂载。

## 配置与挂载

```ts
import { createToolRegistry } from '../../core/tools'
import {
  createDuckDuckGoBackend,
  createHackerNewsBackend,
  createSo360Backend,
  createTavilyBackend,
  createWebsearchPlugin,
} from './index'

const tools = createToolRegistry()
const plugin = createWebsearchPlugin({
  backends: [
    createTavilyBackend(),
    createSo360Backend(),
    createHackerNewsBackend(),
    createDuckDuckGoBackend(),
  ],
  // defaultLimit: 5,
})
plugin.register(tools)
```

`createWebsearchPlugin({ backend?, backends?, defaultLimit? })`：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `backend` | `createHackerNewsBackend()` | 单 backend 兼容写法 |
| `backends` | 无 | 多 backend 列表；配置后优先于 `backend` |
| `defaultLimit` | `5` | 工具未传 `limit` 时的默认值，最终 clamp 到 1–10 |

只传一个 backend 时行为不变；传多个时自动套 `createAggregateBackend()`。
default preset 配置为 `[tavily, so360, hackernews, duckduckgo]` 四个后端。
Tavily key 只从 `TAVILY_API_KEY` 或宿主参数读取；缺失时该 backend 记错并跳过，其余源继续。

## 工具参数

参数只有两个，`provider` 已从工具参数中移除：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `query` | string | 是 | 搜索词 |
| `limit` | integer 1–10 | 否 | 默认 5 |

后端由宿主配置，模型不可选；这样避免模型根据名字猜测或切换数据源。

## 结果语义

```ts
{
  provider: 'hackernews+duckduckgo',
  results: [{ title, url, snippet, source: 'hackernews' }]
}
```

- 顶层 `provider` 是实际 backend（单后端）或融合名（多后端）。
- 每条结果的 `source` 标明来自哪个后端，便于溯源与日志。
- 融合层按 URL 去重、保持后端调用顺序；总条数受 `limit` 限制。
- 某个后端抛错时记入 `lastErrors()` 并继续使用其他后端结果。
- `renderWebsearchOutput()` 提供文本渲染；不改变工具返回的 JSON 结构。

## 能力边界

- 当前默认组合覆盖 **Tavily + 360 + Hacker News + DuckDuckGo**；Tavily 提供预提取正文，360 对中文查询有效。
- 聚合层每个 backend 9s 超时；达到 `limit` 后不再请求后续 backend，避免慢源拖累。
- 需要更广的网页搜索时，可接入带 API key 的通用搜索后端（如 Tavily、Serper），
  而不是让模型选择后端。
- DuckDuckGo 后端只解析公开 HTML 结果页；`//duckduckgo.com/l/?uddg=...`
  会解码为真实目标 URL，不把中转链接交给模型。
- 不做登录态、付费墙、反爬绕过；只查公开信息。

## 新增一个后端

1. 在 `src/plugins/websearch/backends/` 新建文件，实现：

```ts
import type { SearchBackend } from '../types'

export function createExampleBackend(): SearchBackend {
  return {
    name: 'example',
    async search(request, context) {
      // request: { query, limit }
      // 必须把 context.signal 转发给 fetch/其他 I/O
      return []
    },
  }
}
```

2. 在组装处传入：`createWebsearchPlugin({ backends: [createExampleBackend()] })`
   或与其他后端一起传入；多个后端会自动融合。
3. **`tool.ts` 不需要改**：工具只依赖 `SearchBackend` 接口。

API key 型后端由宿主从环境变量读取并注入工厂，不写死、不打印 key。

## 合规与频率

- 遵守搜索源的 API 条款 / `robots.txt`，只查公开信息。
- 360 / HN / DDG 后端均最小间隔 1 秒；每个 backend 9s 超时，融合后总条数仍受控。
- 不绕过反爬、不碰登录态、不做高频批量抓取。
- Tavily 的 `content` 是正文主角；`answer` 只作为 `tavily-answer` 附加条目，并明确标注“仅供参考，以原文为准”。
- 实测 360 可用并返回中文目标；DDG HTML 端点仍不可达，失败由聚合层容错。

## 测试

- `tests/plugins/websearch/tool.spec.ts`：fixture 解析、畸形输入、插件注册、参数 schema。
- `tests/plugins/websearch/backends.spec.ts`：360/DDG fixture 解析、融合去重/容错、超时、
  fixture backend → tool/result → 最终回答。
- `fixtures/websearch/sample.json`：真实 HN 响应；
  `fixtures/websearch/duckduckgo-sample.html`：DDG 结构样本（网络不可达时为构造样本）；
  `fixtures/websearch/so360-sample.html`：真实 360 中文搜索响应；
  `fixtures/websearch/tavily-sample.json`：手工 Tavily 小样本（无 key）。
- 测试不联网、不烧 key。
