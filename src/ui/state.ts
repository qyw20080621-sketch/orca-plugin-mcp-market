// 面板状态与 Worker 交互层：所有 atom 均为模块级，面板重挂载时回到初始值。
// 约定：只有事件处理器 / 异步回调才调用 set/update（渲染期只读）。
import { atom, files, plugin, read, set, update } from 'orca'
import {
  AGENT_IDS,
  type AgentId,
  type BackupRecord,
  type CatalogServerDetails,
  type CatalogTransportOption,
  type CheckUpdatesOutput,
  type ConflictPolicy,
  type ExportGlobalJsonInput,
  type ExportGlobalJsonOutput,
  type InstallOutput,
  type InstallPayload,
  type InstalledMcpEntry,
  type ListInstalledOutput,
  type McpFieldDescriptor,
  type McpMutationKind,
  type McpSecretFieldMode,
  type McpSecretInput,
  type McpServerConfigSpec,
  type OwnershipKind,
  type PlanInstallOutput,
  type PluginSettings,
  type SearchOutput,
  type SearchSourceFilter,
  type SortMode,
  type SyncInput,
  type SyncOutput,
  type TransportKind,
  type UpdateCandidate
} from '../protocol.ts'
import { envVarName, looksSecretKey, splitArgs, toggleInList } from './i18n.ts'

export type PanelTab = 'installed' | 'discover' | 'sources'

/** 安装草稿中由 Worker 校验前发现的本地问题（文案在 UI 层做双语）。 */
export interface DraftIssue {
  code:
    | 'name-required'
    | 'targets-required'
    | 'command-required'
    | 'url-required'
    | 'secret-required'
    | 'request'
  detail?: string
}

export interface SecretDraft {
  mode: McpSecretFieldMode
  value: string
}

export interface PairDraft {
  key: string
  value: string
  mode: McpSecretFieldMode
}

export interface ManualDraft {
  transport: TransportKind
  command: string
  args: string
  url: string
  env: PairDraft[]
  headers: PairDraft[]
}

/** 目录安装 / 手动导入共用的一份安装草稿（含预检查结果与执行结果）。 */
export interface InstallerDraft {
  id: string
  mode: 'catalog' | 'manual'
  source: 'official-registry' | 'smithery' | 'manual'
  sourceId: string
  title: string
  version: string | null
  details: CatalogServerDetails | null
  detailsError: string | null
  loadingDetails: boolean
  transportId: string
  serverName: string
  targetAgents: AgentId[]
  conflictPolicy: ConflictPolicy
  renameTo: string
  plan: PlanInstallOutput | null
  planning: boolean
  planError: DraftIssue | null
  installing: boolean
  installError: DraftIssue | null
  result: InstallOutput | null
  secrets: Record<string, SecretDraft>
  manual: ManualDraft
}

/** 单个条目的更新确认草稿（差异视图 + 可能的敏感字段输入）。 */
export interface UpdateDraft {
  key: string
  agentId: AgentId
  serverName: string
  candidate: UpdateCandidate
  secrets: Record<string, SecretDraft>
  /** 已在磁盘上存在且脱敏展示（***REDACTED***）的明文字段：用户未改动时跳过覆盖以保留原密钥 */
  preservedLiteralKeys?: string[]
  /** 用户在更新表单中显式编辑过的敏感字段键 */
  touchedSecretKeys?: string[]
}

export interface UpdateResult {
  key: string
  status: 'updated' | 'failed' | 'issue'
  toVersion?: string | null
  message?: string
  issue?: DraftIssue
}

export interface UninstallResult {
  key: string
  status: 'removed' | 'skipped' | 'failed'
  reason?: string
  message?: string
}

export interface RestoreResult {
  backupId: string
  status: 'restored' | 'failed'
  message?: string
}

export interface RestartNotice {
  agents: AgentId[]
  kind: McpMutationKind | 'session'
}

/** 跨 Agent「转换 / 同步」抽屉：来源条目 + 目标选择 + 冲突策略 + 可选迁移。 */
export interface SyncDraft {
  key: string
  serverName: string
  fromAgentId: AgentId
  ownership: OwnershipKind
  targetAgents: AgentId[]
  conflictPolicy: ConflictPolicy
  renameTo: string
  /** 转换后移除来源条目（迁移），默认关闭 */
  removeSource: boolean
  /** 来源条目已漂移（mcp-market-modified）时必须显式勾选才允许迁移 */
  forceRemoveSource: boolean
  busy: boolean
  result: SyncOutput | null
  error: string | null
}

/** 某个 Agent 上是否已存在同名条目、配置是否一致。 */
export type SyncTargetStatus = 'source' | 'identical' | 'differs' | 'missing'

/** 同名条目在多个 Agent 上的分布（用于卡片上的紧凑摘要）。 */
export interface DeploymentInfo {
  agents: AgentId[]
  /** 至少一份副本与其它副本配置不同 */
  differs: boolean
}

/** 迁移成功后面板级保留的来源反馈：来源卡片会从列表中消失，必须在此回声。 */
export interface SyncSourceNotice {
  serverName: string
  fromAgentId: AgentId
  removed: boolean
  backupId: string | null
  message: string | null
}

export function entryKey(agentId: AgentId, serverName: string): string {
  return `${agentId}::${serverName}`
}

export function errorMessage(err: unknown): string {
  const candidate = err as { message?: string; code?: string } | null
  if (candidate?.message) return candidate.message
  if (candidate?.code) return candidate.code
  return String(err)
}

// ---------------------------------------------------------------- 基础数据

export const installedAtom = atom<ListInstalledOutput | null>(null)
export const installedLoadingAtom = atom(false)
export const installedErrorAtom = atom<string | null>(null)

export const settingsAtom = atom<PluginSettings | null>(null)
export const settingsErrorAtom = atom<string | null>(null)
export const settingsBusyAtom = atom(false)

export const backupsAtom = atom<BackupRecord[] | null>(null)
export const backupsLoadingAtom = atom(false)
export const backupsErrorAtom = atom<string | null>(null)

export const tabAtom = atom<PanelTab>('mcp-market:tab', 'installed', { persist: 'plugin' })
export const showEmptyAtom = atom<boolean>('mcp-market:show-empty-agents', true, {
  persist: 'plugin'
})

