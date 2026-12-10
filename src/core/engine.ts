import * as os from 'node:os'
import {
  AGENT_IDS,
  type ActiveAgentHint,
  type AgentId,
  type AgentInstallScanResult,
  type ApplyUpdateInput,
  type ApplyUpdateOutput,
  type CatalogServerDetails,
  type CatalogTransportOption,
  type CheckUpdatesInput,
  type CheckUpdatesOutput,
  type ConflictKind,
  type InstallOutput,
  type InstallPayload,
  type InstallPlanItem,
  type InstallResultItem,
  type InstalledMcpEntry,
  type ListBackupsOutput,
  type ListInstalledOutput,
  type McpSecretInput,
  type McpServerConfigSpec,
  type PlanInstallOutput,
  type PluginSettings,
  type RestoreBackupOutput,
  type SearchInput,
  type SearchOutput,
  type UninstallInput,
  type UninstallOutput,
  type UpdateCandidate,
  type UpdateDiffField
} from '../protocol.ts'
import { AGENT_DESCRIPTORS, getAgentAdapter, getAllAgentAdapters } from './adapters/index.ts'
import { atomicRemoveFile, atomicWriteFile, readFileIfExists } from './atomic-fs.ts'
import { BackupStore } from './backups.ts'
import {
  buildLedgerEntry,
  LedgerStore,
  resolveRecordOwnership
} from './ledger.ts'
import { RegistryClient } from './registry.ts'
import {
  computeRedactedHash,
  isReservedObjectKey,
  isValidServerName,
  REDACTED_MARKER,
  redactConfigSpec,
  resolveInstallSecrets
} from './secrets.ts'
import type { FetchLike, LedgerEntry, StorageLike } from './types.ts'

export class EngineError extends Error {
  readonly code: 'invalid_params' | 'conflict' | 'action_failed'

  constructor(code: 'invalid_params' | 'conflict' | 'action_failed', message: string) {
    super(message)
    this.code = code
  }
}

export interface EngineOptions {
  storage: StorageLike
  homeDir?: string
  pathOverrides?: Partial<Record<AgentId, string>>
  fetchFn?: FetchLike
  getActiveAgentHint?: () => Promise<ActiveAgentHint | null>
  now?: () => number
}

function assertValidAgentId(agentId: unknown): asserts agentId is AgentId {
  if (typeof agentId !== 'string' || !(AGENT_IDS as readonly string[]).includes(agentId)) {
    throw new EngineError('invalid_params', `不支持的 Agent 标识: ${String(agentId)}`)
  }
}

function validateRecordKeys(rec: Record<string, string> | undefined, label: string): void {
  if (!rec) return
  for (const key of Object.keys(rec)) {
    if (!key.trim() || /[\r\n\0]/.test(key) || isReservedObjectKey(key)) {
      throw new EngineError('invalid_params', `${label} 键名不合法: "${key}"`)
    }
  }
}

