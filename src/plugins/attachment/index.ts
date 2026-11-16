/**
 * In-memory attachments.
 *
 * Attachments are immutable inputs that a host can render into a user message.
 * This core version stores text/JSON/binary payloads in memory and provides a
 * deterministic renderer; transport and persistence belong to the host.
 */

import { cloneJson, createId, deepFreeze } from '../../utils'

/** Supported payload shapes. */
export type AttachmentContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'json'; readonly value: unknown }
  | { readonly type: 'binary'; readonly base64: string }

/** One stored attachment. */
export interface Attachment {
  readonly id: string
  readonly name: string
  readonly mediaType: string
  readonly size: number
  readonly createdAt: number
  readonly content: AttachmentContent
}

/** Input accepted by the store. */
export interface AttachmentInput {
  readonly id?: string
  readonly name: string
  readonly mediaType?: string
  readonly content: AttachmentContent
}

/** Registry contract. */
export interface AttachmentStore {
  add(input: AttachmentInput): Attachment
  get(id: string): Attachment | undefined
  list(): readonly Attachment[]
  remove(id: string): boolean
  render(ids?: readonly string[]): string
}

function payloadSize(content: AttachmentContent): number {
  if (content.type === 'text') return Buffer.byteLength(content.text, 'utf8')
  if (content.type === 'binary') return Buffer.from(content.base64, 'base64').byteLength
  return Buffer.byteLength(JSON.stringify(content.value), 'utf8')
}

/** Create a frozen text attachment directly. */
export function createTextAttachment(
  name: string,
  text: string,
  mediaType = 'text/plain',
): Attachment {
  return freezeAttachment({
    name,
    mediaType,
    content: { type: 'text', text },
  })
}

/** Create a frozen JSON attachment directly. */
export function createJsonAttachment(name: string, value: unknown): Attachment {
  return freezeAttachment({
    name,
    mediaType: 'application/json',
    content: { type: 'json', value },
  })
}

function freezeAttachment(input: AttachmentInput): Attachment {
  const content = cloneJson(input.content)
  return deepFreeze({
    id: input.id ?? createId('att'),
    name: input.name,
    mediaType: input.mediaType ?? (content.type === 'json' ? 'application/json' : 'text/plain'),
    size: payloadSize(content),
    createdAt: Date.now(),
    content,
  })
}

/**
 * Render attachments as a model-readable context block.
 *
 * Binary data is represented by name/media type only; a host should choose a
 * native multimodal adapter instead of inlining arbitrary bytes.
 */
export function renderAttachments(attachments: readonly Attachment[]): string {
  if (attachments.length === 0) return ''
  const blocks = attachments.map((attachment) => {
    const header = `<attachment name="${attachment.name}" media-type="${attachment.mediaType}">`
    let body: string
    if (attachment.content.type === 'text') body = attachment.content.text
    else if (attachment.content.type === 'json') body = JSON.stringify(attachment.content.value)
    else body = `[binary ${attachment.mediaType}, ${attachment.size} bytes]`
    return `${header}\n${body}\n</attachment>`
  })
  return blocks.join('\n\n')
}

/** Create an isolated in-memory attachment store. */
export function createAttachmentStore(initial: readonly AttachmentInput[] = []): AttachmentStore {
  const items = new Map<string, Attachment>()
  for (const input of initial) {
    const attachment = freezeAttachment(input)
    items.set(attachment.id, attachment)
  }

  return {
    add(input) {
      const attachment = freezeAttachment(input)
      if (items.has(attachment.id)) throw new Error(`Attachment "${attachment.id}" already exists`)
      items.set(attachment.id, attachment)
      return attachment
    },
    get: (id) => items.get(id),
    list: () => [...items.values()],
    remove: (id) => items.delete(id),
    render(ids) {
      const selected =
        ids === undefined
          ? [...items.values()]
          : ids
              .map((id) => items.get(id))
              .filter((attachment): attachment is Attachment => attachment !== undefined)
      return renderAttachments(selected)
    },
  }
}
