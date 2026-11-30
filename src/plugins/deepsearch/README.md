# deep_search 插件

一次调用完成 **websearch 找 URL → 逐条 webfetch 抓正文**，把搜索标题/URL/来源和
正文一起返回。复用现有 websearch / webfetch 工具实例，没有第二套 HTTP 或正文提取逻辑。

## 工具参数

```text
deep_search({ query, limit?, perResultChars?, maxTotalChars? })
  -> { query, results: [{ title, url, source?, text, truncated }], warnings }
```

| 参数 | 默认 | 硬上限 | 说明 |
| --- | --- | --- | --- |
| `limit` | 3 | 5 | 抓取前几条搜索结果正文 |
| `perResultChars` | 3000 | 6000 | 单条正文上限 |
| `maxTotalChars` | 15000 | 20000 | 所有正文合计上限 |

- 先调用 `websearch({query, limit})` 拿 hits；
- 对每条 `hit.url` 调用 `webfetch({url, maxChars: perResultChars})`；
- 按搜索结果顺序拼接；
- `source` 来自 websearch 聚合 backend，便于溯源；
- Tavily 来源的 `snippet` 已是预提取正文，直接使用，不再 webfetch；360/HN 等来源仍 webfetch。
- 正文抓取按 3 路并发，结果仍按原 URL 顺序拼回；单条 URL 失败写入 `warnings`（`url: 原因`）并继续；
- 达到 `maxTotalChars` 后停止抓后续，最后一条 `text` 截到剩余额度并置
  `truncated=true`；单条正文超过 `perResultChars` 也截断。

## 配置与挂载

```ts
const plugin = createDeepSearchPlugin({
  // websearch: customWebsearchTool,
  // webfetch: customWebfetchTool,
  // defaultLimit: 3,
  // defaultPerResultChars: 3000,
  // defaultMaxTotalChars: 15000,
})
plugin.register(tools)
```

默认 preset 已注册 deep_search，与 websearch / crawler / webfetch 并列。

## 能力边界

- 只做“搜索 + 打开结果页”，不做 LLM 摘要、向量记忆或跨话题上下文注入；搜索连续为空时直接告知未找到，不反复换词重试。
- 单次抓取结果数最多 5，正文总量最多 20000 字符，防止大对象灌入模型上下文。
- 网络、响应体上限、UA 与 `ctx.signal` 全部沿用 webfetch/fetch_page；默认单次抓取超时 9s。
- 不绕过登录、反爬或付费墙；真实网页正文抓取受容器外网限制时未验证。

## 测试

`tests/plugins/deepsearch/tool.spec.ts` 使用 fake websearch / fake webfetch，
覆盖组合结果、单条失败容错、单条/总量双层截断、limit 硬上限和已 abort signal；
全部离线、无网络、无 key。
