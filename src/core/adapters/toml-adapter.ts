import { parse as parseToml, stringify as stringifyToml } from '../../vendor/smol-toml/index.js'
import type { AgentId, McpServerConfigSpec } from '../../protocol.ts'
import {
  atomicWriteFile,
  buildFenceName,
  detectTextFormat,
  findFencedBlocks,
  findOrcaBlocks,
  readFileIfExists,
  removeMcpMarketFence,
  upsertMcpMarketFence
} from '../atomic-fs.ts'
import type { AdapterReadResult, AdapterServerRecord, AdapterWriteOptions, AgentAdapter } from '../types.ts'
import { AGENT_DESCRIPTORS, isPlainObject, resolveAgentConfigPath, toStringArray, toStringRecord } from './base.ts'

/**
 * 解析 TOML 表头路径，例如：
 * - `mcp_servers.foo` -> ['mcp_servers', 'foo']
 * - `mcp_servers."com.notion/mcp".env` -> ['mcp_servers', 'com.notion/mcp', 'env']
 */
function parseTomlHeaderSegments(headerBody: string): string[] {
  const segments: string[] = []
  let i = 0
  const s = headerBody.trim()
  while (i < s.length) {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '.')) i++
    if (i >= s.length) break
    const ch = s[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      let val = ''
      while (i < s.length && s[i] !== quote) {
        if (s[i] === '\\' && quote === '"' && i + 1 < s.length) {
          i++
          val += s[i]
        } else {
          val += s[i]
        }
        i++
      }
      if (s[i] === quote) i++
      segments.push(val)
    } else {
      let val = ''
      while (i < s.length && s[i] !== '.' && s[i] !== ' ' && s[i] !== '\t') {
        val += s[i]
        i++
      }
      if (val) segments.push(val)
    }
  }
  return segments
}

/**
 * 引号感知的 TOML 表头行识别，支持 `[mcp_servers."name[1]"] # comment` 与 `[[array]]`。
 */
function matchTomlTableHeader(line: string): { isArray: boolean; body: string } | null {
  const trimmed = line.trimStart()
  if (!trimmed.startsWith('[')) return null
  const isArray = trimmed.startsWith('[[')
  const openLen = isArray ? 2 : 1
  let i = openLen
  let quote: '"' | "'" | null = null
  let closeIdx = -1

  while (i < trimmed.length) {
    const ch = trimmed[i]
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i++
      continue
    }
    if (ch === ']') {
      if (isArray) {
        if (trimmed[i + 1] === ']') {
          closeIdx = i
          break
        }
        return null
      }
      closeIdx = i
      break
    }
    i++
  }

  if (closeIdx === -1) return null
  const tail = trimmed.slice(closeIdx + openLen).trim()
  if (tail.length > 0 && !tail.startsWith('#')) return null
  return { isArray, body: trimmed.slice(openLen, closeIdx) }
}

function extractNamesInTomlBlocks(blocks: { innerText: string }[]): Set<string> {
  const names = new Set<string>()
  for (const block of blocks) {
    for (const line of block.innerText.split(/\r?\n/)) {
      const header = matchTomlTableHeader(line)
      if (!header || header.isArray) continue
      const segs = parseTomlHeaderSegments(header.body)
      if (segs[0] === 'mcp_servers' && segs[1]) {
        names.add(segs[1])
      }
    }
  }
  return names
}

const FENCE_MARKER_RE = /^\s*#\s*(?:BEGIN|END)\s+/i

/**
 * 按行精确移除 TOML 中属于 `[mcp_servers.<name>]` 及 `[mcp_servers.<name>.*]` 的节，
 * 用于 overwrite 手动条目或卸载未带围栏的条目时保护其余内容、注释以及紧随其后的围栏（如 # BEGIN ORCA MCP SERVERS）。
 */