// 重启提示写入插件存储：面板重载后仍然存在，直到用户显式关闭
export const restartAtom = atom<RestartNotice | null>('mcp-market:restart-notice', null, {
  persist: 'plugin'
})
export const exportNoticeAtom = atom<'saved' | 'cancelled' | 'failed' | null>(null)

// ---------------------------------------------------------------- 发现页检索

export const searchQueryAtom = atom('')
export const searchSourceAtom = atom<SearchSourceFilter>('all')
export const searchSortAtom = atom<SortMode>('relevance')
export const searchAtom = atom<SearchOutput | null>(null)
export const searchLoadingAtom = atom(false)
export const searchErrorAtom = atom<string | null>(null)

// ---------------------------------------------------------------- 更新

export const updatesAtom = atom<CheckUpdatesOutput | null>(null)
export const updatesLoadingAtom = atom(false)
export const updatesErrorAtom = atom<string | null>(null)
export const updateDraftAtom = atom<UpdateDraft | null>(null)
export const updateBusyAtom = atom(false)
export const updateResultAtom = atom<UpdateResult | null>(null)

// ---------------------------------------------------------------- 卸载 / 恢复

export const uninstallConfirmAtom = atom<string | null>(null)
export const uninstallDriftAtom = atom<string | null>(null)
export const uninstallBusyAtom = atom<string | null>(null)
export const uninstallResultAtom = atom<UninstallResult | null>(null)

export const restoreConfirmAtom = atom<string | null>(null)
export const restoreBusyAtom = atom<string | null>(null)
export const restoreResultAtom = atom<RestoreResult | null>(null)

// ---------------------------------------------------------------- 转换 / 同步

export const syncDraftAtom = atom<SyncDraft | null>(null)
/** 迁移成功后来源条目消失，反馈必须保留在面板级 */
export const syncNoticeAtom = atom<SyncSourceNotice | null>(null)

// ---------------------------------------------------------------- 全局 mcpServers JSON

/** 多选导出集合：键为 `${agentId}::${serverName}` */
export const exportSelectionAtom = atom<string[]>('mcp-market:export-selection', [], {
  persist: 'plugin'
})
export const exportIncludeSecretsAtom = atom<boolean>(
  'mcp-market:export-include-secrets',
  false,
  { persist: 'plugin' }
)
export const exportPanelOpenAtom = atom<boolean>('mcp-market:export-panel-open', false, {
  persist: 'plugin'
})
export const exportResultAtom = atom<ExportGlobalJsonOutput | null>(null)
export const exportBusyAtom = atom(false)
export const exportErrorAtom = atom<string | null>(null)
export const exportSaveNoticeAtom = atom<'saved' | 'cancelled' | 'failed' | null>(null)

// ---------------------------------------------------------------- 安装草稿

export const installerAtom = atom<InstallerDraft | null>(null)

let draftSeq = 0
let currentDraftId: string | null = null
let planToken = 0
let installedToken = 0
let backupsToken = 0
let searchToken = 0
let exportToken = 0
let panelSignal: AbortSignal | null = null

export function attachPanelSignal(signal: AbortSignal): void {
  panelSignal = signal
  signal.addEventListener(
    'abort',
    () => {
      planToken += 1
      installedToken += 1
      backupsToken += 1
      searchToken += 1
      exportToken += 1
    },
    { once: true }
  )
}

function isPanelActive(capturedSignal: AbortSignal | null): boolean {
  if (!capturedSignal) return true
  return !capturedSignal.aborted && panelSignal === capturedSignal
}

function nextDraftId(): string {
  draftSeq += 1
  return `draft-${Date.now()}-${draftSeq}`
}

function applyDraft(next: InstallerDraft | null): void {
  currentDraftId = next ? next.id : null
  set(installerAtom, next)
}

function activeDraftIs(id: string): boolean {
  return currentDraftId === id
}

// ---------------------------------------------------------------- 读取封装

export async function loadInstalled(): Promise<void> {
  const sig = panelSignal
  const token = ++installedToken
  set(installedLoadingAtom, true)
  try {
    const out = await plugin.request('mcp.listInstalled')
    if (!isPanelActive(sig) || token !== installedToken) return
    set(installedAtom, out)
    set(installedErrorAtom, null)
    // 列表刷新后丢弃已不存在的导出勾选，并重新校验展开中的抽屉/确认状态
    const entryByKey = new Map<string, InstalledMcpEntry>()
    for (const agent of out.agents) {
      for (const entry of agent.entries) {
        entryByKey.set(entryKey(entry.agentId, entry.name), entry)
      }
    }
    let selectionPruned = false
    update(exportSelectionAtom, (prev) => {
      const next = prev.filter((key) => entryByKey.has(key))
      if (next.length !== prev.length) {
        selectionPruned = true
        return next
      }
      return prev
    })
    if (selectionPruned) {
      invalidateExportOutput()
    }

    const confirmKey = read(uninstallConfirmAtom)
    if (confirmKey) {
      const target = entryByKey.get(confirmKey)
      if (!target || target.ownership === 'orca' || target.ownership === 'mcp-market-modified') {
        set(uninstallConfirmAtom, null)
      }
    }
    const driftKey = read(uninstallDriftAtom)
    if (driftKey) {
      const target = entryByKey.get(driftKey)
      if (!target || target.ownership !== 'mcp-market-modified') {
        set(uninstallDriftAtom, null)
      }
    }
    update(updateDraftAtom, (prev) => (prev && !entryByKey.has(prev.key) ? null : prev))
    update(syncDraftAtom, (prev) => {
      if (!prev) return null
      const current = entryByKey.get(prev.key)
      if (!current) return null
      if (current.ownership === prev.ownership) return prev
      return {
        ...prev,
        ownership: current.ownership,
        removeSource: current.ownership === 'orca' ? false : prev.removeSource,
        forceRemoveSource:
          current.ownership === 'orca' || current.ownership === 'mcp-market-modified'
            ? false
            : prev.forceRemoveSource
      }
    })
  } catch (err) {
    if (!isPanelActive(sig) || token !== installedToken) return
    set(installedErrorAtom, errorMessage(err))
  } finally {
    if (isPanelActive(sig) && token === installedToken) {
      set(installedLoadingAtom, false)
    }
  }
}

