/**
 * Report-writer plugin types.
 *
 * A report is modeled as a cover plus an ordered list of sections. Each section
 * holds typed content blocks (paragraph, command, code, bullet, image) so the
 * renderer can produce deterministic Markdown / DOCX-ready text without the
 * agent hand-formatting strings.
 */

export type ReportBlock =
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'bullet'; readonly text: string }
  | { readonly kind: 'command'; readonly lines: readonly string[] }
  | { readonly kind: 'code'; readonly lines: readonly string[]; readonly lang?: string }
  | { readonly kind: 'image'; readonly caption: string; readonly placeholder: string }

export interface ReportSection {
  readonly title: string
  readonly blocks: readonly ReportBlock[]
}

export interface ReportCover {
  readonly course: string
  readonly project: string
  readonly location: string
  readonly hours: string
  readonly type: string
  readonly instructor: string
  readonly major: string
  readonly class: string
  readonly studentId: string
  readonly name: string
  readonly date: string
}

export interface ComposeReportInput {
  readonly cover: ReportCover
  readonly sections: readonly ReportSection[]
  /** Optional output title used as the Markdown top-level heading. */
  readonly title?: string
}

export interface ComposeReportOutput {
  /** Rendered Markdown document (cover table + numbered sections). */
  readonly markdown: string
  /** Deterministic statistics for verification / disclosure. */
  readonly stats: {
    readonly sectionCount: number
    readonly blockCount: number
    readonly commandCount: number
    readonly codeLineCount: number
    readonly imagePlaceholderCount: number
    readonly charCount: number
  }
  /** Non-fatal structural warnings (e.g. empty section). */
  readonly warnings: readonly string[]
}
