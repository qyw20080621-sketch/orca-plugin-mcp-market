import {
  isMap,
  isSeq,
  parseDocument,
  stringify as stringifyYaml,
  type CollectionTag,
  type ParsedNode,
  type ScalarTag,
  type YAMLMap
} from '../../vendor/yaml/index.js'
import type { AgentId, McpServerConfigSpec } from '../../protocol.ts'
import {
  atomicWriteFile,
  detectTextFormat,
  findFencedBlocks,
  findOrcaBlocks,
  readFileIfExists,
  removeMcpMarketFence,
  upsertMcpMarketFence
} from '../atomic-fs.ts'
import type { AdapterReadResult, AdapterServerRecord, AdapterWriteOptions, AgentAdapter } from '../types.ts'
import { AGENT_DESCRIPTORS, resolveAgentConfigPath, toStringArray, toStringRecord } from './base.ts'

const DSH_MCP_CLIENT_NAME = '@deepseek-ai/dsh-mcp-client'

/** 容忍 cordis.patch.yml 中可能出现的 !!js/* 扩展标签，避免只读解析或追加写入时报错 */
const JS_TOLERANT_TAGS: (ScalarTag | CollectionTag)[] = [
  { tag: 'tag:yaml.org,2002:js/function', resolve: (str: string) => str },
  { tag: 'tag:yaml.org,2002:js/regexp', resolve: (str: string) => str },
  { tag: 'tag:yaml.org,2002:js/undefined', resolve: () => undefined }
]

interface ParsedDshItem {
  serverName: string
  originalId?: string
  spec: McpServerConfigSpec
  disabled: boolean
  orcaManaged: boolean
  mcpMarketFenced: boolean
  /** 节点本身及所属父 insert 块（若为唯一子项可整体移除）在原文中的字符范围 */
  itemRange: [number, number] | null
  parentInsertRange: [number, number] | null
  siblingCountInInsert: number
}

function sanitizeDshId(serverName: string): string {
  const slug = serverName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'server'
}

function offsetToLine(raw: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < raw.length; i++) {
    if (raw[i] === '\n') line++
  }
  return line
}

function mapToPlainObject(node: YAMLMap): Record<string, unknown> {
  return node.toJSON() as Record<string, unknown>
}

function parseDshConfigObject(rawConfig: Record<string, unknown>): McpServerConfigSpec | null {
  const url = typeof rawConfig.url === 'string' && rawConfig.url.length > 0 ? rawConfig.url : undefined
  const command =
    typeof rawConfig.command === 'string' && rawConfig.command.length > 0 ? rawConfig.command : undefined

  if (rawConfig.transport === 'http' || rawConfig.transport === 'sse' || (!command && url)) {
    if (!url) return null
    const headers = toStringRecord(rawConfig.headers)
    return {
      transport: rawConfig.transport === 'sse' ? 'sse' : 'http',
      url,
      ...(headers ? { headers } : {})
    }
  }

  if (command) {
    const args = toStringArray(rawConfig.args)
    const env = toStringRecord(rawConfig.env)
    return {
      transport: 'stdio',
      command,
      ...(args ? { args } : {}),
      ...(env ? { env } : {})
    }
  }

  return null
}

