# crawler 插件

`crawler` 是四个通用爬虫工具组成的普通模块插件，供后续配方（recipes）组合使用：

| 工具 | 作用 | 是否联网 |
| --- | --- | --- |
| `fetch_page` | 抓取一个 http(s) URL，返回文本 body | 是（唯一联网工具） |
| `parse_html` | 用简单选择器 / 正则从 HTML 提取字段 | 否 |
| `save_csv` | 把行数据写成 RFC 4180 CSV 文件 | 否 |
| `load_fixture` | 从 fixtures 目录读本地样本 | 否 |

站点地址、选择器、字段清单、输出路径全部来自**工具入参或宿主配置**，
代码里不写死任何目标站点。

## 配置与挂载

```ts
import { createToolRegistry } from '../../core/tools'
import { createCrawlerPlugin } from './index'

const tools = createToolRegistry()
const plugin = createCrawlerPlugin({
  // 均为可选；下列为默认行为
  // cwd: process.cwd(),
  // fixtureDir: 'fixtures',
  // fetchImpl: fetch,
  // defaultTimeoutMs: 30000,
  // maxTimeoutMs: 120000,
  // maxResponseBytes: 2000000,
  // maxFixtureBytes: 5000000,
})
plugin.register(tools) // 一次注册 4 个工具，返回统一 dispose
```

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `cwd` | `process.cwd()` | `save_csv` 相对路径、`fixtureDir` 的基准目录 |
| `fixtureDir` | `fixtures` | `load_fixture` 的根目录，越界路径会被拒绝 |
| `fetchImpl` | 全局 `fetch` | 可注入离线实现，测试不联网 |
| `defaultTimeoutMs` | `30000` | `fetch_page` 未传 `timeout` 时的默认值 |
| `maxTimeoutMs` | `120000` | `timeout` 上限，超过则截断 |
| `maxResponseBytes` | `2000000` | 响应 body 最大保留字节数 |
| `maxFixtureBytes` | `5000000` | 单个 fixture 最大字节数 |

## 工具参数

### `fetch_page(url, headers, timeout)`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | string | 是 | 必须是绝对 `http:` / `https:` URL |
| `headers` | object<string,string> | 否 | 追加请求头，最多 64 个 |
| `timeout` | integer ≥ 1 | 否 | 毫秒；默认 30000，上限 120000 |

返回：

```json
{
  "url": "https://example.com/",
  "finalUrl": "https://example.com/",
  "status": 200,
  "ok": true,
  "contentType": "text/html; charset=utf-8",
  "body": "<!doctype html>...",
  "bytes": 1234,
  "truncated": false,
  "timeoutMs": 30000
}
```

- 超时与 `ctx.signal` 合并到同一个 `AbortController`：`cancel()` 会中止请求，
  超时也会中止，两种原因都可区分。
- body 按 `maxResponseBytes` 截断，超出时 `truncated: true`，不会无限缓冲。
- 跟随重定向；`finalUrl` 为最终地址。
- 非 2xx **不抛错**，通过 `status` / `ok` 交给调用方判断（404 页面也可能需要解析）。

### `parse_html(html, selectors)`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `html` | string | 是 | HTML 源文本 |
| `selectors` | object | 是 | 字段名 → 选择器字符串或规则对象 |

选择器规则：

- 字符串：`"h1.title"`、`"a.link@href"`、`"meta[name=description]@content"`。
  `@attribute` 后缀表示取属性值，而不是元素文本。
- 对象：`{ selector, attribute?, pattern?, flags?, group?, all? }`
  - `pattern`：对提取值再做正则；默认取第 1 个捕获组，无捕获组时退回整段匹配，
    可用 `group: 0` 显式取整段。
  - `all: true`：返回全部匹配元素的数组；没匹配到返回 `[]`。
  - 单值字段没匹配到返回 `null`。

返回：

```json
{
  "fields": {
    "title": "First & Best",
    "link": "/items/1",
    "price": "10.50",
    "titles": ["First & Best", "Second Item"]
  }
}
```

### `save_csv(rows, path)`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `rows` | array | 是 | 对象行或位置数组行，形状必须一致 |
| `path` | string | 是 | 目标路径；相对路径基于 `cwd` |
| `columns` | string[] | 否 | 显式列顺序；位置数组行写表头时需要 |
| `delimiter` | string | 否 | 单字符，默认 `,` |
| `includeHeader` | boolean | 否 | 已知列时默认 `true` |

- 对象行的列默认取所有行 key 的并集（按首次出现顺序）。
- 值转换：`null` / `undefined` → 空串；对象 / 数组 → JSON 字符串。
- 含分隔符、双引号、CR/LF 的字段按 RFC 4180 加引号并双写引号；行尾 `\r\n`。
- 自动创建缺失的父目录。只写本地文件。

### `load_fixture(name)`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 相对 `fixtureDir` 的路径，如 `crawler/sample.html` |

返回：

```json
{
  "name": "crawler/sample.html",
  "path": "/repo/fixtures/crawler/sample.html",
  "mediaType": "text/html",
  "bytes": 651,
  "content": "<!doctype html>..."
}
```

- 拒绝绝对路径、`..` 越界和 NUL 字节；只能读配置的 fixtures 根目录内的文件。
- 只按 UTF-8 文本读取，不支持二进制 fixture。
- 超过 `maxFixtureBytes` 直接报错，不截断。

## 能力边界（重要）

- **`parse_html` 不是 DOM 引擎**：只用正则扫描标签，不支持
  `div p`、`a > b`、`:first-child`、`*`、XPath 或完整 DOM 树查询。
  嵌套同名标签只取第一个闭合标签；格式错误的 HTML 不做修复。
- 支持的选择器仅限：`tag`、`.class`、`#id`、`[attr]`、`[attr=value]`
  及其组合，外加 `@attribute` 取属性。
- `fetch_page` 不执行 JavaScript、不维护 cookie、不携带登录态、
  不做验证码 / 反爬绕过；动态渲染页面请改用公开数据源或官方 API。
- `load_fixture` 与 `save_csv` 只在本机文件系统操作，绝不联网。

## 合规

- 遵守 `robots.txt`、只抓公开数据、控制请求频率、不绕过反爬、不碰登录态和个人信息。
- 对外发送、删除文件、改权限等操作必须人工确认；本插件只做 GET 和本地写文件。
- 涉及目标站点前，先用 `load_fixture` 的离线样本把选择器跑通。

## 测试

- `tests/plugins/crawler/fetch-page.spec.ts`：注入 fake fetch，验证请求头、超时、取消、入参校验。
- `tests/plugins/crawler/parse-html.spec.ts`：fixture 上的文本 / 属性 / 正则 / 多值提取。
- `tests/plugins/crawler/save-csv.spec.ts`：临时目录中的转义、列顺序、入参校验。
- `tests/plugins/crawler/load-fixture.spec.ts`：读取、缺失文件、越界路径。
- `tests/plugins/crawler/end-to-end.spec.ts`：scripted agent 依次调用
  `load_fixture → parse_html → save_csv`。

全部测试离线、无 API key。
