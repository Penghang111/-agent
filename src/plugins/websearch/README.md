# websearch 插件

`websearch` 是一个普通模块插件：模型调用 `websearch` 工具，具体搜索源由宿主在构造插件时配置，
**模型不能选择后端**。本项目没有引入 Cordis；与课件 Cordis 插件的对应关系是
**插件入口即 `index.ts`**，用普通 ESM/CJS 导出挂载。

## 配置与挂载

```ts
import { createToolRegistry } from '../../core/tools'
import { createWebsearchPlugin } from './index'

const tools = createToolRegistry()
const plugin = createWebsearchPlugin({
  // 可选；默认 createHackerNewsBackend()
  // backend: createHackerNewsBackend({ minIntervalMs: 1500 }),
  // defaultLimit: 5,
})
plugin.register(tools)
```

`createWebsearchPlugin({ backend?, defaultLimit? })`：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `backend` | `createHackerNewsBackend()` | 任意实现 `SearchBackend` 的搜索源 |
| `defaultLimit` | `5` | 工具未传 `limit` 时的默认值，最终 clamp 到 1–10 |

默认后端是 Hacker News（Algolia）公开 API：免 key、公开数据、串行调用、最小间隔 1 秒。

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
  provider: 'hackernews',
  results: [{ title, url, snippet }]
}
```

- `provider` 标明实际来源，便于溯源与日志。
- `results` 顺序保持后端返回顺序；`limit` 只截断数量。
- `renderWebsearchOutput()` 提供文本渲染；不改变工具返回的 JSON 结构。

## 能力边界

- 当前默认后端只覆盖 **Hacker News 内容**，不是通用网页搜索。
- 需要更广的网页搜索时，应接入带 API key 的通用搜索后端（如 Tavily、Serper），
  而不是让模型选择后端。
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

2. 在组装处传入：`createWebsearchPlugin({ backend: createExampleBackend() })`。
3. **`tool.ts` 不需要改**：工具只依赖 `SearchBackend` 接口。

API key 型后端由宿主从环境变量读取并注入工厂，不写死、不打印 key。

## 合规与频率

- 遵守搜索源的 API 条款 / `robots.txt`，只查公开信息。
- 默认后端串行调用、最小间隔 1 秒；`limit` 上限 10。
- 不绕过反爬、不碰登录态、不做高频批量抓取。
- HN Algolia 公开 API 有限流；生产使用时按其条款配置节流与重试退避。

## 测试

- `tests/plugins/websearch/tool.spec.ts`：fixture 解析、畸形输入、插件注册、参数 schema。
- `tests/plugins/websearch/backends.spec.ts`：fixture backend → tool/result → 最终回答。
- `fixtures/websearch/sample.json`：真实 HN 响应；测试不联网、不烧 key。
