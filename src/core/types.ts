import type { JsonValue } from 'orca/host'
import type {
  AgentId,
  ConfigFormat,
  McpSecretFieldMode,
  McpServerConfigSpec,
  OwnershipKind,
  RegistrySource
} from '../protocol.ts'

/** 轻量可注入存储接口，兼容 Orca StorageApi 与单元测试内存存储 */
export interface StorageLike {
  get(key: string): Promise<JsonValue | null>
  set(key: string, value: JsonValue): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

/** 适配器扫描到的一条原始服务器记录 */
export interface AdapterServerRecord {
  name: string
  spec: McpServerConfigSpec
  /** 是否位于 # BEGIN ORCA MCP SERVERS ... # END ORCA MCP SERVERS 或 Orca 托管块内 */
  orcaManaged: boolean
  /** 是否位于 # BEGIN MCP-MARKET ... # END MCP-MARKET 围栏内 */
  mcpMarketFenced: boolean
  /** DSH 等配置中的原始条目 id */
  originalId?: string
  disabled?: boolean
}

export interface AdapterReadResult {
  exists: boolean
  configPath: string
  records: AdapterServerRecord[]
  parseError?: string
}

export interface AdapterWriteOptions {
  /** 更新/覆写时保留的原始 id（如 DSH patch item id） */
  originalId?: string
  /** 是否已存在需替换的条目（用于覆写旧的手动条目或更新已有托管条目） */
  replaceExisting?: boolean
}

export interface AgentAdapter {
  readonly agentId: AgentId
  readonly displayName: string
  readonly format: ConfigFormat
  resolveConfigPath(homeDir: string, pathOverrides?: Partial<Record<AgentId, string>>): string
  read(configPath: string): Promise<AdapterReadResult>
  upsert(configPath: string, serverName: string, spec: McpServerConfigSpec, options?: AdapterWriteOptions): Promise<{ originalId?: string }>
  remove(configPath: string, serverName: string, options?: { originalId?: string }): Promise<boolean>
}

/** 台账记录：严格不存储任何明文密钥 */
export interface LedgerEntry {
  agentId: AgentId
  serverName: string
  hashSalt: string
  /** sha256(hashSalt + ':' + canonicalizeConfig(installedSpec))，用于检测配置是否被外部改动 */
  configHash: string
  /** sha256(canonicalizeConfig(redactedConfig))，用于检查远端更新对比 */
  redactedHash: string
  /** 已脱敏的规范配置快照 */
  redactedConfig: McpServerConfigSpec
  /** 敏感字段元信息（仅记录键名与模式，不含任何明文） */
  secretFields: {
    target: 'env' | 'header'
    key: string
    mode: McpSecretFieldMode
  }[]
  source: RegistrySource
  sourceId: string
  version: string | null
  installedAt: number
  updatedAt: number
  targetPath: string
  originalId?: string
  managedBlock: boolean
}

export interface ResolvedOwnership {
  ownership: OwnershipKind
  ledgerEntry?: LedgerEntry
}

export type FetchLike = typeof fetch
