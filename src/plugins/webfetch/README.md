# webfetch 插件

`webfetch` 打开 **一个** URL 并返回正文可读文本，用来配合 websearch 形成：
**websearch 找 URL → webfetch 打开正文**。

## 工具参数

```text
webfetch({ url: string, maxChars?: integer 1..limit = 6000, offset?: integer >= 0 })
  -> { url, title?, text, truncated, images: [{ url, alt? }],
       links: [{ url, text? }], headings: [{ level, text, offset }],
       totalChars, offset, nextOffset? }
```

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 是 | 绝对 `http:` / `https:` URL，通常来自 websearch 结果 |
| `maxChars` | integer ≥ 1 | 否 | 每次返回正文上限，默认 6000，硬上限由宿主配置（默认 20000） |
| `offset` | integer ≥ 0 | 否 | 长页面渐进读取的字符起点，默认 0；配合 `nextOffset` 继续读后续片段 |

输出：

- `url`：跟随重定向后的最终 URL。
- `title?`：页面 `<title>` 的纯文本，取不到则省略。
- `text`：去标签、压缩空白、保留段落换行的正文。
- `truncated`：正文被 `maxChars` 截断，或 fetch_page 的响应体上限触发过截断。
- `images`：页面 `<img>` 中的绝对 http(s) 图片地址（最多 12 个），支持 `src`、
  `data-src`/`data-original` 懒加载属性和 `srcset` 首项，解析相对 URL 并保留 `alt`；
  `data:`/`javascript:` 与重复地址会被跳过。需要读图表时可再把图片 URL 交给
  `analyze_image`。
- `links`：有限数量的页面链接（默认最多 24 个），过滤静态资源并按价值排序：分页
  （下一页/上一页/尾页）、日志/更新、详情、同站链接优先；用于从页面继续定位更新日志、
  分页列表、作者主页等。
- `headings`：HTML `h1-h6` 标题及在正文中的字符偏移；长页面可先看标题再按 `offset`
  读取相关片段。
- `totalChars` / `offset` / `nextOffset?`：正文总长度、本次片段起点、下一片段偏移，
  构成渐进式读取（先概览/首段，再按需继续）。

## 配置与挂载

```ts
import { createToolRegistry } from '../../core/tools'
import { createWebfetchPlugin } from './index'

const tools = createToolRegistry()
const plugin = createWebfetchPlugin({
  // maxChars: 6000,
  // maxCharsLimit: 20000,
  // timeoutMs: 30000,          // 传给 fetch_page，crawler 上限 120000
  // maxResponseBytes: 2000000, // 传给 fetch_page
  // userAgent: 'agent-harness-crawler/1.0 (educational; single page)',
  // fetchImpl: fetch,          // 仅测试注入
})
plugin.register(tools)
```

default preset 已注册 websearch / crawler / webfetch 三个插件。

## 正文提取

纯 Node 内置能力 + 正则，不依赖 cheerio/jsdom：

- 去掉 `script` / `style` / `noscript` / `template` / `svg` / `canvas` / `iframe`
  以及 `nav` / `footer` / `header` / `aside` / `form` 等非正文块；
- 按 class/id 去掉标注为 nav/navbar/menu/sidebar/breadcrumb/header/footer/topbar
  的块级子树（`article`/`post`/`entry` 内部标题块不误删），避免大菜单吃掉正文配额；
- 删除剩余标签，解码常见 HTML 实体；
- 压缩空格/制表符，段落之间保留一个空行；
- 从原始 HTML 提取 `<title>` 作为 `title`。

## 能力边界

- 只抓单个公开页面，不翻页、不递归、不并发；不下载图片二进制本身。
- 不做 JavaScript 渲染、不维护 cookie、不碰登录态、不绕过反爬。
- 只处理 `text/html`、`application/xhtml+xml`、`text/plain`；其他类型明确报错。
- 非 2xx 返回明确 HTTP 错误；`file://` 等非 http(s) 协议直接报错。
- `maxChars` 防止大对象进入模型上下文（R13 教训）；默认 6000。
- 网络层完全复用 `crawler/fetch_page`：超时、响应体大小上限、UA 头与
  `ctx.signal` 取消语义一致，没有第二套网络实现。

## 与 websearch 配合

1. `websearch({ query: "TypeScript" })` 返回 `{ results: [{ title, url, ... }] }`；
2. 需要看正文时调用 `webfetch({ url: results[0].url })`；
3. 每次只打开一个 URL，正文最多 `maxChars`，适合把结果交给模型总结。

## 测试

- `tests/plugins/webfetch/tool.spec.ts`：fixture 正文提取、script/style/nav/footer 移除、
  title、超长截断、非法协议、图片 URL 提取（相对/懒加载/过滤/上限）；
- 端到端：websearch fixture 返回 URL → webfetch 抓正文 → 最终回答，
  校验 tool/call 与 tool/result 配对及边界闭合。

## Harness Bench 的页面降级链

bench 的 `webfetch` 依次尝试：**Firecrawl 抓取 → 本地 fetch_page 直抓（重定向 HTTPS 升级、坏域名跳过）→ Tavily `/extract` 服务端抽取**。当 Firecrawl 额度耗尽/返回 402、或直抓只能拿到空页/登录页（新浪访客系统、抖音/YouTube 等 JS 页面）时，会使用 Tavily extract 返回正文与过滤后的图片 URL（Markdown 图片会从正文剥离并进入 `images`）。