function validateInstallPayload(payload: InstallPayload): void {
  if (!payload || typeof payload !== 'object') {
    throw new EngineError('invalid_params', '安装参数不能为空')
  }
  const name = (payload.serverName ?? '').trim()
  if (!isValidServerName(name)) {
    throw new EngineError(
      'invalid_params',
      'serverName 仅允许字母/数字开头，后接字母/数字/点/下划线/连字符，且不能包含 ".."、路径分隔符、引号、方括号、换行或 YAML 元字符'
    )
  }
  if (!Array.isArray(payload.targetAgents) || payload.targetAgents.length === 0) {
    throw new EngineError('invalid_params', '至少选择一个目标 Agent')
  }
  for (const agentId of payload.targetAgents) {
    assertValidAgentId(agentId)
  }
  if (!payload.spec || typeof payload.spec !== 'object') {
    throw new EngineError('invalid_params', '缺少 MCP 运行配置 spec')
  }
  validateRecordKeys(payload.spec.env, 'env')
  validateRecordKeys(payload.spec.headers, 'headers')
  if (payload.secrets) {
    for (const s of payload.secrets) {
      if (!s || typeof s.key !== 'string' || !s.key.trim() || /[\r\n\0]/.test(s.key) || isReservedObjectKey(s.key)) {
        throw new EngineError('invalid_params', `敏感字段键名不合法: "${String(s?.key ?? '')}"`)
      }
    }
  }
  if (payload.spec.transport === 'stdio') {
    if (!payload.spec.command || !payload.spec.command.trim()) {
      throw new EngineError('invalid_params', 'stdio 传输模式必须提供 command')
    }
  } else if (payload.spec.transport === 'http' || payload.spec.transport === 'sse') {
    if (!payload.spec.url || !payload.spec.url.trim()) {
      throw new EngineError('invalid_params', `${payload.spec.transport} 传输模式必须提供 url`)
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(payload.spec.url.trim())
    } catch {
      throw new EngineError('invalid_params', `${payload.spec.transport} 的 url 格式不合法`)
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new EngineError('invalid_params', `${payload.spec.transport} 的 url 仅支持 http/https 协议`)
    }
  } else {
    throw new EngineError('invalid_params', `不支持的传输类型: ${String(payload.spec.transport)}`)
  }
}

function mapOwnershipToConflict(ownership: ReturnType<typeof resolveRecordOwnership>): ConflictKind {
  if (ownership === 'orca') return 'orca-managed'
  if (ownership === 'mcp-market' || ownership === 'mcp-market-modified') return 'exists-managed'
  return 'exists-manual'
}

function buildUpdateDiff(
  entry: LedgerEntry,
  latestVersion: string | null,
  latestOption: CatalogTransportOption
): UpdateDiffField[] {
  const diff: UpdateDiffField[] = []
  if ((entry.version ?? null) !== (latestVersion ?? null)) {
    diff.push({
      field: 'version',
      before: entry.version ?? '-',
      after: latestVersion ?? '-'
    })
  }

  const prev = entry.redactedConfig
  const { redacted: next } = redactConfigSpec(
    latestOption.spec,
    latestOption.fields.filter((f) => f.isSecret).map((f) => ({ target: f.target, key: f.key }))
  )

  if (prev.transport !== next.transport) {
    diff.push({ field: 'transport', before: prev.transport, after: next.transport })
  }
  if ((prev.command ?? '') !== (next.command ?? '')) {
    diff.push({ field: 'command', before: prev.command ?? '', after: next.command ?? '' })
  }
  const prevArgs = JSON.stringify(prev.args ?? [])
  const nextArgs = JSON.stringify(next.args ?? [])
  if (prevArgs !== nextArgs) {
    diff.push({ field: 'args', before: prevArgs, after: nextArgs })
  }
  if ((prev.url ?? '') !== (next.url ?? '')) {
    diff.push({ field: 'url', before: prev.url ?? '', after: next.url ?? '' })
  }
  const prevEnvKeys = JSON.stringify(Object.keys(prev.env ?? {}).sort())
  const nextEnvKeys = JSON.stringify(
    Array.from(
      new Set([
        ...Object.keys(next.env ?? {}),
        ...latestOption.fields.filter((f) => f.target === 'env').map((f) => f.key)
      ])
    ).sort()
  )
  if (prevEnvKeys !== nextEnvKeys) {
    diff.push({ field: 'env', before: prevEnvKeys, after: nextEnvKeys })
  }
  const prevHdrKeys = JSON.stringify(Object.keys(prev.headers ?? {}).sort())
  const nextHdrKeys = JSON.stringify(
    Array.from(
      new Set([
        ...Object.keys(next.headers ?? {}),
        ...latestOption.fields.filter((f) => f.target === 'header').map((f) => f.key)
      ])
    ).sort()
  )
  if (prevHdrKeys !== nextHdrKeys) {
    diff.push({ field: 'headers', before: prevHdrKeys, after: nextHdrKeys })
  }
  return diff
}

