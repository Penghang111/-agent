# vision 插件

`analyze_image` 把**一张公开图片 URL** 交给宿主注入的视觉分析器，返回图中可见信息
（图表坐标/图例/数据点、表格、截图文字等）。工具本身不直接做网络 I/O，也不内置
模型；Harness Bench 在 `src/app/bench/index.ts` 中把平台视觉模型接进来，离线测试用
假的 analyzer 验证。

## 输入 / 输出

```ts
analyze_image({ url: string, question?: string })
// -> { url, analysis, truncated }
```

- `url`：绝对 http(s) 图片地址，通常来自 `webfetch` 返回的 `images` 列表。
- `question`：要核对的具体视觉问题；省略时提取所有可见关键信息。
- `analysis` 上限由宿主配置（默认 1500 字符）。

## 配合 webfetch

`webfetch` 打开页面时除正文外还会返回有界的 `images` 列表（绝对 URL + alt），
主循环可先看列表，再对需要的图表调用 `analyze_image`。工具只认图片中可见内容，
不替模型猜测或补全。
