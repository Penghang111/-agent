# websearch fixture

- 来源：`https://hn.algolia.com/api/v1/search?query=TypeScript&tags=story&hitsPerPage=5`
- 抓取日期：2026-11-16
- 用途：`tests/plugins/websearch/{tool.spec.ts,backends.spec.ts}` 离线断言，不联网、不消耗 key
- 数据：Hacker News 公开搜索结果（标题 / 外链 / 元信息），仅作解析样本
