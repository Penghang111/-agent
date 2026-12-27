# app presets

preset 是 **app 层的一份能力配置**：一个 id 决定当前 agent 挂哪些工具插件。
它只取官方 DSH preset 的核心思想（“一份配置决定挂哪些能力”），不引入
Cordis / `agent.cordis.yml` / `preset.yml` / `skills/` / persona 插件 / 四种内置 preset
那一整套外壳。

## 为什么不用 Cordis / YAML / skills / persona

- 本项目是自研最小 core，`src/core/` 已冻结；preset 只需要在 app 层选择插件。
- 不引入第三方依赖：preset 是纯 TS 模块，没有 Cordis、也没有 YAML 解析库。
- skills / persona 是更大的能力体系，当前没有对应实现需求；`persona` / `prompt`
  字段只作为未来扩展的**可选占位**，runtime 目前不读取。
- 保持依赖方向：`app/presets` → `plugins` / `core` 公开接口；`core` 不反向依赖 app。

## 当前 preset

| id | 工具 | 用途 |
| --- | --- | --- |
| `default` | web-search（Tavily/360/HN/DDG）、web-fetch | 交互式 TUI 默认；教师截图要求工具名 web-search/web-fetch，不挂 crawler/fetch_page，不允许 shell/file |
| `ops` | shell、read_file、write_file | 运维/配置：只读命令 + 受控读写项目文本 |
| `bench` | websearch（Tavily 3 条，失败自动回退 Firecrawl `/v2/search`，后端超时 16s，关闭自动摘要）、firecrawl（显式工具：action=search 完整 Markdown 结果 / action=scrape 正文+图片+links+headings，支持 offset 渐进读取）、deep_search（硬上限 2 条×2500 字/总 5000，Tavily 命中页经 Firecrawl 抓取完整正文）、webfetch（Firecrawl 主抓取 → Tavily extract 兜底，无本地直连目标；渐进披露输出，任务内 URL 缓存；普通题最多 20 次/预检 2 次）、analyze_image（宿主注入视觉分析）、write_file；研究预算 24 次 | Harness Bench 单题无头运行；显式 Firecrawl 工具 + 页面读取优先 Firecrawl；不含 crawler/read_file/DDG/HN，文件工具锁定 Runner 当前工作目录 |

`default.ts` 保持演示能力不变；`ops.ts` 单独挂载 shell/file，`default` 不包含它们。
`bench.ts` 由 `app/bench/runBench()` 自动选择，无需用户传 `--preset bench`。

runtime 通过 `getPreset(config.preset ?? 'default')` 取 preset，然后逐个调用工厂并
`register(tools)`。

CLI 切换方式：

```bash
dsh --preset default
dsh --preset ops
npm run prompt -- --preset ops "查看 recipes/books.json 并说明结构"
```

`ops` 的 `persona` / `prompt` 字段只是预设文案，当前 runtime 不消费。

## 新增一个 preset

1. 在 `src/app/presets/` 新建文件，例如 `research.ts`：

```ts
import { createWebsearchPlugin } from '../../plugins/websearch'
import type { Preset } from './types'

export const researchPreset: Preset = {
  id: 'research',
  description: 'Websearch only.',
  tools: [() => createWebsearchPlugin()],
}
```

2. 在 `src/app/presets/index.ts` 的 `PRESETS` 数组里注册它。
3. 使用 `--preset research` 即可；**不需要改 `runtime.ts`，不需要改 `core/`**。

工具插件需要提供 `register(registry)`；websearch/crawler 已满足 `ToolPlugin` 接口。
`tools` 是工厂列表，每个 runtime 会创建新实例，避免跨 runtime 共享后端状态。

## 边界

- 不实现 seed / fork / 多 provider 选择；这些不属于 preset 的当前验收范围。
- `persona` / `prompt` 字段已预留；runtime 当前不消费。
- preset 不改变 Agent/Session/turn/step 语义，只决定工具注册集合。
