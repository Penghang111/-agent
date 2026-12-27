# crawler fixture

- `sample.html`：手写的小型 HTML 样本，用于 `parse_html` / `load_fixture` 的基础离线断言
  （两个 `article.item`，带标题、链接、价格和 `<meta name="description">`）。
- `books-sample.html`：2026-11-19 用 `fetch_page` 抓取的
  `https://books.toscrape.com/` 首页真实 HTML（HTTP 200，51,294 字节，只抓 1 次）。
  用于 `recipes/books.json` 与 `tests/plugins/crawler/books-recipe.spec.ts` 的离线验证；
  页面含 20 个 `article.product_pod`。
- 用途：`tests/plugins/crawler/` 全离线测试，不联网、不消耗 API key。
- 合规：只保存公开静态页；不抓取分页，不碰登录态。
