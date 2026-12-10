import type { AgentId, McpServerConfigSpec } from '../../protocol.ts'
import { atomicWriteFile, detectJsonStyle, readFileIfExists } from '../atomic-fs.ts'
import type { AdapterReadResult, AdapterServerRecord, AgentAdapter } from '../types.ts'
import { AGENT_DESCRIPTORS, isPlainObject, resolveAgentConfigPath, toStringArray, toStringRecord } from './base.ts'

export type JsonAgentId = 'cursor' | 'opencode' | 'codebuddy' | 'copilot' | 'antigravity'

interface JsonDialect {
  containerKey: 'mcpServers' | 'mcp'
  toNative(spec: McpServerConfigSpec): Record<string, unknown>
  fromNative(entry: Record<string, unknown>): {
    spec: McpServerConfigSpec | null
    orcaManaged: boolean
    disabled?: boolean
  }
}

function isEntryOrcaManaged(entry: Record<string, unknown>): boolean {
  return entry.managedBy === 'orca' || entry._orcaManaged === true
}

function parseStandardMcpServersEntry(entry: Record<string, unknown>): McpServerConfigSpec | null {
  const url =
    typeof entry.url === 'string' && entry.url.length > 0
      ? entry.url
      : typeof entry.serverUrl === 'string' && entry.serverUrl.length > 0
        ? entry.serverUrl
        : undefined
  if (url) {
    const transport = entry.type === 'sse' || entry.transport === 'sse' ? 'sse' : 'http'
    const headers = toStringRecord(entry.headers)
    return {
      transport,
      url,
      ...(headers ? { headers } : {})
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

const JSON_DIALECTS: Record<JsonAgentId, JsonDialect> = {
  cursor: {
    containerKey: 'mcpServers',
    toNative(spec) {
      if (spec.transport === 'stdio') {
        return {
          command: spec.command ?? '',
          ...(spec.args && spec.args.length > 0 ? { args: spec.args } : {}),
          ...(spec.env && Object.keys(spec.env).length > 0 ? { env: spec.env } : {})
        }
      }
      return {
        url: spec.url ?? '',
        ...(spec.transport === 'sse' ? { type: 'sse' } : {}),
        ...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {})
      }
    },
    fromNative(entry) {
      return {
        spec: parseStandardMcpServersEntry(entry),
        orcaManaged: isEntryOrcaManaged(entry),
        disabled: entry.disabled === true
      }
    }
  },

  opencode: {
    containerKey: 'mcp',
    toNative(spec) {
      if (spec.transport === 'stdio') {
        return {
          type: 'local',
          command: [spec.command ?? '', ...(spec.args ?? [])],
          ...(spec.env && Object.keys(spec.env).length > 0 ? { environment: spec.env } : {}),
          enabled: true
        }
      }
      return {
        type: 'remote',
        url: spec.url ?? '',
        ...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {}),
        enabled: true
      }
    },
    fromNative(entry) {
      const disabled = entry.enabled === false
      const orcaManaged = isEntryOrcaManaged(entry)
      if (entry.type === 'remote' || (typeof entry.url === 'string' && !Array.isArray(entry.command))) {
        const url = typeof entry.url === 'string' ? entry.url : ''
        if (!url) return { spec: null, orcaManaged, disabled }
        const headers = toStringRecord(entry.headers)
        return {
          spec: {
            transport: 'http',
            url,
            ...(headers ? { headers } : {})
          },
          orcaManaged,
          disabled
        }
      }
      if (Array.isArray(entry.command) && entry.command.length > 0) {
        const parts = entry.command.map((x) => (typeof x === 'string' ? x : String(x)))
        const [command, ...rest] = parts
        const env = toStringRecord(entry.environment ?? entry.env)
        return {
          spec: {
            transport: 'stdio',
            command,
            ...(rest.length > 0 ? { args: rest } : {}),
            ...(env ? { env } : {})
          },
          orcaManaged,
          disabled
        }
      }
      return { spec: parseStandardMcpServersEntry(entry), orcaManaged, disabled }
    }
  },

  codebuddy: {
    containerKey: 'mcpServers',
    toNative(spec) {
      if (spec.transport === 'stdio') {
        return {
          type: 'stdio',
          command: spec.command ?? '',
          ...(spec.args && spec.args.length > 0 ? { args: spec.args } : {}),
          ...(spec.env && Object.keys(spec.env).length > 0 ? { env: spec.env } : {})
        }
      }
      return {
        type: spec.transport,
        url: spec.url ?? '',
        ...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {})
      }
    },
    fromNative(entry) {
      return {
        spec: parseStandardMcpServersEntry(entry),
        orcaManaged: isEntryOrcaManaged(entry),
        disabled: entry.disabled === true
      }
    }
  },

  copilot: {
    containerKey: 'mcpServers',
    toNative(spec) {
      if (spec.transport === 'stdio') {
        return {
          type: 'local',
          command: spec.command ?? '',
          ...(spec.args && spec.args.length > 0 ? { args: spec.args } : {}),
          ...(spec.env && Object.keys(spec.env).length > 0 ? { env: spec.env } : {}),
          tools: ['*']
        }
      }
      return {
        type: spec.transport,
        url: spec.url ?? '',
        ...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {}),
        tools: ['*']
      }
    },
    fromNative(entry) {
      return {
        spec: parseStandardMcpServersEntry(entry),
        orcaManaged: isEntryOrcaManaged(entry),
        disabled: entry.disabled === true
      }
    }
  },

  antigravity: {
    containerKey: 'mcpServers',
    toNative(spec) {
      if (spec.transport === 'stdio') {
        return {
          command: spec.command ?? '',
          ...(spec.args && spec.args.length > 0 ? { args: spec.args } : {}),
          ...(spec.env && Object.keys(spec.env).length > 0 ? { env: spec.env } : {})
        }
      }
      return {
        url: spec.url ?? '',
        ...(spec.transport === 'sse' ? { type: 'sse' } : {}),
        ...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {})
      }
    },
    fromNative(entry) {
      return {
        spec: parseStandardMcpServersEntry(entry),
        orcaManaged: isEntryOrcaManaged(entry),
        disabled: entry.disabled === true
      }
    }
  }
}