export async function loadSettings(): Promise<void> {
  const sig = panelSignal
  try {
    const out = await plugin.request('mcp.getSettings')
    if (!isPanelActive(sig)) return
    set(settingsAtom, out)
    set(settingsErrorAtom, null)
  } catch (err) {
    if (!isPanelActive(sig)) return
    set(settingsErrorAtom, errorMessage(err))
  }
}

export async function loadBackups(): Promise<void> {
  const sig = panelSignal
  const token = ++backupsToken
  set(backupsLoadingAtom, true)
  try {
    const out = await plugin.request('mcp.listBackups')
    if (!isPanelActive(sig) || token !== backupsToken) return
    set(backupsAtom, out.backups)
    set(backupsErrorAtom, null)
  } catch (err) {
    if (!isPanelActive(sig) || token !== backupsToken) return
    set(backupsErrorAtom, errorMessage(err))
  } finally {
    if (isPanelActive(sig) && token === backupsToken) {
      set(backupsLoadingAtom, false)
    }
  }
}

export async function patchSettings(patch: Partial<PluginSettings>): Promise<void> {
  const sig = panelSignal
  set(settingsBusyAtom, true)
  set(settingsErrorAtom, null)
  try {
    const next = await plugin.request('mcp.updateSettings', patch)
    if (!isPanelActive(sig)) return
    set(settingsAtom, next)
  } catch (err) {
    if (!isPanelActive(sig)) return
    set(settingsErrorAtom, errorMessage(err))
  } finally {
    if (isPanelActive(sig)) set(settingsBusyAtom, false)
  }
}

export async function runSearch(
  query: string,
  source: SearchSourceFilter,
  sort: SortMode
): Promise<void> {
  const sig = panelSignal
  const token = ++searchToken
  set(searchLoadingAtom, true)
  set(searchErrorAtom, null)
  try {
    const trimmed = query.trim()
    const out = await plugin.request('mcp.search', {
      ...(trimmed ? { query: trimmed } : {}),
      source,
      sort,
      limit: 20
    })
    if (!isPanelActive(sig) || token !== searchToken) return
    set(searchAtom, out)
  } catch (err) {
    if (!isPanelActive(sig) || token !== searchToken) return
    set(searchErrorAtom, errorMessage(err))
    set(searchAtom, null)
  } finally {
    if (isPanelActive(sig) && token === searchToken) {
      set(searchLoadingAtom, false)
    }
  }
}

/** Discover 首次打开时的“浏览”兜底检索（由 Worker 使用设置里的默认排序）。 */
export async function browseCatalog(): Promise<void> {
  const sig = panelSignal
  const token = ++searchToken
  set(searchLoadingAtom, true)
  set(searchErrorAtom, null)
  try {
    const out = await plugin.request('mcp.search', { source: 'all', limit: 20 })
    if (!isPanelActive(sig) || token !== searchToken) return
    set(searchAtom, out)
  } catch (err) {
    if (!isPanelActive(sig) || token !== searchToken) return
    set(searchErrorAtom, errorMessage(err))
  } finally {
    if (isPanelActive(sig) && token === searchToken) {
      set(searchLoadingAtom, false)
    }
  }
}

export async function runCheckUpdates(): Promise<void> {
  const sig = panelSignal
  set(updatesLoadingAtom, true)
  set(updatesErrorAtom, null)
  try {
    const out = await plugin.request('mcp.checkUpdates', {})
    if (!isPanelActive(sig)) return
    set(updatesAtom, out)
    const changed = out.candidates.filter((candidate) => candidate.hasChanges)
    const [single] = changed
    if (changed.length === 1 && single) {
      // 只有一项更新时直接展开差异视图，减少一次点击
      set(updateDraftAtom, makeUpdateDraft(single))
    }
  } catch (err) {
    if (!isPanelActive(sig)) return
    set(updatesErrorAtom, errorMessage(err))
  } finally {
    if (isPanelActive(sig)) set(updatesLoadingAtom, false)
  }
}

// ---------------------------------------------------------------- 更新

function extractEnvRefName(raw: string): string | null {
  const m = /^\s*(?:(?:Bearer|Token|Basic|ApiKey|Api-Key)\s+)?\$\{([A-Za-z_][A-Za-z0-9_]*)\}\s*$/i.exec(raw)
  return m ? m[1] : null
}

function makeUpdateDraft(candidate: UpdateCandidate): UpdateDraft {
  const fields = candidate.latestOption?.fields ?? []
  const secrets = defaultSecretDrafts(fields)
  const preservedLiteralKeys: string[] = []

  const existing = read(installedAtom)
    ?.agents.find((a) => a.agentId === candidate.agentId)
    ?.entries.find((e) => e.name === candidate.serverName)

  if (existing) {
    for (const field of fields) {
      const k = secretFieldKey(field)
      const val =
        field.target === 'env' ? existing.config.env?.[field.key] : existing.config.headers?.[field.key]
      if (!val) continue
      if (val === '***REDACTED***') {
        preservedLiteralKeys.push(k)
      } else {
        const refName = extractEnvRefName(val)
        if (refName) {
          secrets[k] = { mode: 'envRef', value: refName }
        }
      }
    }
  }

  return {
    key: entryKey(candidate.agentId, candidate.serverName),
    agentId: candidate.agentId,
    serverName: candidate.serverName,
    candidate,
    secrets,
    preservedLiteralKeys,
    touchedSecretKeys: []
  }
}

export function openUpdateDiff(candidate: UpdateCandidate): void {
  set(updateResultAtom, null)
  set(updateDraftAtom, makeUpdateDraft(candidate))
}

export function closeUpdateDiff(): void {
  set(updateDraftAtom, null)
}

export function patchUpdateSecrets(draft: UpdateDraft, next: Record<string, SecretDraft>): void {
  const touched = new Set(draft.touchedSecretKeys ?? [])
  for (const [k, v] of Object.entries(next)) {
    const prev = draft.secrets[k]
    if (!prev || prev.mode !== v.mode || prev.value !== v.value) {
      touched.add(k)
    }
  }
  set(updateDraftAtom, { ...draft, secrets: next, touchedSecretKeys: [...touched] })
}

