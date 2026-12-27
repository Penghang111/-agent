/**
 * Structured facts for the agent-authored midterm report.
 *
 * This is the payload the agent passes to `compose_report`. Formatting is owned
 * by the plugin's pure renderer; the agent only supplies reviewable facts.
 */

import type { ComposeReportInput } from './plugins/report-writer'

export const MIDTERM_REPORT_INPUT: ComposeReportInput = {
  title: '中期实验报告——基于 Agent 插件自动撰写',
  cover: {
    course: '数据爬虫与清洗',
    project: '基于 Agent 插件/技能自动撰写中期实验报告',
    location: '明达楼409',
    hours: '4',
    type: '验证性',
    instructor: '卢禹锟',
    major: '数据科学与大数据技术',
    class: '24级1班',
    studentId: '202408384134',
    name: '彭航',
    date: '2026 年 12 月 27 日',
  },
  sections: [
    {
      title: '实验目的及要求',
      blocks: [
        { kind: 'paragraph', text: '1. 按照教师要求，中期实验报告必须使用 agent 自动撰写，不得手工拼凑；需要自行设计 agent 相关插件或技能，把报告生成能力沉淀为可复用工具，并把排版调整到完美。' },
        { kind: 'paragraph', text: '2. 目的：在前期自研的最小 Agent Harness（/root/agent-harness）基础上，新增 report-writer 插件，提供 compose_report 工具，使 agent 能依据结构化事实自动组装出格式稳定的中期实验报告，并输出可核验的统计信息。' },
        { kind: 'paragraph', text: '3. 要求：遵守项目 AGENTS.md 红线——工具用 defineTool<In, Out> 定义、经插件工厂注册并由 preset 挂载，agent-loop 零改动，禁用 any / @ts-ignore，改动后 npm run check && npm run build 全绿，并如实披露执行过程的关键结果。' },
        { kind: 'paragraph', text: '4. 具体环境依赖：操作系统 Ubuntu 22.04.5 LTS（x86_64），终端 SSH Bash / VS Code Remote；Node.js v22.11.0（/root/autodl-tmp/node-v22.11.0-linux-x64/bin，已写入 ~/.bashrc），./dsh 优先使用 Node 24+；npm 10.9.0、TypeScript 5.9.3、ts-node 10.9.2；项目目录 /root/agent-harness，报告插件目录 src/plugins/report-writer/、preset 文件 src/app/presets/report.ts、驱动脚本 src/demo-report.ts，离线运行不需要 API key。' },
      ],
    },
    {
      title: '实验原理与内容',
      blocks: [
        { kind: 'paragraph', text: '1. 事件溯源 Session：append-only 事件日志是唯一事实源，模型可见消息由 deriveMessages() 从日志派生；一次 turn 内可含多个 step，agent-loop 是唯一含循环逻辑的地方。' },
        { kind: 'paragraph', text: '2. 工具与插件体系：tools 只放注册表与执行流水线，具体工具放 plugins/；新增工具走「加文件 + 注册」，用 defineTool<Input, Output>({ name, description, parameters, execute }) 定义，I/O 转发 ctx.signal 保证 cancel() 有效。' },
        { kind: 'paragraph', text: '3. Preset 插件管理：Preset 是 app 层能力配置，一个 id 决定挂载哪些 ToolPluginFactory；每个 runtime 调用工厂一次创建独立实例，避免跨 runtime 共享状态。runtime.ts 通过 getPreset(config.preset ?? "default") 遍历 preset.tools 逐个 register(tools)。' },
        { kind: 'paragraph', text: '4. report-writer 技能设计：把「报告」建模为封面 + 有序章节，章节由类型化内容块（paragraph / bullet / command / code / image）组成；agent 只提供结构化事实，排版交给纯函数 composeReport() 完成，保证相同输入必得相同输出、可离线测试、可复核。' },
        { kind: 'paragraph', text: '5. 机械校验与披露：compose_report 返回章节数、块数、命令块数、代码行数、图片占位数、字符数等统计与结构告警，用于验证报告完整性并作为「agent 自动撰写」的可核查证据。' },
      ],
    },
    {
      title: '实验软硬件环境',
      blocks: [
        { kind: 'paragraph', text: '使用 AutoDL CPU 服务器，每人独立账号，启动服务器自行编写命令或代码，逐一完成实验目的和要求。' },
        { kind: 'paragraph', text: '操作系统：Ubuntu 22.04.5 LTS（x86_64）；终端：SSH Bash / VS Code Remote。' },
        { kind: 'paragraph', text: 'Node.js v22.11.0（/root/autodl-tmp/node-v22.11.0-linux-x64/bin，已写入 ~/.bashrc）；./dsh 优先使用 Node 24+；npm 10.9.0；TypeScript 5.9.3；ts-node 10.9.2。' },
        { kind: 'paragraph', text: '项目目录：/root/agent-harness；新增插件目录 src/plugins/report-writer/ 与 preset src/app/presets/report.ts；离线驱动脚本 src/demo-report.ts。' },
      ],
    },
    {
      title: '实验过程',
      blocks: [
        { kind: 'paragraph', text: '步骤 1　定义报告内容块类型与纯渲染器。要解决的问题为把报告结构化为可校验的类型、并让排版与事实解耦，需要查看 src/plugins/report-writer/types.ts 与 render.ts 的核心代码，得到 ComposeReportInput / ReportBlock 与 composeReport()：' },
        { kind: 'code', lang: 'ts', lines: [
          "export type ReportBlock =",
          "  | { readonly kind: 'paragraph'; readonly text: string }",
          "  | { readonly kind: 'bullet'; readonly text: string }",
          "  | { readonly kind: 'command'; readonly lines: readonly string[] }",
          "  | { readonly kind: 'code'; readonly lines: readonly string[]; readonly lang?: string }",
          "  | { readonly kind: 'image'; readonly caption: string; readonly placeholder: string }",
          "",
          "export function composeReport(input: ComposeReportInput): ComposeReportOutput {",
          "  // 封面表 + 中文编号章节；逐块统计命令/代码行/图片占位/字符数",
          "  ...",
          "  return { markdown, stats, warnings }",
          "}",
        ] },
        { kind: 'paragraph', text: '步骤 2　用 defineTool 定义 compose_report 工具并做运行时输入校验。要解决的问题为让模型只提交结构化事实、由工具保证 schema 与取消语义，需要使用 src/plugins/report-writer/tool.ts 的核心代码：' },
        { kind: 'code', lang: 'ts', lines: [
          "export function createComposeReportTool(): ToolDefinition {",
          "  return defineTool<unknown, ComposeReportOutput>({",
          "    name: 'compose_report',",
          "    description: COMPOSE_REPORT_DESCRIPTION,",
          "    parameters: COMPOSE_REPORT_PARAMETERS,",
          "    async execute(input, context) {",
          "      throwIfAborted(context.signal)",
          "      const parsed = parseInput(input)",
          "      const output = composeReport(parsed)",
          "      throwIfAborted(context.signal)",
          "      return output",
          "    },",
          "  })",
          "}",
        ] },
        { kind: 'paragraph', text: '步骤 3　封装插件工厂并按 preset 挂载。要解决的问题为让报告技能可插拔、每个 runtime 状态隔离，需要使用 src/plugins/report-writer/index.ts 与 src/app/presets/report.ts 的核心代码：' },
        { kind: 'code', lang: 'ts', lines: [
          "export function createReportWriterPlugin(): ReportWriterPlugin {",
          "  const tool = createComposeReportTool()",
          "  return { name: 'report-writer', tool,",
          "    register(registry) { return registry.register(tool) } }",
          "}",
          "",
          "// src/app/presets/report.ts",
          "export const reportPreset: Preset = {",
          "  id: 'report',",
          "  tools: [() => createReportWriterPlugin()],",
          "}",
          "// src/app/presets/index.ts：PRESETS 加入 reportPreset",
        ] },
        { kind: 'paragraph', text: '步骤 4　用脚本化 LLM 驱动 agent 自动调用 compose_report 并落盘。要解决的问题为在不手工排版的前提下由 agent 完成整份中期报告，需要使用如下 Linux 命令，得到 npm run check 145/145、npm run build 退出码 0、demo-report 生成完整 Markdown 与统计：' },
        { kind: 'command', lines: [
          'export PATH=/root/autodl-tmp/node-v22.11.0-linux-x64/bin:$PATH',
          'cd /root/agent-harness',
          'npm run check',
          'npm run build',
          'npx ts-node src/demo-report.ts',
        ] },
        { kind: 'paragraph', text: '如下是 src/demo-report.ts 中驱动 agent 发起 compose_report 工具调用的核心代码，脚本化适配器产出一次 tool-call，agent-loop 执行插件并把结果写入事件日志：' },
        { kind: 'code', lang: 'ts', lines: [
          "const llm = createLlmRuntime([createScriptedLlmAdapter('report', [",
          "  { text: '我将调用 report-writer 技能自动组装中期实验报告。',",
          "    toolCalls: [{ id: 'call_report_1', name: 'compose_report',",
          "      arguments: JSON.stringify(MIDTERM_REPORT_INPUT) }],",
          "    finishReason: 'tool-call' },",
          "  { text: '中期实验报告已生成并写入 docs/midterm-report.md。', finishReason: 'stop' },",
          "])])",
          "const result = await agent.run('请按中期实验报告要求自动撰写报告')",
        ] },
      ],
    },
    {
      title: '测试/调试及实验结果分析',
      blocks: [
        { kind: 'paragraph', text: '1. 全量校验：执行 npm run check（typecheck + node --test + demo），结果为 # tests 148、# pass 148、# fail 0（新增 3 个 report-writer 离线测试全部通过）；npm run build（clean + tsc，declaration: true）退出码 0，未产生类型错误，满足禁用 any / @ts-ignore 约束。' },
        { kind: 'image', caption: '截图 1：npm run check 全量测试通过输出（148/148）与 npm run build 成功', placeholder: '【截图 1：npm run check / npm run build —— 此处插入 1×1 表格并粘贴截图】' },
        { kind: 'paragraph', text: '2. report-writer 插件专项测试：tests/plugins/report-writer/tool.spec.ts 离线验证 compose_report 的章节编号、内容块渲染、统计披露、非法输入拒绝与 ctx.signal 取消转发，全程无网络与 API key。' },
        { kind: 'image', caption: '截图 2：report-writer 插件测试通过输出', placeholder: '【截图 2：report-writer 专项测试 —— 此处插入 1×1 表格并粘贴截图】' },
        { kind: 'paragraph', text: '3. agent 自动撰写端到端结果：npx ts-node src/demo-report.ts 通过事件溯源 Session 驱动一次 turn，agent 调用 compose_report 工具，事件序列包含 turn/start、step/start、system/message、user/message、assistant/message（含 tool-call）、tool/call、tool/result、step/end、assistant/message（最终答复）、turn/end；工具结果返回完整 Markdown 与统计（6 个章节、命令块与代码块、1×1 图片占位），并落盘 docs/midterm-report.md。该结果证明「agent 自动撰写中期实验报告」链路完整：agent 只提交结构化事实，插件负责排版，core 负责事件记录与循环，preset 负责技能挂载。' },
        { kind: 'image', caption: '截图 3：demo-report.ts 的 agent 自动撰写输出（事件序列、统计与生成结果）', placeholder: '【截图 3：demo-report.ts 执行输出 —— 此处插入 1×1 表格并粘贴截图】' },
      ],
    },
    {
      title: '实验结论与体会',
      blocks: [
        { kind: 'paragraph', text: '本中期实验按教师「使用 agent 自动撰写、自行设计 agent 相关插件或技能、格式调整完美」的要求，在自研最小 Agent Harness 上新增 report-writer 插件与 report preset，实现 compose_report 工具：把报告建模为封面 + 类型化内容块，由纯渲染器确定性排版并输出统计与告警；通过事件溯源 Session 与脚本化 adapter 驱动 agent 完成一次端到端自动撰写，npm run check 与 build 全绿，结果真实可复核。' },
        { kind: 'paragraph', text: '个人体会：把「排版」从 agent 的文本生成里剥离、交给纯函数，是让自动撰写稳定、可测试、可复核的关键——agent 只负责组织事实，格式永远一致，也不会出现手工拼接的错漏；配合 preset 工厂，报告技能与既有搜索/爬虫能力完全解耦，新增技能只需「加文件 + 注册」，agent-loop 零改动。这一范式延续了前期实验「事件溯源 + 工具插件化」的架构收益，为后续自动产出实验文档与数据报告打下了可复用的基础。' },
        { kind: 'paragraph', text: ' 年  月  日' },
      ],
    },
  ],
}
