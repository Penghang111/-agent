# Websearch 工具

`websearch` 让模型在需要当前或外部信息时搜索公开资料。搜索源是**宿主配置**，
不是模型可选参数；模型只提供 `query` 与 `limit`。

## 工具接口

```text
websearch({ query: string, limit?: integer 1-10 = 5 })
  -> { provider: string, results: [{ title, url, snippet }] }
```

- `provider` 标明实际后端（如 `hackernews`），便于溯源。
- `results` 统一为 `{ title, url, snippet }`，顺序为后端返回顺序。
- 旧版的 `provider` 工具参数已移除：模型不应选择后端。

### query 用法

- `query` 只传搜索关键词本身，例如 `TypeScript`。
- 不要加站点名、不要用 `site:` 语法、不要写成完整句子。
- 默认后端是 Hacker News Algolia 的 story 搜索，按相关度返回。
- `limit` 为 1–10，默认 5。
- 正例：`{ "query": "TypeScript" }`
- 反例：`{ "query": "site:news.ycombinator.com TypeScript popular posts" }`

## 能力边界

- 默认后端是 **Hacker News（Algolia）公开 API**：免 key、公开数据，适合技术/产品类话题。
- 它**不是通用网页搜索**，不覆盖新闻全文、百科、登录内容或付费墙。
- 需要更广覆盖时，接入带 API key 的通用后端（Tavily、Serper 等）；
  实现 `SearchBackend` 由宿主注入，工具层与模型调用方式不变。
- 不做登录态、不做反爬绕过、不抓个人信息；只查公开信息。

## 配置方式

组装运行时创建插件并注册工具：

```ts
import { createToolRegistry } from '../src/core/tools'
import { createWebsearchPlugin } from '../src/plugins/websearch'

const tools = createToolRegistry()
const websearch = createWebsearchPlugin({
  // backend: createHackerNewsBackend({ minIntervalMs: 1500 }),
  // defaultLimit: 5,
})
websearch.register(tools)
```

- `backend`：默认 `createHackerNewsBackend()`。
- `defaultLimit`：默认 5，最终 clamp 到 1–10。
- 默认后端的可选项：`baseUrl`、`minIntervalMs`（默认 1000）、`fetchImpl`（测试用）。
- API key 型后端由宿主从环境变量读取并注入，不写死、不打印。

## 新增后端

1. 在 `src/plugins/websearch/backends/` 增加一个文件，实现：

```ts
import type { SearchBackend } from '../types'

export function createMyBackend(apiKey: string): SearchBackend {
  return {
    name: 'my-backend',
    async search(request, context) {
      const response = await fetch('https://example.com/search', {
        method: 'POST',
        body: JSON.stringify(request),
        signal: context.signal, // 必须转发取消信号
      })
      // 解析为 { title, url, snippet }[]
      return []
    },
  }
}
```

2. 组装时传入：`createWebsearchPlugin({ backend: createMyBackend(key) })`。
3. `tool.ts` 无需修改：工具只依赖 `SearchBackend` 接口。

新增后端必须有离线 fixture 测试；解析逻辑保持纯函数，网络 I/O 转发 `ctx.signal`。

## 合规与频率限制

- 只查公开信息，遵守目标站点的 API 条款与 `robots.txt`。
- 默认后端串行调用，最小间隔 1 秒；单次 `limit` 上限 10。
- 不绕反爬、不碰登录态、不做高频批量抓取。
- Hacker News Algolia 公共 API 有限流；生产使用需按条款设置节流与退避。

## 相关文件

- `src/plugins/websearch/types.ts`：`SearchBackend` / `SearchRequest` / `SearchResult`。
- `src/plugins/websearch/tool.ts`：`defineTool`、参数校验、输出 schema、render。
- `src/plugins/websearch/backends/hackernews.ts`：默认 HN 后端 + 纯解析函数。
- `src/plugins/websearch/index.ts`：`createWebsearchPlugin()` 入口与注册。
- `tests/plugins/websearch/`：离线 fixture 与集成测试。