function parseDshItems(raw: string): { items: ParsedDshItem[]; parseError?: string } {
  const doc = parseDocument(raw, { customTags: JS_TOLERANT_TAGS })
  if (doc.errors.length > 0) {
    return {
      items: [],
      parseError: `YAML 解析失败: ${doc.errors[0].message}`
    }
  }

  if (!doc.contents) {
    return { items: [] }
  }
  if (!isSeq(doc.contents)) {
    return {
      items: [],
      parseError: 'cordis.patch.yml 根节点必须是 YAML 序列 (array)'
    }
  }

  const orcaBlocks = findOrcaBlocks(raw)
  const marketBlocks = findFencedBlocks(raw, 'MCP-MARKET')
  const items: ParsedDshItem[] = []

  const inspectClientMap = (
    node: YAMLMap,
    parentInsertNode: ParsedNode | null,
    siblingCountInInsert: number
  ): void => {
    const obj = mapToPlainObject(node)
    if (obj.name !== DSH_MCP_CLIENT_NAME) return
    const config = obj.config
    if (!config || typeof config !== 'object' || Array.isArray(config)) return
    const cfgObj = config as Record<string, unknown>
    const serverName =
      typeof cfgObj.serverName === 'string' && cfgObj.serverName.trim()
        ? cfgObj.serverName.trim()
        : typeof obj.id === 'string'
          ? obj.id
          : ''
    if (!serverName) return

    const spec = parseDshConfigObject(cfgObj)
    if (!spec) return

    const startOffset = node.range ? node.range[0] : 0
    const line = offsetToLine(raw, startOffset)
    const orcaManaged =
      orcaBlocks.some((b) => line >= b.startLine && line <= b.endLine) ||
      obj.managedBy === 'orca' ||
      obj._orcaManaged === true ||
      cfgObj.managedBy === 'orca' ||
      cfgObj._orcaManaged === true
    const mcpMarketFenced = marketBlocks.some(
      (b) => b.tag === serverName && line >= b.startLine && line <= b.endLine
    )

    items.push({
      serverName,
      originalId: typeof obj.id === 'string' ? obj.id : undefined,
      spec,
      disabled: obj.disabled === true,
      orcaManaged,
      mcpMarketFenced,
      itemRange: node.range ? [node.range[0], node.range[2]] : null,
      parentInsertRange:
        parentInsertNode && parentInsertNode.range
          ? [parentInsertNode.range[0], parentInsertNode.range[2]]
          : null,
      siblingCountInInsert
    })
  }

  for (const topItem of doc.contents.items) {
    if (!isMap(topItem)) continue
    const insertVal = topItem.get('insert', true)
    if (isSeq(insertVal)) {
      const count = insertVal.items.length
      for (const sub of insertVal.items) {
        if (isMap(sub)) {
          inspectClientMap(sub, topItem as ParsedNode, count)
        }
      }
    } else {
      inspectClientMap(topItem, null, 0)
    }
  }

  return { items }
}

/**
 * 在不动其余任何节点的前提下，按行范围移除单个未带围栏的 DSH 列表条目。
 * 注意：yaml 库的 node.range[2] 通常已包含末尾的换行符，需避免吞掉下一兄弟节点的行。
 */
function spliceOutYamlRange(raw: string, range: [number, number]): string {
  const { eol, trailingNewline } = detectTextFormat(raw)
  let lineStart = raw.lastIndexOf('\n', Math.max(0, range[0] - 1))
  lineStart = lineStart === -1 ? 0 : lineStart + 1

  let lineEnd: number
  if (range[1] > lineStart && raw[range[1] - 1] === '\n') {
    lineEnd = range[1]
  } else {
    const nl = raw.indexOf('\n', range[1])
    lineEnd = nl === -1 ? raw.length : nl + 1
  }

  const next = raw.slice(0, lineStart) + raw.slice(lineEnd)
  if (next.trim() === '') return ''
  if (trailingNewline && !next.endsWith('\n')) return next + eol
  return next
}

function serializeDshInsertBlock(
  entryId: string,
  serverName: string,
  spec: McpServerConfigSpec
): string {
  const config: Record<string, unknown> = {
    serverName,
    transport: spec.transport
  }
  if (spec.transport === 'stdio') {
    config.command = spec.command ?? ''
    if (spec.args && spec.args.length > 0) config.args = spec.args
    if (spec.env && Object.keys(spec.env).length > 0) config.env = spec.env
  } else {
    config.url = spec.url ?? ''
    if (spec.headers && Object.keys(spec.headers).length > 0) config.headers = spec.headers
  }

  const block = [
    {
      insert: [
        {
          id: entryId,
          name: DSH_MCP_CLIENT_NAME,
          disabled: false,
          config
        }
      ]
    }
  ]

  return stringifyYaml(block, { indent: 2 }).trimEnd()
}

export class DshMcpAdapter implements AgentAdapter {
  readonly agentId = 'dsh' as const
  readonly displayName = AGENT_DESCRIPTORS.dsh.displayName
  readonly format = 'yaml' as const

  resolveConfigPath(homeDir: string, pathOverrides?: Partial<Record<AgentId, string>>): string {
    return resolveAgentConfigPath('dsh', homeDir, pathOverrides)
  }