export async function applyUpdate(draft: UpdateDraft): Promise<void> {
  const sig = panelSignal
  const preserved = new Set(draft.preservedLiteralKeys ?? [])
  const touched = new Set(draft.touchedSecretKeys ?? [])
  const fields = (draft.candidate.latestOption?.fields ?? []).filter((field) => {
    const k = secretFieldKey(field)
    return !preserved.has(k) || touched.has(k)
  })
  const built = buildFieldSecrets(fields, draft.secrets)
  if (built.issue) {
    set(updateResultAtom, { key: draft.key, status: 'issue', issue: built.issue })
    return
  }
  set(updateBusyAtom, true)
  set(updateResultAtom, null)
  try {
    const res = await plugin.request('mcp.applyUpdate', {
      agentId: draft.agentId,
      serverName: draft.serverName,
      ...(draft.candidate.latestOption?.id ? { transportId: draft.candidate.latestOption.id } : {}),
      ...(built.secrets.length > 0 ? { secrets: built.secrets } : {})
    })
    if (!isPanelActive(sig)) return
    announceRestart(res.requiresRestartAgents, 'update')
    set(updateResultAtom, {
      key: draft.key,
      status: res.updated ? 'updated' : 'failed',
      toVersion: res.toVersion
    })
    if (res.updated) {
      invalidateExportOutput()
      set(updateDraftAtom, null)
      // 更新成功后把该候选标记为已最新，避免顶部仍显示“有可用更新”
      update(updatesAtom, (prev) =>
        prev
          ? {
              ...prev,
              candidates: prev.candidates.map((candidate) =>
                candidate.agentId === draft.agentId && candidate.serverName === draft.serverName
                  ? {
                      ...candidate,
                      hasChanges: false,
                      currentVersion: res.toVersion ?? candidate.currentVersion,
                      diff: []
                    }
                  : candidate
              )
            }
          : prev
      )
    }
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    if (!isPanelActive(sig)) return
    set(updateResultAtom, { key: draft.key, status: 'failed', message: errorMessage(err) })
  } finally {
    if (isPanelActive(sig)) set(updateBusyAtom, false)
  }
}

// ---------------------------------------------------------------- 卸载 / 恢复

export async function uninstallEntry(
  agentId: AgentId,
  serverName: string,
  force = false
): Promise<void> {
  const sig = panelSignal
  const key = entryKey(agentId, serverName)
  set(uninstallBusyAtom, key)
  set(uninstallResultAtom, null)
  try {
    const res = await plugin.request('mcp.uninstall', {
      agentId,
      serverName,
      ...(force ? { force: true } : {})
    })
    if (!isPanelActive(sig)) return
    set(uninstallConfirmAtom, null)
    set(uninstallDriftAtom, null)
    if (res.removed) {
      invalidateExportOutput()
      update(updateDraftAtom, (prev) => (prev && prev.key === key ? null : prev))
      update(updatesAtom, (prev) =>
        prev
          ? {
              ...prev,
              candidates: prev.candidates.filter(
                (c) => !(c.agentId === agentId && c.serverName === serverName)
              )
            }
          : prev
      )
    }
    announceRestart(res.requiresRestartAgents, 'uninstall')
    set(uninstallResultAtom, {
      key,
      status: res.removed ? 'removed' : 'skipped',
      reason: res.reason
    })
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    if (!isPanelActive(sig)) return
    set(uninstallResultAtom, { key, status: 'failed', message: errorMessage(err) })
  } finally {
    if (isPanelActive(sig)) set(uninstallBusyAtom, null)
  }
}

export async function restoreBackup(backupId: string): Promise<void> {
  const sig = panelSignal
  set(restoreBusyAtom, backupId)
  set(restoreResultAtom, null)
  try {
    const res = await plugin.request('mcp.restoreBackup', { backupId })
    if (!isPanelActive(sig)) return
    if (res.restored) invalidateExportOutput()
    set(restoreConfirmAtom, null)
    announceRestart(res.requiresRestartAgents, 'restore')
    set(restoreResultAtom, { backupId, status: 'restored' })
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    if (!isPanelActive(sig)) return
    set(restoreResultAtom, { backupId, status: 'failed', message: errorMessage(err) })
  } finally {
    if (isPanelActive(sig)) set(restoreBusyAtom, null)
  }
}

// ---------------------------------------------------------------- 重启横幅

export function announceRestart(agents: readonly AgentId[], kind: McpMutationKind): void {
  if (!agents || agents.length === 0) return
  update(restartAtom, (prev) => {
    const merged = new Set<AgentId>([...(prev?.agents ?? []), ...agents])
    return { agents: [...merged], kind }
  })
}

export function dismissRestart(): void {
  set(restartAtom, null)
}

// ---------------------------------------------------------------- 跨 Agent 分布

/** 稳定键序的 JSON：用于对照组内配置是否一致。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** 两份配置是否一致：双方都有指纹时比较指纹，任一缺失时退回 JSON 比较（兼容 fixtures）。 */
export function sameConfig(a: InstalledMcpEntry, b: InstalledMcpEntry): boolean {
  if (a.configFingerprint && b.configFingerprint) {
    return a.configFingerprint === b.configFingerprint
  }
  return canonicalJson(a.config) === canonicalJson(b.config)
}

/** 按 AGENT_IDS 顺序找出所有 Agent 上的同名条目。 */
export function findCopies(
  data: ListInstalledOutput | null,
  serverName: string
): InstalledMcpEntry[] {
  const copies = (data?.agents ?? []).flatMap((agent) =>
    agent.entries.filter((entry) => entry.name === serverName)
  )
  return copies.sort((a, b) => AGENT_IDS.indexOf(a.agentId) - AGENT_IDS.indexOf(b.agentId))
}

/** 卡片上的分布摘要：>= 2 个 Agent 才有意义。 */
export function deploymentOf(
  data: ListInstalledOutput | null,
  entry: InstalledMcpEntry
): DeploymentInfo {
  const copies = findCopies(data, entry.name)
  const [first] = copies
  const differs = first ? copies.some((copy) => !sameConfig(copy, first)) : false
  return { agents: copies.map((copy) => copy.agentId), differs }
}

/** 与本卡片配置不同的其它可写 Agent 副本（“对齐差异副本”预置的目标，自动跳过 Orca 托管冲突）。 */
export function differingAgentsOf(
  data: ListInstalledOutput | null,
  entry: InstalledMcpEntry
): AgentId[] {
  return findCopies(data, entry.name)
    .filter(
      (copy) =>
        copy.agentId !== entry.agentId &&
        copy.ownership !== 'orca' &&
        !sameConfig(copy, entry)
    )
    .map((copy) => copy.agentId)
}

