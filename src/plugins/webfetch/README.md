# webfetch 插件

`webfetch` 打开 **一个** URL 并返回正文可读文本，用来配合 websearch 形成：
**websearch 找 URL → webfetch 打开正文**。

## 工具参数

```text
webfetch({ url: string, maxChars?: integer 1..limit = 6000 })
  -> { url, title?, text, truncated }
```

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 是 | 绝对 `http:` / `https:` URL，通常来自 websearch 结果 |
| `maxChars` | integer ≥ 1 | 否 | 返回正文上限，默认 6000，硬上限由宿主配置（默认 20000） |

输出：

- `url`：跟随重定向后的最终 URL。
- `title?`：页面 `<title>` 的纯文本，取不到则省略。
- `text`：去标签、压缩空白、保留段落换行的正文。
- `truncated`：正文被 `maxChars` 截断，或 fetch_page 的响应体上限触发过截断。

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
- 删除剩余标签，解码常见 HTML 实体；
- 压缩空格/制表符，段落之间保留一个空行；
- 从原始 HTML 提取 `<title>` 作为 `title`。

## 能力边界

- 只抓单个公开页面，不翻页、不递归、不并发。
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
  title、超长截断、非法协议；
- 端到端：websearch fixture 返回 URL → webfetch 抓正文 → 最终回答，
  校验 tool/call 与 tool/result 配对及边界闭合。
