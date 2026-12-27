/**
 * Deterministic Markdown renderer for report-writer.
 *
 * Pure function: identical input always yields identical output. The agent
 * only supplies structured facts; formatting is owned here so the report layout
 * is stable, reviewable and testable offline.
 */

import type {
  ComposeReportInput,
  ComposeReportOutput,
  ReportBlock,
  ReportSection,
} from './types'

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

function sectionNum(index: number): string {
  return CN_NUM[index] ?? String(index + 1)
}

function renderBlock(block: ReportBlock): string {
  switch (block.kind) {
    case 'paragraph':
      return block.text.trim()
    case 'bullet':
      return `- ${block.text.trim()}`
    case 'command':
      return ['```bash', ...block.lines, '```'].join('\n')
    case 'code':
      return ['```' + (block.lang ?? 'ts'), ...block.lines, '```'].join('\n')
    case 'image':
      return `> [1x1 图片占位] ${block.placeholder}\n> ${block.caption}`
  }
}

function renderSection(section: ReportSection, index: number): string {
  const header = `## ${sectionNum(index)}、${section.title}`
  const parts = section.blocks.map(renderBlock).filter((part) => part.length > 0)
  return [header, ...parts].join('\n\n')
}

function renderCover(input: ComposeReportInput): string {
  const c = input.cover
  return [
    '| 项目 | 内容 |',
    '| --- | --- |',
    `| 课程名称 | ${c.course} |`,
    `| 实验项目 | ${c.project} |`,
    `| 实验地点 | ${c.location} |`,
    `| 实验学时 | ${c.hours} |`,
    `| 实验类型 | ${c.type} |`,
    `| 指导教师 | ${c.instructor} |`,
    `| 专业班级 | ${c.major} ${c.class} |`,
    `| 学号姓名 | ${c.studentId} ${c.name} |`,
    `| 日期 | ${c.date} |`,
  ].join('\n')
}

/** Compose a full report and compute disclosure statistics + warnings. */
export function composeReport(input: ComposeReportInput): ComposeReportOutput {
  const warnings: string[] = []
  let commandCount = 0
  let codeLineCount = 0
  let imagePlaceholderCount = 0
  let blockCount = 0

  for (const [si, section] of input.sections.entries()) {
    if (section.blocks.length === 0) {
      warnings.push(`第 ${sectionNum(si)} 部分「${section.title}」无内容块`)
    }
    for (const block of section.blocks) {
      blockCount += 1
      if (block.kind === 'command') commandCount += 1
      if (block.kind === 'code') codeLineCount += block.lines.length
      if (block.kind === 'image') imagePlaceholderCount += 1
    }
  }

  const heading = input.title ?? '中期实验报告'
  const markdown = [
    `# ${heading}`,
    '',
    renderCover(input),
    '',
    ...input.sections.map(renderSection),
  ].join('\n\n')

  return {
    markdown,
    stats: {
      sectionCount: input.sections.length,
      blockCount,
      commandCount,
      codeLineCount,
      imagePlaceholderCount,
      charCount: markdown.length,
    },
    warnings,
  }
}