/** 目标 Agent 上的跨 Agent 状态：来源自身 / 已存在一致 / 已存在有差异 / 未安装。 */
export function crossAgentStatusOf(
  data: ListInstalledOutput | null,
  entry: InstalledMcpEntry,
  agentId: AgentId
): SyncTargetStatus {
  if (agentId === entry.agentId) return 'source'
  const copy = findCopies(data, entry.name).find((item) => item.agentId === agentId)
  if (!copy) return 'missing'
  return sameConfig(copy, entry) ? 'identical' : 'differs'
}

// ---------------------------------------------------------------- 转换 / 同步

/** 打开/收起某个条目的就地同步抽屉（同一时间只展开一个，并收起冲突的卸载确认）。 */
export function openSyncDrawer(entry: InstalledMcpEntry): void {
  const key = entryKey(entry.agentId, entry.name)
  set(uninstallConfirmAtom, null)
  set(uninstallDriftAtom, null)
  if (read(syncDraftAtom)?.key === key) {
    set(syncDraftAtom, null)
    return
  }
  set(uninstallResultAtom, null)
  set(syncDraftAtom, {
    key,
    serverName: entry.name,
    fromAgentId: entry.agentId,
    ownership: entry.ownership,
    targetAgents: [],
    conflictPolicy: 'skip',
    renameTo: '',
    removeSource: false,
    forceRemoveSource: false,
    busy: false,
    result: null,
    error: null
  })
}

export function closeSyncDrawer(): void {
  set(syncDraftAtom, null)
}

function patchSyncDraft(draft: SyncDraft, patch: Partial<SyncDraft>): void {
  update(syncDraftAtom, (prev) =>
    prev && prev.key === draft.key ? { ...prev, ...patch, result: null, error: null } : prev
  )
}

export function toggleSyncTarget(draft: SyncDraft, agentId: AgentId, checked: boolean): void {
  if (agentId === draft.fromAgentId) return
  update(syncDraftAtom, (prev) =>
    prev && prev.key === draft.key
      ? {
          ...prev,
          targetAgents: toggleInList(prev.targetAgents, agentId, checked),
          result: null,
          error: null
        }
      : prev
  )
}

export function applySyncPreset(
  draft: SyncDraft,
  preset: 'all' | 'align' | 'clear',
  differing: readonly AgentId[]
): void {
  if (preset === 'clear') {
    patchSyncDraft(draft, { targetAgents: [] })
    return
  }
  if (preset === 'all') {
    patchSyncDraft(draft, {
      targetAgents: AGENT_IDS.filter((agentId) => agentId !== draft.fromAgentId)
    })
    return
  }
  patchSyncDraft(draft, {
    targetAgents: differing.filter((agentId) => agentId !== draft.fromAgentId),
    conflictPolicy: 'overwrite'
  })
}

export function setSyncPolicy(draft: SyncDraft, policy: ConflictPolicy): void {
  patchSyncDraft(draft, { conflictPolicy: policy })
}

export function setSyncRenameTo(draft: SyncDraft, renameTo: string): void {
  patchSyncDraft(draft, { renameTo })
}

export function setSyncRemoveSource(draft: SyncDraft, removeSource: boolean): void {
  patchSyncDraft(draft, {
    removeSource,
    forceRemoveSource: removeSource ? draft.forceRemoveSource : false
  })
}

export function setSyncForceRemoveSource(draft: SyncDraft, forceRemoveSource: boolean): void {
  patchSyncDraft(draft, { forceRemoveSource })
}

/** 迁移被修改过的来源条目时必须显式覆盖漂移保护。 */
export function syncMoveBlocked(draft: SyncDraft): boolean {
  if (!draft.removeSource) return false
  if (draft.ownership === 'orca') return true
  return draft.ownership === 'mcp-market-modified' && !draft.forceRemoveSource
}

/** 执行 `mcp.sync`：逐目标结果 + 来源迁移反馈 + 重启提示，成功后刷新列表。 */
export async function runSync(draft: SyncDraft): Promise<void> {
  const sig = panelSignal
  const targets = draft.targetAgents.filter((agentId) => agentId !== draft.fromAgentId)
  if (targets.length === 0) {
    update(syncDraftAtom, (prev) =>
      prev && prev.key === draft.key
        ? { ...prev, error: '至少选择一个目标 Agent / Select at least one target agent' }
        : prev
    )
    return
  }
  if (syncMoveBlocked(draft)) {
    update(syncDraftAtom, (prev) =>
      prev && prev.key === draft.key
        ? {
            ...prev,
            error:
              draft.ownership === 'orca'
                ? 'Orca 托管条目只能复制，不能迁移 / Orca-managed entries can only be copied'
                : '来源条目已修改，请勾选强制迁移 / Check “Force move” first'
          }
        : prev
    )
    return
  }

  update(syncDraftAtom, (prev) =>
    prev && prev.key === draft.key ? { ...prev, busy: true, error: null, result: null } : prev
  )
  try {
    const renameTo = draft.renameTo.trim()
    const input: SyncInput = {
      fromAgentId: draft.fromAgentId,
      serverName: draft.serverName,
      targetAgents: targets,
      conflictPolicy: draft.conflictPolicy,
      ...(draft.conflictPolicy === 'rename' && renameTo ? { renameTo } : {}),
      ...(draft.removeSource ? { removeSource: true } : {}),
      ...(draft.removeSource && draft.forceRemoveSource ? { forceRemoveSource: true } : {})
    }
    const res = await plugin.request('mcp.sync', input)
    if (!isPanelActive(sig)) return
    announceRestart(res.requiresRestartAgents, 'sync')
    if (res.sourceRemoved || res.results.some((item) => item.status === 'installed')) {
      invalidateExportOutput()
    }
    if (res.sourceRemoved || res.sourceRemovalMessage) {
      set(syncNoticeAtom, {
        serverName: draft.serverName,
        fromAgentId: draft.fromAgentId,
        removed: res.sourceRemoved,
        backupId: res.sourceBackupId,
        message: res.sourceRemovalMessage
      })
    }
    update(syncDraftAtom, (prev) =>
      prev && prev.key === draft.key
        ? { ...prev, busy: false, result: res, error: null }
        : prev
    )
    // 来源被移除后该卡片会消失，抽屉随之收起并清理过期更新标记
    if (res.sourceRemoved) {
      set(syncDraftAtom, null)
      update(updateDraftAtom, (prev) => (prev && prev.key === draft.key ? null : prev))
      update(updatesAtom, (prev) =>
        prev
          ? {
              ...prev,
              candidates: prev.candidates.filter(
                (c) => !(c.agentId === draft.fromAgentId && c.serverName === draft.serverName)
              )
            }
          : prev
      )
    }
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    if (!isPanelActive(sig)) return
    update(syncDraftAtom, (prev) =>
      prev && prev.key === draft.key
        ? { ...prev, busy: false, error: errorMessage(err), result: null }
        : prev
    )
  }
}

