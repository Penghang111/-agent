/**
 * The `analyze_image` tool: send one public image URL to the host-configured
 * vision analyzer and return the extracted text for that image.
 *
 * The tool itself performs no network I/O. The host injects the analyzer
 * (Harness Bench wires it to the platform's vision model), so offline tests
 * can verify validation, truncation and context cancellation with a fake.
 */

import { defineTool } from '../../core/tools'
import type { ToolDefinition } from '../../core/tools'
import { errorMessage, throwIfAborted } from '../../utils'

export const ANALYZE_IMAGE_TOOL_NAME = 'analyze_image'
export const DEFAULT_IMAGE_ANALYSIS_MAX_CHARS = 1500
export const DEFAULT_IMAGE_QUESTION =
  '提取图片中所有可见的关键信息（文字、数字、图表数据、图例与标注）。'

export const ANALYZE_IMAGE_DESCRIPTION =
  'Inspect one image by URL with vision and return what is visible in it. ' +
  'Use this after webfetch returns an `images` list when the answer depends ' +
  'on a chart, graph, diagram, table, or screenshot. Pass the image URL and ' +
  'the specific question to check; the tool reads only visible content and ' +
  'does not guess. Returns { url, analysis, truncated }; analysis is capped ' +
  'by the host (default 1500 chars).'

export interface ImageAnalysisInput {
  readonly url: string
  readonly question?: string
}

export interface ImageAnalysisOutput {
  readonly url: string
  readonly analysis: string
  readonly truncated: boolean
}

export type ImageAnalyzer = (
  input: { readonly url: string; readonly question: string },
  signal: AbortSignal,
) => Promise<string>

export interface ImageAnalysisToolOptions {
  /** Host-provided vision backend. Required. */
  readonly analyze: ImageAnalyzer
  /** Maximum returned analysis characters; defaults to 1500. */
  readonly maxChars?: number
}

/** Create the `analyze_image` tool. */
export function createImageAnalysisTool(
  options: ImageAnalysisToolOptions,
): ToolDefinition {
  if (typeof options.analyze !== 'function') {
    throw new Error('analyze_image requires an analyze function')
  }
  const maxChars = positiveInteger(
    options.maxChars ?? DEFAULT_IMAGE_ANALYSIS_MAX_CHARS,
    'maxChars',
  )

  return defineTool<ImageAnalysisInput, ImageAnalysisOutput>({
    name: ANALYZE_IMAGE_TOOL_NAME,
    description: ANALYZE_IMAGE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'Absolute http(s) image URL, usually from webfetch `images`.',
        },
        question: {
          type: 'string',
          description:
            'Specific visual question or data to extract from the image. ' +
            'Omit for a general extraction of visible text and numbers.',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const url = requireHttpUrl(input.url)
      const question =
        typeof input.question === 'string' && input.question.trim().length > 0
          ? input.question.trim()
          : DEFAULT_IMAGE_QUESTION

      throwIfAborted(ctx.signal)
      let raw: string
      try {
        raw = await options.analyze({ url, question }, ctx.signal)
      } catch (error) {
        throwIfAborted(ctx.signal)
        throw new Error(`analyze_image failed: ${errorMessage(error)}`)
      }
      throwIfAborted(ctx.signal)

      const cleaned = raw.trim()
      if (cleaned.length === 0) {
        throw new Error('analyze_image returned no visible information')
      }
      const analysis = cleaned.slice(0, maxChars).trimEnd()
      return {
        url,
        analysis,
        truncated: analysis.length < cleaned.length,
      }
    },
  })
}

function requireHttpUrl(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length === 0) {
    throw new Error('analyze_image requires a non-empty "url" string')
  }
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    throw new Error(`analyze_image requires an absolute URL, got "${text}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `analyze_image only supports http(s) URLs, got "${parsed.protocol}"`,
    )
  }
  return parsed.href
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(`analyze_image option "${name}" must be a positive integer`)
  }
  return Math.trunc(value)
}
