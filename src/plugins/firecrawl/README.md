# firecrawl 插件

用 Firecrawl v2 API 抓取完整页面，提供显式 `firecrawl` 工具（search/scrape），
并作为 bench 的 `webfetch` 主抓取后端与 `deep_search` 正文抓取后端：

- `scrape`：`POST /v2/scrape`，`formats: ['markdown','images']`、`onlyMainContent: true`，
  返回正文 Markdown + 图片 URL 列表；
- `search`：`POST /v2/search`，`scrapeOptions` 返回每个结果页的 Markdown 正文；
- 可选 `FIRECRAWL_API_KEY`（存在时带 `Authorization: Bearer`，不打印、不落日志）。

`createFirecrawlWebfetchTool()` 保持 `webfetch({ url, maxChars })` 接口，
输出 `{ url, title?, text, truncated, images }`。页面由 Firecrawl 服务端抓取/渲染，
Agent 不直连第三方目标站，避免 Runner 代理的目标 TLS 校验中止整题，也可处理重定向和
部分 JS 渲染页面。

## 页面文本处理

- 正文 Markdown 中的内嵌图片 `![...](...)` 会从 `text` 中移除（图片 URL 由 `images`
  单独返回），避免图片密集型页面把正文挤出 `maxChars` 预算；
- 超长正文在 `maxChars >= 1000` 时保留“开头 + 结尾”两段（中间标注省略），页尾的
  榜单/结论/热门影片区块也能进入上下文；
- YouTube 频道页（`/@handle`、`/channel/...`）缺少 `Popular videos` 区块时，会额外
  抓取频道主页/按热门排序的视频页并优先返回 `Popular videos` 区块；
- 图片 URL 列表会过滤明显的头像/表情/图标等装饰图（如 `face.t.sinajs.cn`、
  `tvax*.sinaimg.cn/crop...`、路径含 avatar/emoji/icon 等），避免分析视觉时浪费在头像上；
- Firecrawl 返回 429 时按 `retry-after`/`retry_after_seconds` 自动等待重试（最多 2 次，
  单次等待 ≤10s）；bench preset 在 Firecrawl 最终失败时降级到本地 `fetch_page` 抓取
  （保留重定向 HTTPS 升级与坏域名跳过）。长期稳定使用请配置 `FIRECRAWL_API_KEY`。
- `createFirecrawlTool()` 暴露模型可见的 `firecrawl` 工具：
  `action="search"` 返回带完整页面 Markdown 的搜索结果（每条 maxChars）；
  `action="scrape"` 返回正文、过滤后的图片 URL、links/headings，并支持
  `offset`/`maxChars` 渐进读取。
- bench 页面读取现在以 **Firecrawl 为主**：webfetch 先走 Firecrawl scrape，失败或空页时
  再降级 Tavily `/extract`（bench 不做本地直连目标站点，避免 Runner 目标 TLS 校验中止）；
  Firecrawl 返回 `HTTP 402 insufficient_credits` 时快速失败并在本任务内跳过后续 Firecrawl
  尝试，额度恢复后自动可用。
- `createFirecrawlSearchBackend` 仍接入 bench 的 websearch 后端链：Tavily →
  Firecrawl `/v2/search`（每条截 1500 字）。
