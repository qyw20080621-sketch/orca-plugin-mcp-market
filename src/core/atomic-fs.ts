import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export type EolKind = '\r\n' | '\n'

export interface TextFormatInfo {
  eol: EolKind
  trailingNewline: boolean
}

export interface JsonStyleInfo extends TextFormatInfo {
  indent: string | number
}

export interface FencedBlockMatch {
  tag: string
  /** 含 # BEGIN 行起始字符偏移 */
  startOffset: number
  /** 含 # END 行末尾（不含行尾换行符）字符偏移 */
  endOffset: number
  /** 1-based 行号范围，用于判断解析出的条目是否落在 Orca 托管块内 */
  startLine: number
  endLine: number
  /** 围栏内部文本（不含 BEGIN/END 两行） */
  innerText: string
}

export function detectTextFormat(raw: string): TextFormatInfo {
  const eol: EolKind = raw.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = raw.endsWith('\n')
  return { eol, trailingNewline }
}

export function detectJsonStyle(raw: string): JsonStyleInfo {
  const base = detectTextFormat(raw)
  const lines = raw.split(/\r?\n/)
  let indent: string | number = 2
  for (const line of lines) {
    const m = /^(\s+)"/.exec(line)
    if (m) {
      const ws = m[1]
      if (ws.startsWith('\t')) {
        indent = '\t'
      } else {
        indent = ws.length
      }
      break
    }
  }
  return { ...base, indent }
}

export async function readFileIfExists(filePath: string): Promise<{ exists: boolean; content: string }> {
  try {
    const content = await fs.readFile(filePath, 'utf8')
    return { exists: true, content }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return { exists: false, content: '' }
    }
    throw err
  }
}

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RENAME_RETRY_DELAYS_MS = [20, 50, 100, 200]

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function renameWithWindowsRetry(srcPath: string, destPath: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(srcPath, destPath)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (
        process.platform === 'win32' &&
        code &&
        RETRYABLE_RENAME_CODES.has(code) &&
        attempt < RENAME_RETRY_DELAYS_MS.length
      ) {
        await sleepMs(RENAME_RETRY_DELAYS_MS[attempt])
        continue
      }
      throw err
    }
  }
}

/**
 * 同目录临时文件 + 原子重命名写入（Windows 下对瞬态 EPERM/EACCES/EBUSY 有限次退避重试），
 * 失败时自动清理临时文件并在目标已被破坏时尝试回滚。
 */
export async function atomicWriteFile(
  filePath: string,
  content: string,
  rollback?: { existedBefore: boolean; previousContent: string }
): Promise<void> {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  await fs.mkdir(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${base}.tmp-${process.pid}-${randomUUID()}`)
  let renamed = false
  try {
    await fs.writeFile(tmpPath, content, 'utf8')
    await renameWithWindowsRetry(tmpPath, filePath)
    renamed = true
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    if (renamed && rollback) {
      try {
        if (rollback.existedBefore) {
          await fs.writeFile(filePath, rollback.previousContent, 'utf8')
        } else {
          await fs.rm(filePath, { force: true })
        }
      } catch {
        // 回滚失败时保留原始异常向外抛出
      }
    }
    throw err
  }
}

export async function atomicRemoveFile(filePath: string): Promise<void> {
  await fs.rm(filePath, { force: true })
}

/**
 * 查找形如 `# BEGIN <prefix>...` 与 `# END <prefix>...` 的注释围栏块。
 * 注意：同时支持精确前缀匹配（如 "ORCA MCP SERVERS" 与 "MCP-MARKET"）。
 */
export function findFencedBlocks(raw: string, prefix: string): FencedBlockMatch[] {
  const matches: FencedBlockMatch[] = []
  const lines = raw.split(/\r?\n/)
  const beginRe = new RegExp(`^\\s*#\\s*BEGIN\\s+${escapeRegex(prefix)}(?:\\s+(.*))?$`, 'i')
  const endRe = new RegExp(`^\\s*#\\s*END\\s+${escapeRegex(prefix)}(?:\\s+(.*))?$`, 'i')

  // 计算每行在 raw 中的起止字符偏移（保留原始换行符长度）
  const lineOffsets: { start: number; end: number }[] = []
  let cursor = 0
  for (let i = 0; i < lines.length; i++) {
    const start = cursor
    const end = start + lines[i].length
    lineOffsets.push({ start, end })
    cursor = end
    if (raw[cursor] === '\r') cursor++
    if (raw[cursor] === '\n') cursor++
  }

  let open: { tag: string; lineIdx: number } | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!open) {
      const bm = beginRe.exec(line)
      if (bm) {
        open = { tag: (bm[1] ?? '').trim(), lineIdx: i }
      }
    } else {
      const em = endRe.exec(line)
      if (em) {
        const endTag = (em[1] ?? '').trim()
        // 若两者均有子名称且一致，或任一未指定子名称，则闭合并记录
        if (!open.tag || !endTag || open.tag === endTag) {
          const innerLines = lines.slice(open.lineIdx + 1, i)
          matches.push({
            tag: open.tag || endTag,
            startOffset: lineOffsets[open.lineIdx].start,
            endOffset: lineOffsets[i].end,
            startLine: open.lineIdx + 1,
            endLine: i + 1,
            innerText: innerLines.join('\n')
          })
          open = null
        }
      }
    }
  }
  return matches
}