export class McpMarketEngine {
  private readonly ledger: LedgerStore
  private readonly backups: BackupStore
  private readonly registry: RegistryClient
  private readonly homeDir: string
  private readonly pathOverrides?: Partial<Record<AgentId, string>>
  private readonly getActiveAgentHint?: () => Promise<ActiveAgentHint | null>
  private readonly now: () => number

  constructor(options: EngineOptions) {
    this.ledger = new LedgerStore(options.storage)
    this.backups = new BackupStore(options.storage)
    this.registry = new RegistryClient(options.fetchFn)
    this.homeDir = options.homeDir ?? os.homedir()
    this.pathOverrides = options.pathOverrides
    this.getActiveAgentHint = options.getActiveAgentHint
    this.now = options.now ?? (() => Date.now())
  }

  async listInstalled(): Promise<ListInstalledOutput> {
    const ledgerAll = await this.ledger.loadAll()
    const adapters = getAllAgentAdapters()
    const agents: AgentInstallScanResult[] = []
    let totalInstalled = 0
    let managedCount = 0

    for (const adapter of adapters) {
      const configPath = adapter.resolveConfigPath(this.homeDir, this.pathOverrides)
      const scan = await adapter.read(configPath)
      const entries: InstalledMcpEntry[] = []

      for (const rec of scan.records) {
        const entry = ledgerAll[`${adapter.agentId}::${rec.name}`]
        const ownership = resolveRecordOwnership(rec, entry)
        const { redacted, hasSecrets } = redactConfigSpec(rec.spec, entry?.secretFields)
        if (ownership === 'mcp-market' || ownership === 'mcp-market-modified') {
          managedCount++
        }
        totalInstalled++
        entries.push({
          agentId: adapter.agentId,
          name: rec.name,
          ownership,
          config: redacted,
          hasSecrets,
          ...(entry ? {
            source: entry.source,
            sourceId: entry.sourceId,
            version: entry.version,
            installedAt: entry.installedAt,
            updatedAt: entry.updatedAt
          } : {}),
          ...(rec.originalId !== undefined ? { originalId: rec.originalId } : {}),
          ...(rec.disabled !== undefined ? { disabled: rec.disabled } : {})
        })
      }

      agents.push({
        agentId: adapter.agentId,
        displayName: AGENT_DESCRIPTORS[adapter.agentId].displayName,
        format: adapter.format,
        configPath,
        exists: scan.exists,
        entries,
        ...(scan.parseError ? { parseError: scan.parseError } : {})
      })
    }

    let activeHint: ActiveAgentHint | null = null
    if (this.getActiveAgentHint) {
      try {
        activeHint = await this.getActiveAgentHint()
      } catch {
        activeHint = null
      }
    }

    return {
      agents,
      activeHint,
      totalInstalled,
      managedCount
    }
  }

  async getSettings(): Promise<PluginSettings> {
    return this.ledger.getSettings()
  }

  async updateSettings(patch: Partial<PluginSettings>): Promise<PluginSettings> {
    return this.ledger.updateSettings(patch)
  }

  async search(input: SearchInput = {}): Promise<SearchOutput> {
    const settings = await this.ledger.getSettings()
    return this.registry.search(
      {
        ...input,
        sort: input.sort ?? settings.defaultSort
      },
      {
        enableOfficialRegistry: settings.enableOfficialRegistry,
        enableSmithery: settings.enableSmithery
      }
    )
  }

  async getServerDetails(
    source: 'official-registry' | 'smithery',
    sourceId: string
  ): Promise<CatalogServerDetails> {
    return this.registry.getServerDetails(source, sourceId)
  }