function removeTomlServerSections(raw: string, serverName: string): { updated: string; removed: boolean } {
  const { eol, trailingNewline } = detectTextFormat(raw)
  const lines = raw.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  let removed = false
  let pendingComments: string[] = []
  let sawBlankWhileSkipping = false

  const flushDetachedComments = (): void => {
    if (pendingComments.length > 0) {
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('')
      }
      out.push(...pendingComments)
      pendingComments = []
    } else if (sawBlankWhileSkipping && out.length > 0 && out[out.length - 1] !== '') {
      out.push('')
    }
    sawBlankWhileSkipping = false
  }

  for (const line of lines) {
    const trimmed = line.trim()

    // 遇到任何 # BEGIN / # END 围栏标记时立即停止跳过，绝不吞掉 Orca 或其它 MCP-MARKET 围栏头
    if (skipping && FENCE_MARKER_RE.test(line)) {
      skipping = false
      flushDetachedComments()
      out.push(line)
      continue
    }

    const header = matchTomlTableHeader(line)
    if (header) {
      if (!header.isArray) {
        const segs = parseTomlHeaderSegments(header.body)
        if (segs[0] === 'mcp_servers' && segs[1] === serverName) {
          skipping = true
          removed = true
          pendingComments = []
          sawBlankWhileSkipping = false
          continue
        }
      }
      if (skipping) {
        skipping = false
        flushDetachedComments()
      }
      out.push(line)
      continue
    }

    if (skipping) {
      if (trimmed === '') {
        sawBlankWhileSkipping = true
        if (pendingComments.length > 0) {
          pendingComments.push(line)
        }
      } else if (trimmed.startsWith('#')) {
        if (sawBlankWhileSkipping) {
          pendingComments.push(line)
        }
      } else {
        // 被删除节内的键值行：丢弃之前暂存的空行与节内注释
        pendingComments = []
        sawBlankWhileSkipping = false
      }
      continue
    }

    out.push(line)
  }

  if (skipping && pendingComments.length > 0) {
    flushDetachedComments()
  }

  if (!removed) return { updated: raw, removed: false }
  // 去掉首尾多余空行，保持原末尾换行风格
  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop()
  }
  while (out.length > 0 && out[0] === '') {
    out.shift()
  }
  const joined = out.join(eol)
  return {
    updated: joined.length > 0 ? joined + (trailingNewline ? eol : '') : '',
    removed: true
  }
}

function serializeTomlServerBlock(serverName: string, spec: McpServerConfigSpec): string {
  const entry: Record<string, unknown> = {}
  if (spec.transport === 'stdio') {
    entry.command = spec.command ?? ''
    if (spec.args && spec.args.length > 0) {
      entry.args = spec.args
    }
    if (spec.env && Object.keys(spec.env).length > 0) {
      entry.env = spec.env
    }
  } else {
    entry.url = spec.url ?? ''
    if (spec.transport === 'sse') {
      entry.transport = 'sse'
    }
    if (spec.headers && Object.keys(spec.headers).length > 0) {
      entry.http_headers = spec.headers
    }
  }

  return stringifyToml({ mcp_servers: { [serverName]: entry } }).trimEnd()
}

function parseTomlServerEntry(entry: Record<string, unknown>): McpServerConfigSpec | null {
  if (typeof entry.url === 'string' && entry.url.length > 0) {
    const headers = toStringRecord(entry.http_headers ?? entry.headers) ?? {}
    if (typeof entry.bearer_token_env_var === 'string' && entry.bearer_token_env_var && !headers.Authorization) {
      headers.Authorization = `Bearer \${${entry.bearer_token_env_var}}`
    }
    const transport = entry.transport === 'sse' || entry.type === 'sse' ? 'sse' : 'http'
    return {
      transport,
      url: entry.url,
      ...(Object.keys(headers).length > 0 ? { headers } : {})
    }
  }

  if (typeof entry.command === 'string' && entry.command.length > 0) {
    const args = toStringArray(entry.args)
    const env = toStringRecord(entry.env)
    return {
      transport: 'stdio',
      command: entry.command,
      ...(args ? { args } : {}),
      ...(env ? { env } : {})
    }
  }

  return null
}

export class TomlMcpAdapter implements AgentAdapter {
  readonly agentId: 'codex' | 'grok'
  readonly displayName: string
  readonly format = 'toml' as const

