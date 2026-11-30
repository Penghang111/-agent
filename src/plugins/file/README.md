# file 插件

受控的项目内文本读写工具：`read_file` / `write_file`。用于查看或修改
项目配置、文档、recipe 等文本文件；**不能**读写 `.env` 或任何密钥文件。

## 工具

```text
read_file({ path })
  -> { path, content, truncated }

write_file({ path, content })
  -> { path, bytes, created }
```

- `read_file`：读取项目内文本；默认最多 8000 字符，硬上限 20000，超出截断并
  `truncated=true`；文件本身超过 200KB 直接拒绝。
- `write_file`：只写白名单扩展名；父目录必须已存在，**不会自动创建多级目录**；
  返回写入字节数；新建 `created=true`，覆盖 `created=false`。
- 两个工具都在 I/O 前后检查 `ctx.signal`；Node 的同步文件 I/O 本身不可中断，
  取消最多在操作前后生效。

## 安全边界

- 根目录固定为 `/root/agent-harness`（插件配置可注入测试临时根，生产 preset 不传）。
- `path.resolve` 后必须位于根目录内；拒绝 `..` 逃逸、绝对路径指向目录外、
  符号链接逃逸。
- 扩展名白名单：`.json` `.md` `.ts` `.txt` `.yml` `.yaml`。
- 路径忽略大小写含 `.env` / `key` / `secret` / `token` / `credential` / `password`
  一律拒绝（读写都拒绝）。
- 单文件读取上限 200KB；写入内容上限 200KB。
- 没有审批弹窗；安全边界写死在工具里（AGENTS 第 5 节）。

## 配置与挂载

```ts
const plugin = createFilePlugin({
  // rootDir: '/root/agent-harness',
  // maxReadChars: 8000,
  // maxReadCharsLimit: 20000,
  // maxFileBytes: 200000,
})
plugin.register(tools)
```

默认 preset 不包含本插件；ops preset 挂载 shell + read_file + write_file。

## 测试

`tests/plugins/file/tool.spec.ts` 使用临时根目录，不会读写真实项目文件；
覆盖白名单读写、截断、路径逃逸、`.env`/密钥名、扩展名与父目录不存在。
