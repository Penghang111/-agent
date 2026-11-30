/**
 * Operations preset: controlled project inspection plus configuration edits.
 * The default demo preset intentionally does not include these tools.
 */

import { createFilePlugin } from '../../plugins/file'
import { createShellPlugin } from '../../plugins/shell'
import type { Preset } from './types'

export const opsPreset: Preset = {
  id: 'ops',
  description:
    '运维/配置：读写项目内配置与文档、跑安全只读命令（默认演示不用）',
  tools: [
    () => createShellPlugin(),
    () => createFilePlugin(),
  ],
  persona:
    'You are a careful project operations assistant. Prefer inspection over ' +
    'mutation, and never touch .env or credential files.',
  prompt:
    '改前先看、改后说明改动与验证结果；不要读写 .env 或任何密钥文件。',
}