  private async buildPlanInternal(payload: InstallPayload): Promise<{
    plan: PlanInstallOutput
    resolvedSpec: McpServerConfigSpec
    secretFields: ReturnType<typeof resolveInstallSecrets>['secretFields']
  }> {
    validateInstallPayload(payload)
    const serverName = payload.serverName.trim()
    const policy = payload.conflictPolicy ?? 'skip'

    let resolvedSpec: McpServerConfigSpec
    let secretFields: ReturnType<typeof resolveInstallSecrets>['secretFields']
    try {
      const res = resolveInstallSecrets(payload.spec, payload.secrets)
      resolvedSpec = res.resolvedSpec
      secretFields = res.secretFields
    } catch (err) {
      throw new EngineError('invalid_params', (err as Error).message)
    }

    const { redacted: afterRedacted } = redactConfigSpec(resolvedSpec, secretFields)
    const ledgerAll = await this.ledger.loadAll()

    const items: InstallPlanItem[] = []
    let hasConflicts = false
    let hasBlocked = false

    const uniqueAgents = Array.from(new Set(payload.targetAgents))
    for (const agentId of uniqueAgents) {
      const adapter = getAgentAdapter(agentId)
      const configPath = adapter.resolveConfigPath(this.homeDir, this.pathOverrides)
      const scan = await adapter.read(configPath)

      if (scan.parseError) {
        hasConflicts = true
        hasBlocked = true
        items.push({
          agentId,
          configPath,
          requestedName: serverName,
          resolvedName: serverName,
          conflict: 'none',
          action: 'blocked',
          reason: `目标文件解析失败，已阻止写入以防止数据损坏: ${scan.parseError}`,
          before: null,
          after: afterRedacted
        })
        continue
      }

      const existing = scan.records.find((r) => r.name === serverName)
      if (!existing) {
        items.push({
          agentId,
          configPath,
          requestedName: serverName,
          resolvedName: serverName,
          conflict: 'none',
          action: 'create',
          before: null,
          after: afterRedacted
        })
        continue
      }

      hasConflicts = true
      const entry = ledgerAll[`${agentId}::${serverName}`]
      const ownership = resolveRecordOwnership(existing, entry)
      const conflict = mapOwnershipToConflict(ownership)
      const { redacted: beforeRedacted } = redactConfigSpec(existing.spec, entry?.secretFields)

      // Orca 托管块禁止任何形式的覆盖；只有 rename 到不冲突新名称才可绕开
      if (conflict === 'orca-managed') {
        if (policy === 'rename') {
          const candidate = (payload.renameTo ?? `${serverName}-market`).trim()
          const candidateTaken = scan.records.some((r) => r.name === candidate)
          if (!isValidServerName(candidate) || candidateTaken) {
            hasBlocked = true
            items.push({
              agentId,
              configPath,
              requestedName: serverName,
              resolvedName: candidate || serverName,
              conflict,
              action: 'blocked',
              reason: `存在 Orca 托管冲突且重命名目标 "${candidate}" 不可用或名称不合法`,
              before: beforeRedacted,
              after: afterRedacted
            })
          } else {
            items.push({
              agentId,
              configPath,
              requestedName: serverName,
              resolvedName: candidate,
              conflict,
              action: 'rename',
              reason: `避开 Orca 托管条目，重命名为 "${candidate}"`,
              before: beforeRedacted,
              after: afterRedacted
            })
          }
        } else {
          hasBlocked = true
          items.push({
            agentId,
            configPath,
            requestedName: serverName,
            resolvedName: serverName,
            conflict,
            action: 'blocked',
            reason: '目标名称受 Orca 托管块保护，拒绝覆盖或修改',
            before: beforeRedacted,
            after: afterRedacted
          })
        }
        continue
      }

      if (policy === 'skip') {
        items.push({
          agentId,
          configPath,
          requestedName: serverName,
          resolvedName: serverName,
          conflict,
          action: 'skip',
          reason: conflict === 'exists-managed' ? '已由 MCP Market 安装（按策略跳过）' : '存在手动配置（按策略跳过）',
          before: beforeRedacted,
          after: afterRedacted
        })
      } else if (policy === 'overwrite') {
        items.push({
          agentId,
          configPath,
          requestedName: serverName,
          resolvedName: serverName,
          conflict,
          action: 'overwrite',
          reason: '将先备份原文件后覆盖写入',
          before: beforeRedacted,
          after: afterRedacted
        })
      } else {
        // rename
        const candidate = (payload.renameTo ?? `${serverName}-2`).trim()
        const candidateConflict = scan.records.find((r) => r.name === candidate)
        if (!isValidServerName(candidate) || candidateConflict) {
          hasBlocked = true
          items.push({
            agentId,
            configPath,
            requestedName: serverName,
            resolvedName: candidate || serverName,
            conflict,
            action: 'blocked',
            reason: `重命名目标 "${candidate}" 已存在或名称不合法`,
            before: beforeRedacted,
            after: afterRedacted
          })
        } else {
          items.push({
            agentId,
            configPath,
            requestedName: serverName,
            resolvedName: candidate,
            conflict,
            action: 'rename',
            reason: `将安装为 "${candidate}"`,
            before: beforeRedacted,
            after: afterRedacted
          })
        }
      }
    }

    return {
      plan: { items, hasConflicts, hasBlocked },
      resolvedSpec,
      secretFields
    }
  }

