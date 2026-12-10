import type { JsonValue } from 'orca/host'
import { AGENT_IDS, type AgentId, type McpServerConfigSpec, type OwnershipKind, type PluginSettings, type RegistrySource } from '../protocol.ts'
import {
  computeRedactedHash,
  computeSaltedConfigHash,
  generateHashSalt,
  redactConfigSpec,
  type SecretFieldMeta
} from './secrets.ts'
import type { AdapterServerRecord, LedgerEntry, StorageLike } from './types.ts'

const LEDGER_STORAGE_KEY = 'mcp-market:ledger:v1'
const SETTINGS_STORAGE_KEY = 'mcp-market:settings:v1'

export const DEFAULT_PLUGIN_SETTINGS: PluginSettings = {
  enableOfficialRegistry: true,
  enableSmithery: true,
  defaultSort: 'relevance',
  defaultConflictPolicy: 'skip',
  defaultTargetAgents: ['codex', 'cursor', 'opencode']
}

export function ledgerKey(agentId: AgentId, serverName: string): string {
  return `${agentId}::${serverName}`
}

export function createMemoryStorage(initial: Record<string, JsonValue> = {}): StorageLike {
  const map = new Map<string, JsonValue>(Object.entries(initial))
  return {
    async get(key) {
      return map.has(key) ? (structuredClone(map.get(key)) as JsonValue) : null
    },
    async set(key, value) {
      map.set(key, structuredClone(value))
    },
    async delete(key) {
      map.delete(key)
    },
    async keys() {
      return [...map.keys()]
    }
  }
}

export class LedgerStore {
  private readonly storage: StorageLike

  constructor(storage: StorageLike) {
    this.storage = storage
  }

  async loadAll(): Promise<Record<string, LedgerEntry>> {
    const raw = await this.storage.get(LEDGER_STORAGE_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {}
    }
    return raw as unknown as Record<string, LedgerEntry>
  }

  async saveAll(entries: Record<string, LedgerEntry>): Promise<void> {
    await this.storage.set(LEDGER_STORAGE_KEY, entries as unknown as JsonValue)
  }

  async get(agentId: AgentId, serverName: string): Promise<LedgerEntry | undefined> {
    const all = await this.loadAll()
    return all[ledgerKey(agentId, serverName)]
  }

  async put(entry: LedgerEntry): Promise<void> {
    const all = await this.loadAll()
    all[ledgerKey(entry.agentId, entry.serverName)] = entry
    await this.saveAll(all)
  }

  async remove(agentId: AgentId, serverName: string): Promise<boolean> {
    const all = await this.loadAll()
    const key = ledgerKey(agentId, serverName)
    if (!(key in all)) return false
    delete all[key]
    await this.saveAll(all)
    return true
  }

  async listByAgent(agentId: AgentId): Promise<LedgerEntry[]> {
    const all = await this.loadAll()
    return Object.values(all).filter((e) => e.agentId === agentId)
  }

  async getSettings(): Promise<PluginSettings> {
    const raw = await this.storage.get(SETTINGS_STORAGE_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...DEFAULT_PLUGIN_SETTINGS, defaultTargetAgents: [...DEFAULT_PLUGIN_SETTINGS.defaultTargetAgents] }
    }
    const obj = raw as Record<string, unknown>
    const targets = Array.isArray(obj.defaultTargetAgents)
      ? obj.defaultTargetAgents.filter((a): a is AgentId => typeof a === 'string' && (AGENT_IDS as readonly string[]).includes(a))
      : DEFAULT_PLUGIN_SETTINGS.defaultTargetAgents
    return {
      enableOfficialRegistry:
        typeof obj.enableOfficialRegistry === 'boolean'
          ? obj.enableOfficialRegistry
          : DEFAULT_PLUGIN_SETTINGS.enableOfficialRegistry,
      enableSmithery:
        typeof obj.enableSmithery === 'boolean'
          ? obj.enableSmithery
          : DEFAULT_PLUGIN_SETTINGS.enableSmithery,
      defaultSort:
        obj.defaultSort === 'relevance' ||
        obj.defaultSort === 'popular' ||
        obj.defaultSort === 'updated' ||
        obj.defaultSort === 'name'
          ? obj.defaultSort
          : DEFAULT_PLUGIN_SETTINGS.defaultSort,
      defaultConflictPolicy:
        obj.defaultConflictPolicy === 'skip' ||
        obj.defaultConflictPolicy === 'rename' ||
        obj.defaultConflictPolicy === 'overwrite'
          ? obj.defaultConflictPolicy
          : DEFAULT_PLUGIN_SETTINGS.defaultConflictPolicy,
      defaultTargetAgents: targets
    }
  }

  async updateSettings(patch: Partial<PluginSettings>): Promise<PluginSettings> {
    const current = await this.getSettings()
    const next: PluginSettings = {
      ...current,
      ...patch,
      defaultTargetAgents: patch.defaultTargetAgents
        ? patch.defaultTargetAgents.filter((a) => (AGENT_IDS as readonly string[]).includes(a))
        : current.defaultTargetAgents
    }
    await this.storage.set(SETTINGS_STORAGE_KEY, next as unknown as JsonValue)
    return next
  }
}

export function buildLedgerEntry(params: {
  agentId: AgentId
  serverName: string
  installedSpec: McpServerConfigSpec
  /** 适配器写入后回读到的磁盘规范配置（若与 installedSpec 在传输方言上有归一化差异，用于准确漂移哈希） */
  diskSpec?: McpServerConfigSpec
  secretFields: SecretFieldMeta[]
  source: RegistrySource
  sourceId: string
  version: string | null
  targetPath: string
  originalId?: string
  managedBlock: boolean
  installedAt?: number
  now?: number
}): LedgerEntry {
  const now = params.now ?? Date.now()
  const salt = generateHashSalt()
  const { redacted } = redactConfigSpec(params.installedSpec, params.secretFields)
  return {
    agentId: params.agentId,
    serverName: params.serverName,
    hashSalt: salt,
    configHash: computeSaltedConfigHash(params.diskSpec ?? params.installedSpec, salt),
    redactedHash: computeRedactedHash(params.installedSpec, params.secretFields),
    redactedConfig: redacted,
    secretFields: params.secretFields.map((s) => ({ ...s })),
    source: params.source,
    sourceId: params.sourceId,
    version: params.version,
    installedAt: params.installedAt ?? now,
    updatedAt: now,
    targetPath: params.targetPath,
    ...(params.originalId !== undefined ? { originalId: params.originalId } : {}),
    managedBlock: params.managedBlock
  }
}

export function resolveRecordOwnership(
  record: AdapterServerRecord,
  ledgerEntry?: LedgerEntry
): OwnershipKind {
  // Orca 托管块永远优先保护
  if (record.orcaManaged) {
    return 'orca'
  }
  if (!ledgerEntry) {
    return 'manual'
  }
  const actualHash = computeSaltedConfigHash(record.spec, ledgerEntry.hashSalt)
  return actualHash === ledgerEntry.configHash ? 'mcp-market' : 'mcp-market-modified'
}