export function dismissSyncNotice(): void {
  set(syncNoticeAtom, null)
}

// ---------------------------------------------------------------- 全局 mcpServers JSON 生成

/** 当前列表里所有已安装条目的选择键。 */
export function installedEntryKeys(data: ListInstalledOutput | null): string[] {
  return (data?.agents ?? []).flatMap((agent) =>
    agent.entries.map((entry) => entryKey(entry.agentId, entry.name))
  )
}

export function invalidateExportOutput(): void {
  exportToken += 1
  set(exportResultAtom, null)
  set(exportErrorAtom, null)
  set(exportSaveNoticeAtom, null)
}

export function toggleExportSelection(key: string, checked: boolean): void {
  update(exportSelectionAtom, (prev) => toggleInList(prev, key, checked))
  invalidateExportOutput()
}

export function selectAllForExport(data: ListInstalledOutput | null): void {
  set(exportSelectionAtom, installedEntryKeys(data))
  invalidateExportOutput()
}

export function clearExportSelection(): void {
  set(exportSelectionAtom, [])
  invalidateExportOutput()
}

/** 卡片上的“导出 JSON”：把该条目加入已选并展开生成器。 */
export function exportSingleEntry(entry: InstalledMcpEntry): void {
  const key = entryKey(entry.agentId, entry.name)
  update(exportSelectionAtom, (prev) => toggleInList(prev, key, true))
  set(exportPanelOpenAtom, true)
  invalidateExportOutput()
}

export function setExportIncludeSecrets(includeSecrets: boolean): void {
  set(exportIncludeSecretsAtom, includeSecrets)
  // 勾选状态变化后旧结果已不准确，清空以免误导
  invalidateExportOutput()
}

/** 依据当前勾选调用 `mcp.exportGlobalJson`；过期的选择项会被自动忽略。 */
export async function generateGlobalJson(data: ListInstalledOutput | null): Promise<void> {
  const sig = panelSignal
  const token = ++exportToken
  const valid = new Set(installedEntryKeys(data))
  const selections = read(exportSelectionAtom).filter((key) => valid.has(key))
  if (selections.length === 0) {
    set(exportResultAtom, null)
    set(exportErrorAtom, '请先勾选至少一个已安装条目 / Select at least one installed entry')
    return
  }
  set(exportBusyAtom, true)
  set(exportErrorAtom, null)
  set(exportSaveNoticeAtom, null)
  try {
    const input: ExportGlobalJsonInput = {
      selections: selections.map((key) => {
        const sep = key.indexOf('::')
        const agentId = sep >= 0 ? key.slice(0, sep) : key
        const serverName = sep >= 0 ? key.slice(sep + 2) : ''
        return { agentId: agentId as AgentId, serverName }
      }),
      includeSecrets: read(exportIncludeSecretsAtom)
    }
    const res = await plugin.request('mcp.exportGlobalJson', input)
    if (!isPanelActive(sig) || token !== exportToken) return
    set(exportResultAtom, res)
  } catch (err) {
    if (!isPanelActive(sig) || token !== exportToken) return
    set(exportErrorAtom, errorMessage(err))
    set(exportResultAtom, null)
  } finally {
    if (isPanelActive(sig) && token === exportToken) set(exportBusyAtom, false)
  }
}

/** 把生成结果交给 Orca 的保存对话框（需要一次点击手势）。 */
export async function saveGlobalJson(jsonText: string): Promise<void> {
  try {
    const res = await files.saveAs({
      suggestedName: 'orca-global-mcp.json',
      mimeType: 'application/json',
      data: jsonText
    })
    set(exportSaveNoticeAtom, res.status === 'saved' ? 'saved' : 'cancelled')
  } catch {
    set(exportSaveNoticeAtom, 'failed')
  }
}

// ---------------------------------------------------------------- P2 全局片段导出

export async function exportGlobalSnippet(snippet: string): Promise<void> {
  try {
    const res = await files.saveAs({
      suggestedName: 'orca-global-mcp.json',
      mimeType: 'application/json',
      data: snippet
    })
    set(exportNoticeAtom, res.status === 'saved' ? 'saved' : 'cancelled')
  } catch {
    set(exportNoticeAtom, 'failed')
  }
}

/** 从已安装条目生成一段可粘贴到 Orca 设置 → MCP 的 stdio/remote 片段。 */
export function buildGlobalSnippet(data: ListInstalledOutput | null): string {
  const managed = data?.agents
    .flatMap((agent) => agent.entries)
    .find((entry) => entry.ownership === 'mcp-market')
  const name = managed?.name ?? 'example-server'
  const config: Record<string, unknown> = {}
  if (managed) {
    if (managed.config.transport === 'stdio') {
      config.command = managed.config.command ?? '<command>'
      if (managed.config.args && managed.config.args.length > 0) config.args = managed.config.args
      if (managed.config.env && Object.keys(managed.config.env).length > 0) {
        config.env = managed.config.env
      }
    } else {
      config.url = managed.config.url ?? '<url>'
      if (managed.config.headers && Object.keys(managed.config.headers).length > 0) {
        config.headers = managed.config.headers
      }
    }
  } else {
    config.command = 'npx'
    config.args = ['-y', '@modelcontextprotocol/server-everything']
  }
  return JSON.stringify({ mcpServers: { [name]: config } }, null, 2)
}

// ---------------------------------------------------------------- 安装草稿