  async planInstall(payload: InstallPayload): Promise<PlanInstallOutput> {
    const { plan } = await this.buildPlanInternal(payload)
    return plan
  }

  async install(payload: InstallPayload): Promise<InstallOutput> {
    const { plan, resolvedSpec, secretFields } = await this.buildPlanInternal(payload)
    const results: InstallResultItem[] = []
    const requiresRestartAgents: AgentId[] = []

    for (const item of plan.items) {
      if (item.action === 'skip') {
        results.push({
          agentId: item.agentId,
          serverName: item.resolvedName,
          status: 'skipped',
          conflict: item.conflict
        })
        continue
      }
      if (item.action === 'blocked') {
        results.push({
          agentId: item.agentId,
          serverName: item.resolvedName,
          status: 'blocked',
          conflict: item.conflict,
          error: item.reason
        })
        continue
      }

      const adapter = getAgentAdapter(item.agentId)
      const prevFile = await readFileIfExists(item.configPath)
      const existingScan = item.action === 'overwrite' ? await adapter.read(item.configPath) : null
      const existingRec = existingScan?.records.find((r) => r.name === item.resolvedName)
      const existingLedger = await this.ledger.get(item.agentId, item.resolvedName)

      const backup = await this.backups.saveBackup({
        agentId: item.agentId,
        targetPath: item.configPath,
        serverName: item.resolvedName,
        reason: item.action === 'overwrite' ? 'overwrite' : 'install',
        existedBefore: prevFile.exists,
        previousContent: prevFile.content,
        now: this.now()
      })

      try {
        const writeMeta = await adapter.upsert(item.configPath, item.resolvedName, resolvedSpec, {
          replaceExisting: item.action === 'overwrite',
          originalId: existingRec?.originalId ?? existingLedger?.originalId
        })

        // 回读刚写入的记录以对齐适配器方言归一化（例如 OpenCode 将 sse 统一序列化为 remote/http），避免误报漂移
        const postScan = await adapter.read(item.configPath)
        const writtenRec = postScan.records.find((r) => r.name === item.resolvedName)

        const now = this.now()
        const entry = buildLedgerEntry({
          agentId: item.agentId,
          serverName: item.resolvedName,
          installedSpec: resolvedSpec,
          diskSpec: writtenRec?.spec ?? resolvedSpec,
          secretFields,
          source: payload.source,
          sourceId: payload.sourceId,
          version: payload.version ?? null,
          targetPath: item.configPath,
          originalId: writeMeta.originalId,
          managedBlock: adapter.format === 'toml' || adapter.format === 'yaml',
          installedAt: existingLedger?.installedAt ?? now,
          now
        })
        await this.ledger.put(entry)

        requiresRestartAgents.push(item.agentId)
        results.push({
          agentId: item.agentId,
          serverName: item.resolvedName,
          status: 'installed',
          conflict: item.conflict,
          backupId: backup.id
        })
      } catch (err) {
        results.push({
          agentId: item.agentId,
          serverName: item.resolvedName,
          status: 'failed',
          conflict: item.conflict,
          backupId: backup.id,
          error: (err as Error).message
        })
      }
    }

    return { results, requiresRestartAgents }
  }

