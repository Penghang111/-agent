# websearch 测试

离线测试，不联网、不消耗 API key。

| 文件 | 内容 |
| --- | --- |
| `tool.spec.ts` | 真实 HN fixture 解析、畸形输入、插件注册、参数 schema（只有 `query` / `limit`，无 `provider`） |
| `backends.spec.ts` | fixture backend → websearch tool-call → tool/result → 最终回答；校验 turn/step 与 tool 配对 |

- fixture：`fixtures/websearch/sample.json`，来源为 HN Algolia
  `query=TypeScript&tags=story&hitsPerPage=5`，抓取于 2026-11-16。
- 搜索后端测试只覆盖 `src/plugins/websearch/backends/hackernews.ts`。
- `src/tests/deepseek-sse.test.ts` 是 **LLM adapter** 测试，不属于搜索后端，
  因此这里不建 `deepseek.spec.ts`。
- TUI 的 4 个测试仍留在 `src/tests/`。

运行：

```bash
npm test
# 或
node -r ts-node/register --test "{src/tests,tests}/**/*.{test,spec}.ts"
```