  async read(configPath: string): Promise<AdapterReadResult> {
    const { exists, content } = await readFileIfExists(configPath)
    if (!exists || content.trim() === '') {
      return { exists, configPath, records: [] }
    }

    const { items, parseError } = parseDshItems(content)
    if (parseError) {
      return { exists: true, configPath, records: [], parseError }
    }

    const records: AdapterServerRecord[] = items.map((item) => ({
      name: item.serverName,
      spec: item.spec,
      orcaManaged: item.orcaManaged,
      mcpMarketFenced: item.mcpMarketFenced,
      ...(item.originalId ? { originalId: item.originalId } : {}),
      ...(item.disabled ? { disabled: true } : {})
    }))

    return { exists: true, configPath, records }
  }

  async upsert(
    configPath: string,
    serverName: string,
    spec: McpServerConfigSpec,
    options?: AdapterWriteOptions
  ): Promise<{ originalId?: string }> {
    const { exists, content } = await readFileIfExists(configPath)
    let working = content
    let preservedId = options?.originalId

    if (exists && working.trim() !== '') {
      const { items, parseError } = parseDshItems(working)
      if (parseError) {
        throw new Error(parseError)
      }
      if (items.some((i) => i.serverName === serverName && i.orcaManaged)) {
        throw new Error(`条目 "${serverName}" 属于 Orca 托管配置，禁止修改`)
      }
      const existing = items.find((i) => i.serverName === serverName)
      if (existing && !preservedId && existing.originalId) {
        preservedId = existing.originalId
      }
      if (options?.replaceExisting && existing && !existing.mcpMarketFenced) {
        const rangeToRemove =
          existing.siblingCountInInsert <= 1 && existing.parentInsertRange
            ? existing.parentInsertRange
            : existing.itemRange
        if (rangeToRemove) {
          working = spliceOutYamlRange(working, rangeToRemove)
        }
      }
    }

    const entryId = preservedId || `mcp-market-${sanitizeDshId(serverName)}`
    const yamlBody = serializeDshInsertBlock(entryId, serverName, spec)
    const next = upsertMcpMarketFence(working, serverName, yamlBody)

    if (next.trim() !== '') {
      const verify = parseDshItems(next)
      if (verify.parseError) {
        throw new Error(`写入前 YAML 自检失败，已中止写入以保护原文件: ${verify.parseError}`)
      }
    }

    await atomicWriteFile(configPath, next, {
      existedBefore: exists,
      previousContent: content
    })
    return { originalId: entryId }
  }

  async remove(configPath: string, serverName: string): Promise<boolean> {
    const { exists, content } = await readFileIfExists(configPath)
    if (!exists || content.trim() === '') return false

    const { items, parseError } = parseDshItems(content)
    if (parseError) {
      throw new Error(parseError)
    }

    if (items.some((i) => i.serverName === serverName && i.orcaManaged)) {
      throw new Error(`条目 "${serverName}" 属于 Orca 托管配置，禁止卸载`)
    }
    const existing = items.find((i) => i.serverName === serverName)

    const fenceResult = removeMcpMarketFence(content, serverName)
    if (fenceResult.removed) {
      if (fenceResult.updated.trim() !== '') {
        const verify = parseDshItems(fenceResult.updated)
        if (verify.parseError) {
          throw new Error(`卸载前 YAML 自检失败，已中止写入以保护原文件: ${verify.parseError}`)
        }
      }
      await atomicWriteFile(configPath, fenceResult.updated, {
        existedBefore: exists,
        previousContent: content
      })
      return true
    }

    if (!existing) return false

    const rangeToRemove =
      existing.siblingCountInInsert <= 1 && existing.parentInsertRange
        ? existing.parentInsertRange
        : existing.itemRange
    if (!rangeToRemove) return false

    const next = spliceOutYamlRange(content, rangeToRemove)
    if (next.trim() !== '') {
      const verify = parseDshItems(next)
      if (verify.parseError) {
        throw new Error(`卸载前 YAML 自检失败，已中止写入以保护原文件: ${verify.parseError}`)
      }
    }
    await atomicWriteFile(configPath, next, {
      existedBefore: exists,
      previousContent: content
    })
    return true
  }
}