export function resolveDefaultTargets(
  installed: ListInstalledOutput | null,
  settings: PluginSettings | null
): AgentId[] {
  const active = installed?.activeHint?.runningAgents
    .map((agent) => agent.mappedAgentId)
    .find((id): id is AgentId => id !== null && id !== undefined)
  if (active) return [active]
  const declared = (settings?.defaultTargetAgents ?? []).filter((id): id is AgentId =>
    (AGENT_IDS as readonly string[]).includes(id)
  )
  return declared.length > 0 ? declared : ['codex']
}

function emptyManual(): ManualDraft {
  return {
    transport: 'stdio',
    command: '',
    args: '',
    url: '',
    env: [{ key: '', value: '', mode: 'literal' }],
    headers: []
  }
}

function baseDraft(
  mode: 'catalog' | 'manual',
  targets: AgentId[],
  policy: ConflictPolicy
): InstallerDraft {
  return {
    id: nextDraftId(),
    mode,
    source: 'manual',
    sourceId: '',
    title: '',
    version: null,
    details: null,
    detailsError: null,
    loadingDetails: false,
    transportId: '',
    serverName: '',
    targetAgents: targets,
    conflictPolicy: policy,
    renameTo: '',
    plan: null,
    planning: false,
    planError: null,
    installing: false,
    installError: null,
    result: null,
    secrets: {},
    manual: emptyManual()
  }
}

export function closeInstaller(): void {
  planToken += 1
  applyDraft(null)
}

/** 打开目录服务器的安装抽屉：先拉取详情（传输选项 + 字段），再自动做一次冲突预检查。 */
export async function openCatalogInstaller(
  item: {
    source: 'official-registry' | 'smithery'
    sourceId: string
    title: string
    suggestedName: string
    version: string | null
  },
  targets: AgentId[],
  policy: ConflictPolicy
): Promise<void> {
  const sig = panelSignal
  const draft: InstallerDraft = {
    ...baseDraft('catalog', targets, policy),
    source: item.source,
    sourceId: item.sourceId,
    title: item.title || item.suggestedName,
    serverName: item.suggestedName,
    version: item.version,
    loadingDetails: true
  }
  applyDraft(draft)

  try {
    const details = await plugin.request('mcp.serverDetails', {
      source: item.source,
      sourceId: item.sourceId
    })
    if (!isPanelActive(sig) || !activeDraftIs(draft.id)) return
    const latest = read(installerAtom)
    if (!latest || latest.id !== draft.id) return
    const preferred =
      details.transports.find((option) => option.transport === 'stdio') ?? details.transports[0]
    const withDetails: InstallerDraft = {
      ...latest,
      title: details.title || latest.title,
      version: details.version,
      loadingDetails: false,
      detailsError: null,
      transportId: preferred?.id ?? '',
      serverName: latest.serverName || details.suggestedName,
      secrets: preferred ? defaultSecretDrafts(preferred.fields) : {},
      details
    }
    applyDraft(withDetails)
    void replan(withDetails, true)
  } catch (err) {
    if (!isPanelActive(sig) || !activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id
        ? { ...prev, loadingDetails: false, detailsError: errorMessage(err) }
        : prev
    )
  }
}

export async function reloadDetails(draft: InstallerDraft): Promise<void> {
  if (draft.mode !== 'catalog' || draft.source === 'manual') return
  const sig = panelSignal
  applyDraft({ ...draft, loadingDetails: true, detailsError: null })
  try {
    const details = await plugin.request('mcp.serverDetails', {
      source: draft.source,
      sourceId: draft.sourceId
    })
    if (!isPanelActive(sig) || !activeDraftIs(draft.id)) return
    const latest = read(installerAtom)
    if (!latest || latest.id !== draft.id) return
    const preferred =
      details.transports.find((option) => option.id === latest.transportId) ??
      details.transports.find((option) => option.transport === 'stdio') ??
      details.transports[0]
    const next: InstallerDraft = {
      ...latest,
      details,
      loadingDetails: false,
      detailsError: null,
      transportId: preferred?.id ?? '',
      secrets: preferred ? defaultSecretDrafts(preferred.fields) : {}
    }
    applyDraft(next)
    void replan(next, true)
  } catch (err) {
    if (!isPanelActive(sig) || !activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id
        ? { ...prev, loadingDetails: false, detailsError: errorMessage(err) }
        : prev
    )
  }
}

/** 打开手动导入抽屉（Discover 页的“手动添加”），与目录安装走同一条预检查/安装管线。 */
export function openManualInstaller(targets: AgentId[], policy: ConflictPolicy): void {
  applyDraft({
    ...baseDraft('manual', targets, policy),
    title: '',
    source: 'manual',
    sourceId: '',
    serverName: ''
  })
}

/** 修改草稿；`replan` 为真时立即重新做一次（静默模式，未填完不报错）。 */
export function updateDraft(
  draft: InstallerDraft,
  patch: Partial<InstallerDraft>,
  options: { replan?: boolean } = {}
): void {
  const next = { ...draft, ...patch }
  applyDraft(next)
  if (options.replan) void replan(next, true)
}

/** 修改草稿，并在当前值有效时立即重新预检查。 */
export function replanNow(draft: InstallerDraft): void {
  void replan(draft, true)
}

export function selectedTransport(draft: InstallerDraft): CatalogTransportOption | null {
  if (!draft.details) return null
  return (
    draft.details.transports.find((option) => option.id === draft.transportId) ??
    draft.details.transports[0] ??
    null
  )
}

function secretFieldKey(field: McpFieldDescriptor): string {
  return `${field.target}:${field.key}`
}

function defaultSecretDraft(field: McpFieldDescriptor): SecretDraft {
  const useEnvRef = Boolean(field.suggestedEnvVar) || (field.isSecret && field.target === 'env')
  return {
    mode: useEnvRef ? 'envRef' : 'literal',
    value: useEnvRef ? (field.suggestedEnvVar ?? envVarName(field.key)) : (field.defaultValue ?? '')
  }
}

export function defaultSecretDrafts(
  fields: readonly McpFieldDescriptor[]
): Record<string, SecretDraft> {
  const out: Record<string, SecretDraft> = {}
  for (const field of fields) out[secretFieldKey(field)] = defaultSecretDraft(field)
  return out
}

export function secretKeyOf(field: McpFieldDescriptor): string {
  return secretFieldKey(field)
}