  async uninstall(input: UninstallInput): Promise<UninstallOutput> {
    if (!input || !input.agentId || !input.serverName || /[\r\n\0]/.test(input.serverName)) {
      throw new EngineError('invalid_params', '卸载需要提供合法的 agentId 与 serverName')
    }
    assertValidAgentId(input.agentId)
    const adapter = getAgentAdapter(input.agentId)
    const configPath = adapter.resolveConfigPath(this.homeDir, this.pathOverrides)
    const scan = await adapter.read(configPath)
    if (scan.parseError) {
      throw new EngineError('action_failed', `目标配置文件解析失败: ${scan.parseError}`)
    }

    const record = scan.records.find((r) => r.name === input.serverName)
    const ledgerEntry = await this.ledger.get(input.agentId, input.serverName)

    if (!record) {
      if (ledgerEntry) {
        await this.ledger.remove(input.agentId, input.serverName)
        return {
          removed: false,
          agentId: input.agentId,
          serverName: input.serverName,
          reason: '目标配置文件中已无该条目，已同步清理台账',
          requiresRestartAgents: []
        }
      }
      return {
        removed: false,
        agentId: input.agentId,
        serverName: input.serverName,
        reason: '未找到指定 MCP 条目',
        requiresRestartAgents: []
      }
    }

    const ownership = resolveRecordOwnership(record, ledgerEntry)
    if (ownership === 'orca') {
      throw new EngineError('conflict', `条目 "${input.serverName}" 属于 Orca 托管配置，禁止卸载`)
    }
    if (ownership === 'manual') {
      throw new EngineError('conflict', `条目 "${input.serverName}" 为手动配置（非 MCP Market 管理），已拒绝卸载`)
    }
    if (ownership === 'mcp-market-modified' && !input.force) {
      throw new EngineError(
        'conflict',
        `条目 "${input.serverName}" 已被外部修改（哈希漂移），如需仍旧删除请传 force: true`
      )
    }

    const prevFile = await readFileIfExists(configPath)
    const backup = await this.backups.saveBackup({
      agentId: input.agentId,
      targetPath: configPath,
      serverName: input.serverName,
      reason: 'uninstall',
      existedBefore: prevFile.exists,
      previousContent: prevFile.content,
      now: this.now()
    })

    const removed = await adapter.remove(configPath, input.serverName, {
      originalId: record.originalId ?? ledgerEntry?.originalId
    })
    if (removed) {
      await this.ledger.remove(input.agentId, input.serverName)
    }

    return {
      removed,
      agentId: input.agentId,
      serverName: input.serverName,
      backupId: backup.id,
      requiresRestartAgents: removed ? [input.agentId] : []
    }
  }

