# shell 插件

一个**只读、白名单极窄**的 shell 工具。用 `child_process.execFile` 启动程序，
`shell:false`，不拼接命令字符串；不接受传入 cwd，固定 `/root/agent-harness`。

## 工具参数

```text
shell({ command: string })
  -> { command, stdout, stderr, exitCode, truncated }
```

- stdout / stderr 各截断到 8000 字符，任一截断则 `truncated=true`。
- 默认超时 10 秒；超时 `exitCode=124`。
- `ctx.signal` 透传给 `execFile`，`cancel()` 会中止子进程。
- 命令按引号规则拆成程序 + 参数，不做变量/通配符展开。

## 白名单

程序仅：`git`、`npm`、`node`、`ls`、`pwd`、`cat`、`grep`、`head`。

- `git` 仅 `status` / `log` / `diff` / `branch`。
- `npm` 仅 `test` 与 `run build`。
- 其他程序拒绝。

拒绝清单：`rm rmdir mv cp sudo su chmod chown kill curl wget ssh vi vim nano tee sh bash python`，
以及任何参数含 `; | & > < $` 或反引号。
绝对路径参数与含 `..` 的参数一律拒绝；cwd 不可由模型指定。

## 配置

```ts
const plugin = createShellPlugin({
  // timeoutMs: 10000,
  // maxOutputChars: 8000,
})
plugin.register(tools)
```

## 能力边界

- 只读运维：查看 git 状态、跑测试/构建、看文件。
- 不能写文件、不能删除/移动、不能跑危险命令、不能访问项目外路径。
- 不是通用 shell；不支持管道、重定向、变量、命令替换。
- 测试会使用 `pwd`、`git status`、`node -e` 等白名单命令；不会在测试中运行
  `npm test`（避免递归）。

## 测试

`tests/plugins/shell/tool.spec.ts`：白名单成功、危险命令/元字符/路径逃逸拒绝、
cwd 锁定、输出截断、超时。全部离线。