export class JsonMcpAdapter implements AgentAdapter {
  readonly agentId: JsonAgentId
  readonly displayName: string
  readonly format = 'json' as const
  private readonly dialect: JsonDialect

  constructor(agentId: JsonAgentId) {
    this.agentId = agentId
    this.displayName = AGENT_DESCRIPTORS[agentId].displayName
    this.dialect = JSON_DIALECTS[agentId]
  }

  resolveConfigPath(homeDir: string, pathOverrides?: Partial<Record<AgentId, string>>): string {
    return resolveAgentConfigPath(this.agentId, homeDir, pathOverrides)
  }

  async read(configPath: string): Promise<AdapterReadResult> {
    const { exists, content } = await readFileIfExists(configPath)
    // 注意：Antigravity 等配置在机器上可能以 0 字节文件存在，空/纯空白内容按 {} 处理
    if (!exists || content.trim() === '') {
      return { exists, configPath, records: [] }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(content)
    } catch (err) {
      return {
        exists: true,
        configPath,
        records: [],
        parseError: `JSON 解析失败: ${(err as Error).message}`
      }
    }

    if (!isPlainObject(parsed)) {
      return {
        exists: true,
        configPath,
        records: [],
        parseError: 'JSON 根节点不是对象'
      }
    }

    const container = parsed[this.dialect.containerKey]
    if (!isPlainObject(container)) {
      return { exists: true, configPath, records: [] }
    }

    const records: AdapterServerRecord[] = []
    for (const [name, rawEntry] of Object.entries(container)) {
      if (!isPlainObject(rawEntry)) continue
      const mapped = this.dialect.fromNative(rawEntry)
      if (!mapped.spec) continue
      records.push({
        name,
        spec: mapped.spec,
        orcaManaged: mapped.orcaManaged,
        mcpMarketFenced: false,
        ...(mapped.disabled ? { disabled: true } : {})
      })
    }

    return { exists: true, configPath, records }
  }

  async upsert(
    configPath: string,
    serverName: string,
    spec: McpServerConfigSpec
  ): Promise<{ originalId?: string }> {
    const { exists, content } = await readFileIfExists(configPath)
    const style =
      exists && content.trim() !== ''
        ? detectJsonStyle(content)
        : { indent: 2 as const, eol: '\n' as const, trailingNewline: true }

    let root: Record<string, unknown> = {}
    if (exists && content.trim() !== '') {
      const parsed = JSON.parse(content)
      if (!isPlainObject(parsed)) {
        throw new Error(`配置文件 "${configPath}" 根节点不是 JSON 对象`)
      }
      root = parsed
    }

    const existingContainer = root[this.dialect.containerKey]
    if (existingContainer !== undefined && !isPlainObject(existingContainer)) {
      throw new Error(`配置字段 "${this.dialect.containerKey}" 不是对象`)
    }

    const container: Record<string, unknown> = isPlainObject(existingContainer)
      ? { ...existingContainer }
      : {}

    const prevEntry = Object.prototype.hasOwnProperty.call(container, serverName)
      ? container[serverName]
      : undefined
    if (isPlainObject(prevEntry) && isEntryOrcaManaged(prevEntry)) {
      throw new Error(`条目 "${serverName}" 属于 Orca 托管配置，禁止修改`)
    }

    container[serverName] = this.dialect.toNative(spec)
    root[this.dialect.containerKey] = container

    let serialized = JSON.stringify(root, null, style.indent)
    if (style.eol === '\r\n') {
      serialized = serialized.replace(/\n/g, '\r\n')
    }
    if (style.trailingNewline) {
      serialized += style.eol
    }

    await atomicWriteFile(configPath, serialized, {
      existedBefore: exists,
      previousContent: content
    })
    return {}
  }

  async remove(configPath: string, serverName: string): Promise<boolean> {
    const { exists, content } = await readFileIfExists(configPath)
    if (!exists || content.trim() === '') return false

    const style = detectJsonStyle(content)
    const root = JSON.parse(content)
    if (!isPlainObject(root)) return false

    const container = root[this.dialect.containerKey]
    if (!isPlainObject(container) || !Object.prototype.hasOwnProperty.call(container, serverName)) {
      return false
    }

    const prevEntry = container[serverName]
    if (isPlainObject(prevEntry) && isEntryOrcaManaged(prevEntry)) {
      throw new Error(`条目 "${serverName}" 属于 Orca 托管配置，禁止卸载`)
    }

    delete container[serverName]
    if (Object.keys(container).length === 0) {
      delete root[this.dialect.containerKey]
    }

    let serialized = JSON.stringify(root, null, style.indent)
    if (style.eol === '\r\n') {
      serialized = serialized.replace(/\n/g, '\r\n')
    }
    if (style.trailingNewline) {
      serialized += style.eol
    }

    await atomicWriteFile(configPath, serialized, {
      existedBefore: exists,
      previousContent: content
    })
    return true
  }
}