  async checkUpdates(input: CheckUpdatesInput = {}): Promise<CheckUpdatesOutput> {
    if (input.agentId !== undefined) {
      assertValidAgentId(input.agentId)
    }
    const ledgerAll = await this.ledger.loadAll()
    const targets = Object.values(ledgerAll).filter((e) => {
      if (e.source === 'manual') return false
      if (input.agentId && e.agentId !== input.agentId) return false
      if (input.serverName && e.serverName !== input.serverName) return false
      return true
    })

    const detailsCache = new Map<string, CatalogServerDetails>()
    const warnings: string[] = []
    const candidates: UpdateCandidate[] = []

    for (const entry of targets) {
      const source = entry.source as 'official-registry' | 'smithery'
      const cacheKey = `${source}::${entry.sourceId}`
      let details = detailsCache.get(cacheKey)
      if (!details) {
        try {
          details = await this.registry.getServerDetails(source, entry.sourceId)
          detailsCache.set(cacheKey, details)
        } catch (err) {
          warnings.push(`检查 ${entry.sourceId} 更新失败: ${(err as Error).message}`)
          continue
        }
      }

      const matchingOption =
        details.transports.find((t) => t.transport === entry.redactedConfig.transport) ??
        details.transports[0]
      if (!matchingOption) continue

      const diff = buildUpdateDiff(entry, details.version, matchingOption)
      const hasChanges = diff.length > 0
      candidates.push({
        agentId: entry.agentId,
        serverName: entry.serverName,
        source,
        sourceId: entry.sourceId,
        currentVersion: entry.version,
        latestVersion: details.version,
        hasChanges,
        diff,
        latestOption: matchingOption
      })
    }

    return { candidates, warnings }
  }

  async applyUpdate(input: ApplyUpdateInput): Promise<ApplyUpdateOutput> {
    if (!input || !input.agentId || !input.serverName || /[\r\n\0]/.test(input.serverName)) {
      throw new EngineError('invalid_params', '更新需要提供合法的 agentId 与 serverName')
    }
    assertValidAgentId(input.agentId)
    const ledgerEntry = await this.ledger.get(input.agentId, input.serverName)
    if (!ledgerEntry) {
      throw new EngineError('invalid_params', `台账中不存在 ${input.agentId}:${input.serverName}`)
    }
    if (ledgerEntry.source === 'manual') {
      throw new EngineError('invalid_params', '手动导入的条目不支持从远端注册表自动更新')
    }

    const details = await this.registry.getServerDetails(ledgerEntry.source, ledgerEntry.sourceId)
    const option =
      (input.transportId
        ? details.transports.find((t) => t.id === input.transportId)
        : undefined) ??
      details.transports.find((t) => t.transport === ledgerEntry.redactedConfig.transport) ??
      details.transports[0]

    if (!option) {
      throw new EngineError('action_failed', `远端条目 "${ledgerEntry.sourceId}" 未提供可用的传输配置`)
    }

    const adapter = getAgentAdapter(input.agentId)
    const configPath = adapter.resolveConfigPath(this.homeDir, this.pathOverrides)
    const scan = await adapter.read(configPath)
    if (scan.parseError) {
      throw new EngineError('action_failed', `目标配置文件解析失败: ${scan.parseError}`)
    }
    const existingRec = scan.records.find((r) => r.name === input.serverName)
    if (existingRec?.orcaManaged) {
      throw new EngineError('conflict', `条目 "${input.serverName}" 属于 Orca 托管配置，禁止更新`)
    }

    // 保留已有配置中用户已设置的 envRef 或非敏感键值，并与更新传入的 secrets 合并
    const mergedSecrets: McpSecretInput[] = [...(input.secrets ?? [])]
    const providedKeys = new Set(mergedSecrets.map((s) => `${s.target}:${s.key}`))
    const baseSpec: McpServerConfigSpec = {
      ...option.spec,
      ...(option.spec.env ? { env: { ...option.spec.env } } : {}),
      ...(option.spec.headers ? { headers: { ...option.spec.headers } } : {})
    }
    for (const field of ledgerEntry.secretFields) {
      const k = `${field.target}:${field.key}`
      if (providedKeys.has(k)) continue
      const existingVal =
        field.target === 'env'
          ? existingRec?.spec.env?.[field.key]
          : existingRec?.spec.headers?.[field.key]
      if (existingVal && existingVal !== REDACTED_MARKER) {
        if (field.target === 'env') {
          baseSpec.env = { ...(baseSpec.env ?? {}), [field.key]: existingVal }
        } else {
          baseSpec.headers = { ...(baseSpec.headers ?? {}), [field.key]: existingVal }
        }
      }
    }

    const { resolvedSpec, secretFields: newSecretFields } = resolveInstallSecrets(
      baseSpec,
      mergedSecrets
    )
    const mergedSecretFields = [...ledgerEntry.secretFields]
    for (const sf of newSecretFields) {
      const idx = mergedSecretFields.findIndex((x) => x.target === sf.target && x.key === sf.key)
      if (idx >= 0) mergedSecretFields[idx] = sf
      else mergedSecretFields.push(sf)
    }

    const prevFile = await readFileIfExists(configPath)
    const backup = await this.backups.saveBackup({
      agentId: input.agentId,
      targetPath: configPath,
      serverName: input.serverName,
      reason: 'update',
      existedBefore: prevFile.exists,
      previousContent: prevFile.content,
      now: this.now()
    })

    const writeMeta = await adapter.upsert(configPath, input.serverName, resolvedSpec, {
      replaceExisting: true,
      originalId: existingRec?.originalId ?? ledgerEntry.originalId
    })

    const postScan = await adapter.read(configPath)
    const writtenRec = postScan.records.find((r) => r.name === input.serverName)

    const nextEntry = buildLedgerEntry({
      agentId: input.agentId,
      serverName: input.serverName,
      installedSpec: resolvedSpec,
      diskSpec: writtenRec?.spec ?? resolvedSpec,
      secretFields: mergedSecretFields,
      source: ledgerEntry.source,
      sourceId: ledgerEntry.sourceId,
      version: details.version,
      targetPath: configPath,
      originalId: writeMeta.originalId ?? ledgerEntry.originalId,
      managedBlock: ledgerEntry.managedBlock,
      installedAt: ledgerEntry.installedAt,
      now: this.now()
    })
    await this.ledger.put(nextEntry)

    return {
      updated: true,
      agentId: input.agentId,
      serverName: input.serverName,
      fromVersion: ledgerEntry.version,
      toVersion: details.version,
      backupId: backup.id,
      requiresRestartAgents: [input.agentId]
    }
  }