/**
 * 查找所有 Orca 托管块（包括 `# BEGIN ORCA MCP SERVERS` 及兼容 `# BEGIN ORCA ...` 形式）。
 */
export function findOrcaBlocks(raw: string): FencedBlockMatch[] {
  const primary = findFencedBlocks(raw, 'ORCA MCP SERVERS')
  const generic = findFencedBlocks(raw, 'ORCA')
  if (primary.length === 0) return generic
  if (generic.length === 0) return primary
  const seen = new Set(primary.map((b) => b.startOffset))
  const merged = [...primary]
  for (const b of generic) {
    if (!seen.has(b.startOffset)) {
      seen.add(b.startOffset)
      merged.push(b)
    }
  }
  return merged.sort((a, b) => a.startOffset - b.startOffset)
}

export function buildFenceName(serverName: string): string {
  return serverName.trim()
}

export function wrapMcpMarketFence(serverName: string, body: string, eol: EolKind): string {
  const normalizedBody = body.replace(/\r?\n/g, eol).replace(/(\r?\n)+$/, '')
  return `# BEGIN MCP-MARKET ${buildFenceName(serverName)}${eol}${normalizedBody}${eol}# END MCP-MARKET ${buildFenceName(serverName)}`
}

/**
 * 替换已有 `# BEGIN MCP-MARKET <name>` 块，或无损追加到文件末尾。
 * 严格保持原文件 EOL、末尾换行与既有空白行，以便卸载后能做到字节级还原。
 */
export function upsertMcpMarketFence(raw: string, serverName: string, body: string): string {
  const fmt = detectTextFormat(raw)
  const eol = raw.length === 0 ? '\n' : fmt.eol
  const wrapped = wrapMcpMarketFence(serverName, body, eol)

  const existing = findFencedBlocks(raw, 'MCP-MARKET').find((b) => b.tag === buildFenceName(serverName))
  if (existing) {
    return raw.slice(0, existing.startOffset) + wrapped + raw.slice(existing.endOffset)
  }

  if (raw.trim().length === 0 && raw.length === 0) {
    return wrapped + '\n'
  }
  if (raw.trim().length === 0) {
    return wrapped + (fmt.trailingNewline ? eol : '')
  }

  if (raw.endsWith(eol)) {
    return raw + eol + wrapped + eol
  }
  return raw + eol + eol + wrapped
}

/**
 * 仅移除 `# BEGIN MCP-MARKET <name> ... # END MCP-MARKET <name>` 围栏块与追加时引入的分隔空行，
 * 保证文件其余部分（注释、格式、其他配置）字节级不变。
 */
export function removeMcpMarketFence(raw: string, serverName: string): { updated: string; removed: boolean } {
  const target = findFencedBlocks(raw, 'MCP-MARKET').find((b) => b.tag === buildFenceName(serverName))
  if (!target) {
    return { updated: raw, removed: false }
  }

  const eol: EolKind = raw.includes('\r\n') ? '\r\n' : '\n'
  const before = raw.slice(0, target.startOffset)
  const after = raw.slice(target.endOffset)

  // 情况 1：块位于文件末尾
  if (after === '' || after === eol) {
    if (before === '') {
      return { updated: '', removed: true }
    }
    // 对应 upsert 时 raw.endsWith(eol): raw + eol + wrapped + eol
    if (after === eol && before.endsWith(eol + eol)) {
      return { updated: before.slice(0, -eol.length), removed: true }
    }
    // 对应 upsert 时 !raw.endsWith(eol): raw + eol + eol + wrapped
    if (after === '' && before.endsWith(eol + eol)) {
      return { updated: before.slice(0, -(eol.length * 2)), removed: true }
    }
    if (before.endsWith(eol)) {
      return { updated: before, removed: true }
    }
    return { updated: before + after, removed: true }
  }

  // 情况 2：块位于文件开头或中间，剥离块本身及其紧邻的单个分隔空行
  let nextBefore = before
  let nextAfter = after
  if (nextAfter.startsWith(eol + eol)) {
    nextAfter = nextAfter.slice(eol.length * 2)
  } else if (nextAfter.startsWith(eol)) {
    nextAfter = nextAfter.slice(eol.length)
  }
  if (nextBefore === '' && nextAfter.startsWith(eol)) {
    nextAfter = nextAfter.slice(eol.length)
  }
  return { updated: nextBefore + nextAfter, removed: true }
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
