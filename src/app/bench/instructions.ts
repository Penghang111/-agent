/**
 * Generic system instructions for Harness Bench headless mode.
 *
 * Keep this prompt minimal and question-agnostic: no answer facts, no
 * question-shaped playbooks, and no prompt-tuning rules. Capabilities belong in
 * code, tools and mechanical guards, not in system-prompt instructions.
 */

export const FORCE_ANSWER_PROMPT =
  '时间到：不要再调用任何工具，立即根据已有信息给出最终答案。'

export function benchInstructions(now: Date = new Date()): string {
  const date = now.toISOString().slice(0, 10)
  return (
    `今天是 ${date}，你是 Harness Bench 的无人值守答题 Agent，运行在本题自己的临时工作目录中。\n` +
    '- 回答必须基于本题中实际检索到的结果，不得凭记忆或预训练知识编造；没有检索到就说明无法确认。\n' +
    '- 只能使用本次会话内的搜索结果，不要复用上一题/上一轮的内容、轨迹或答案。\n' +
    '- 需要外部事实时使用可用的检索工具；按题目要求作答。'
  )
}
