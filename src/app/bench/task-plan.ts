/**
 * Runtime task plans derived only from question shape.
 *
 * Plans are research procedures, never answers. They are prepended to the
 * task prompt by `runBench`; the system prompt (`instructions.ts`) stays
 * generic so adding a new plan never leaks a benchmark answer into it.
 */

const QUOTED_PHRASE = /[“"]([^”"]{4,60})[”"]/
const PERSON_TOPIC = /学历|毕业|哪所大学|就读|本科|硕士|博士/
const EXACT_FACT_TOPIC =
  /日期|时间|年份|编号|多少|金额|数字|符号|词头|书名|作品名|计数/

/**
 * Plan for quoted multi-part slogans: split, compare first-appearance dates,
 * then resolve the requested field for the earliest component's proposer.
 */
export function compositeSloganPlan(prompt: string): string | undefined {
  const quoted = prompt.match(QUOTED_PHRASE)
  if (quoted === null) return undefined
  const parts = quoted[1]
    .trim()
    .split(/[\s、,，;；/]+/)
    .filter((part) => part.length > 0)
  if (parts.length < 2) return undefined
  return (
    '[组合口号题执行顺序]\n' +
    `引号内短语可拆为 ${parts.length} 个部分：${parts.join(' / ')}。\n` +
    `1. 只对上面列出的 ${parts.length} 个部分各查一次“部分 + 首次提出 时间 提出者”，不要为同一部分追加同义词/别称查询。\n` +
    '2. 比较各组成部分的最早时间，按时间最早者确定人物。\n' +
    '3. 不要因为某篇文章把整套口号归给某人就直接采用；先完成时间比较。\n' +
    `4. 第 ${parts.length + 1} 次查“人物 + 最短网名/绰号（不要带“理论/观点”后缀）+ 哪里毕业/哪所大学/本科学校”；第 ${parts.length + 2} 次必须用中性查询“人物全名/账号（含英文名）+ 知乎/百科 + 大学”核对学校全称（查询词里不要带候选学校名/缩写），以本人账号/知乎/百科为准（共 ${parts.length + 2} 次调用）。`
  )
}

/** Generic research plan for questions about a person's education/background. */
export function personResearchPlan(): string {
  return (
    '[人物信息核对]\n' +
    '1. 先用能区分同名人的限定词（网名、账号、代表作、英文名）确认目标人物；只出现同名姓名、没有这些佐证的结果不能用来填写学校或学历。\n' +
    '2. 查人物学校时用最短网名/绰号（不要带“理论/观点”后缀）+ “哪里毕业/哪所大学/本科学校”；不要只堆叠“学历 毕业 大学”。\n' +
    '3. 学校有多个校区/易混缩写或来源冲突时，用“人物全名/账号（含英文名）+ 知乎/百科 + 大学”做中性核对，查询词不要带候选校名；以本人账号/知乎/百科为准。\n' +
    '4. 学历层次和学校分开判断：有来源的字段必须写，只有缺来源的字段写“未确认”，不要用城市/国家猜校名。\n' +
    '5. Tavily 自动摘要只作线索，具体事实需原始页面/本人账号/百科正文佐证；没有佐证就继续找原始来源。'
  )
}

/** True when the task explicitly asks for a page-fetch tool. */
export function promptRequestsPageFetch(prompt: string): boolean {
  return /网页抓取工具|抓取工具|webfetch|打开原文/.test(prompt)
}

/** Generic research plan for exact dates, numbers, amounts, symbols or titles. */
export function exactFactPlan(): string {
  return (
    '[精确事实核对]\n' +
    '1. 精确的日期、数字、金额、符号、编号必须有官方/一手来源佐证；即使有把握也要检索，不能凭记忆直接答。\n' +
    '2. 先找官网/公告/财报/标准组织原页；摘要不足时用 deep_search 获取更多搜索内容。\n' +
    '3. 多个来源不一致时以发布方原始页面为准；计数/主页数据带上姓名、平台、字段名查询，优先主页快照。\n' +
    '4. 机构/地点写正式全名；金额保留报表原始单位并在括号内给精确值；作品/书名写最完整正式名称；符号题写“符号 X”。\n' +
    '5. Tavily 自动摘要只作线索，具体事实需原始页面或官方来源佐证。'
  )
}

/** Build the task-specific plan from the prompt's shape, or undefined. */
export function buildTaskPlan(prompt: string): string | undefined {
  const plans: string[] = []
  const composite = compositeSloganPlan(prompt)
  if (composite !== undefined) plans.push(composite)
  if (PERSON_TOPIC.test(prompt)) plans.push(personResearchPlan())
  if (plans.length === 0 && EXACT_FACT_TOPIC.test(prompt)) {
    plans.push(exactFactPlan())
  }
  return plans.length === 0 ? undefined : plans.join('\n\n')
}