/** 校验并组装字段级敏感输入；envRef 留空时按字段键名推导变量名。 */
function buildFieldSecrets(
  fields: readonly McpFieldDescriptor[],
  drafts: Record<string, SecretDraft>
): { secrets: McpSecretInput[]; issue?: DraftIssue } {
  const secrets: McpSecretInput[] = []
  const missing: string[] = []
  for (const field of fields) {
    const entry = drafts[secretFieldKey(field)] ?? defaultSecretDraft(field)
    const raw = entry.value.trim()
    if (entry.mode === 'literal' && raw === '') {
      if (field.required) missing.push(field.key)
      continue
    }
    const value = entry.mode === 'envRef' ? (raw || envVarName(field.key)) : raw
    secrets.push({
      target: field.target,
      key: field.key,
      mode: entry.mode,
      value,
      ...(field.valueTemplate ? { valueTemplate: field.valueTemplate } : {})
    })
  }
  if (missing.length > 0) {
    return { secrets, issue: { code: 'secret-required', detail: missing.join(', ') } }
  }
  return { secrets }
}

function classifyPairs(
  pairs: readonly PairDraft[],
  target: 'env' | 'header'
): { plain: Record<string, string>; secrets: McpSecretInput[]; issue?: DraftIssue } {
  const plain: Record<string, string> = {}
  const secrets: McpSecretInput[] = []
  const missing: string[] = []
  for (const pair of pairs) {
    const key = pair.key.trim()
    const raw = pair.value.trim()
    if (!key && !raw) continue
    if (!key) return { plain, secrets, issue: { code: 'request', detail: 'pair-key' } }
    if (pair.mode === 'envRef') {
      secrets.push({ target, key, mode: 'envRef', value: raw || envVarName(key) })
      continue
    }
    if (looksSecretKey(key)) {
      if (!raw) {
        missing.push(key)
        continue
      }
      secrets.push({ target, key, mode: 'literal', value: raw })
      continue
    }
    if (raw) plain[key] = raw
  }
  if (missing.length > 0) {
    return { plain, secrets, issue: { code: 'secret-required', detail: missing.join(', ') } }
  }
  return { plain, secrets }
}

/** 把草稿转成 Worker 的安装载荷；不完整时返回可直接展示的问题码。 */
export function buildInstallPayload(
  draft: InstallerDraft
): { payload: InstallPayload } | { issue: DraftIssue } {
  const name = draft.serverName.trim()
  if (!name) return { issue: { code: 'name-required' } }
  const targets = draft.targetAgents.filter((id): id is AgentId =>
    (AGENT_IDS as readonly string[]).includes(id)
  )
  if (targets.length === 0) return { issue: { code: 'targets-required' } }

  let spec: McpServerConfigSpec
  let secrets: McpSecretInput[]

  if (draft.mode === 'manual') {
    const manual = draft.manual
    if (manual.transport === 'stdio') {
      if (!manual.command.trim()) return { issue: { code: 'command-required' } }
      spec = {
        transport: 'stdio',
        command: manual.command.trim(),
        args: splitArgs(manual.args)
      }
    } else {
      if (!manual.url.trim()) return { issue: { code: 'url-required' } }
      spec = { transport: manual.transport, url: manual.url.trim() }
    }
    const env = classifyPairs(manual.env, 'env')
    if (env.issue) return { issue: env.issue }
    const headers = classifyPairs(manual.headers, 'header')
    if (headers.issue) return { issue: headers.issue }
    if (Object.keys(env.plain).length > 0) spec.env = env.plain
    if (Object.keys(headers.plain).length > 0) spec.headers = headers.plain
    secrets = [...env.secrets, ...headers.secrets]
  } else {
    const option = selectedTransport(draft)
    if (!option) return { issue: { code: 'request', detail: 'transport' } }
    spec = { ...option.spec }
    const built = buildFieldSecrets(option.fields, draft.secrets)
    if (built.issue) return { issue: built.issue }
    secrets = built.secrets
  }

  const renameTo = draft.renameTo.trim()
  return {
    payload: {
      serverName: name,
      source: draft.source,
      sourceId: draft.sourceId,
      version: draft.version,
      spec,
      ...(secrets.length > 0 ? { secrets } : {}),
      targetAgents: targets,
      conflictPolicy: draft.conflictPolicy,
      ...(draft.conflictPolicy === 'rename' && renameTo ? { renameTo } : {})
    }
  }
}

/** 执行预检查；`silent` 用于输入过程中的自动检查（未填完不打扰用户）。 */
export async function replan(draft: InstallerDraft, silent = false): Promise<void> {
  const sig = panelSignal
  const token = ++planToken
  const built = buildInstallPayload(draft)
  if ('issue' in built) {
    if (silent) {
      if (activeDraftIs(draft.id)) applyDraft({ ...draft, plan: null, planning: false, planError: null })
      return
    }
    if (activeDraftIs(draft.id)) {
      applyDraft({ ...draft, plan: null, planning: false, planError: built.issue })
    }
    return
  }

  applyDraft({ ...draft, planning: true, planError: null })
  try {
    const plan = await plugin.request('mcp.planInstall', built.payload)
    if (!isPanelActive(sig) || token !== planToken || !activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id ? { ...prev, plan, planning: false, planError: null } : prev
    )
  } catch (err) {
    if (!isPanelActive(sig) || token !== planToken || !activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id
        ? {
            ...prev,
            plan: null,
            planning: false,
            planError: { code: 'request' as const, detail: errorMessage(err) }
          }
        : prev
    )
  }
}

/** 确认安装：再次复用同一份载荷，成功后刷新已安装列表并提示需要重启的 Agent。 */
export async function submitInstall(draft: InstallerDraft): Promise<void> {
  const sig = panelSignal
  const built = buildInstallPayload(draft)
  if ('issue' in built) {
    applyDraft({ ...draft, installError: built.issue })
    return
  }
  applyDraft({ ...draft, installing: true, installError: null, result: null })
  try {
    const result = await plugin.request('mcp.install', built.payload)
    if (!isPanelActive(sig) || !activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id ? { ...prev, installing: false, result } : prev
    )
    if (result.requiresRestartAgents.length > 0) {
      invalidateExportOutput()
    }
    announceRestart(result.requiresRestartAgents, 'install')
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    if (!isPanelActive(sig) || !activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id
        ? {
            ...prev,
            installing: false,
            installError: { code: 'request' as const, detail: errorMessage(err) }
          }
        : prev
    )
  }
}