  constructor(agentId: 'codex' | 'grok') {
    this.agentId = agentId
    this.displayName = AGENT_DESCRIPTORS[agentId].displayName
  }

  resolveConfigPath(homeDir: string, pathOverrides?: Partial<Record<AgentId, string>>): string {
    return resolveAgentConfigPath(this.agentId, homeDir, pathOverrides)
  }

  async read(configPath: string): Promise<AdapterReadResult> {
    const { exists, content } = await readFileIfExists(configPath)
    if (!exists || content.trim() === '') {
      return { exists, configPath, records: [] }
    }

    let parsed: Record<string, unknown>
    try {
      parsed = parseToml(content) as Record<string, unknown>
    } catch (err) {
      return {
        exists: true,
        configPath,
        records: [],
        parseError: `TOML 解析失败: ${(err as Error).message}`
      }
    }

    const orcaNames = extractNamesInTomlBlocks(findOrcaBlocks(content))
    const marketNames = extractNamesInTomlBlocks(findFencedBlocks(content, 'MCP-MARKET'))

    const mcpServers = parsed.mcp_servers
    if (!isPlainObject(mcpServers)) {
      return { exists: true, configPath, records: [] }
    }

    const records: AdapterServerRecord[] = []
    for (const [name, rawEntry] of Object.entries(mcpServers)) {
      if (!isPlainObject(rawEntry)) continue
      const spec = parseTomlServerEntry(rawEntry)
      if (!spec) continue
      records.push({
        name,
        spec,
        orcaManaged: orcaNames.has(name),
        mcpMarketFenced: marketNames.has(name),
        disabled: rawEntry.enabled === false
      })
    }

    return { exists: true, configPath, records }
  }

  async upsert(
    configPath: string,
    serverName: string,
    spec: McpServerConfigSpec,
    options?: AdapterWriteOptions
  ): Promise<{ originalId?: string }> {
    const { exists, content } = await readFileIfExists(configPath)
    const orcaNames = extractNamesInTomlBlocks(findOrcaBlocks(content))
    if (orcaNames.has(serverName)) {
      throw new Error(`条目 "${serverName}" 属于 Orca 托管配置，禁止修改`)
    }

    let working = content
    const fenceTag = buildFenceName(serverName)
    const hasMarketFence = findFencedBlocks(working, 'MCP-MARKET').some((b) => b.tag === fenceTag)
    if (options?.replaceExisting && !hasMarketFence) {
      working = removeTomlServerSections(working, serverName).updated
    }

    const body = serializeTomlServerBlock(serverName, spec)
    const next = upsertMcpMarketFence(working, serverName, body)

    if (next.trim() !== '') {
      try {
        parseToml(next)
      } catch (err) {
        throw new Error(`写入前 TOML 自检失败，已中止写入以保护原文件: ${(err as Error).message}`)
      }
    }

    await atomicWriteFile(configPath, next, {
      existedBefore: exists,
      previousContent: content
    })
    return {}
  }

  async remove(configPath: string, serverName: string): Promise<boolean> {
    const { exists, content } = await readFileIfExists(configPath)
    if (!exists || content.trim() === '') return false

    const orcaNames = extractNamesInTomlBlocks(findOrcaBlocks(content))
    if (orcaNames.has(serverName)) {
      throw new Error(`条目 "${serverName}" 属于 Orca 托管配置，禁止卸载`)
    }

    const fenceResult = removeMcpMarketFence(content, serverName)
    let next = fenceResult.updated
    let removed = fenceResult.removed

    if (!removed) {
      const secResult = removeTomlServerSections(content, serverName)
      next = secResult.updated
      removed = secResult.removed
    }

    if (!removed) return false

    if (next.trim() !== '') {
      try {
        parseToml(next)
      } catch (err) {
        throw new Error(`卸载前 TOML 自检失败，已中止写入以保护原文件: ${(err as Error).message}`)
      }
    }

    await atomicWriteFile(configPath, next, {
      existedBefore: exists,
      previousContent: content
    })
    return true
  }
}