  async listBackups(): Promise<ListBackupsOutput> {
    return { backups: await this.backups.list() }
  }

  async restoreBackup(backupId: string): Promise<RestoreBackupOutput> {
    if (!backupId) {
      throw new EngineError('invalid_params', '必须提供 backupId')
    }
    const snapshot = await this.backups.getSnapshot(backupId)
    if (!snapshot) {
      throw new EngineError('invalid_params', `未找到备份记录: ${backupId}`)
    }

    const { record, previousContent } = snapshot
    const currentFile = await readFileIfExists(record.targetPath)
    const safetyBackup = await this.backups.saveBackup({
      agentId: record.agentId,
      targetPath: record.targetPath,
      serverName: record.serverName,
      reason: 'restore',
      existedBefore: currentFile.exists,
      previousContent: currentFile.content,
      now: this.now()
    })

    if (record.existedBefore) {
      await atomicWriteFile(record.targetPath, previousContent, {
        existedBefore: currentFile.exists,
        previousContent: currentFile.content
      })
    } else {
      await atomicRemoveFile(record.targetPath)
    }

    // 同步清理已不存在于恢复后配置文件中的台账记录
    const adapter = getAgentAdapter(record.agentId)
    const scan = await adapter.read(record.targetPath)
    const presentNames = new Set(scan.records.map((r) => r.name))
    const agentLedger = await this.ledger.listByAgent(record.agentId)
    for (const entry of agentLedger) {
      if (!presentNames.has(entry.serverName)) {
        await this.ledger.remove(record.agentId, entry.serverName)
      }
    }

    return {
      restored: true,
      agentId: record.agentId,
      targetPath: record.targetPath,
      safetyBackupId: safetyBackup.id,
      requiresRestartAgents: [record.agentId]
    }
  }
}

export { computeRedactedHash }
