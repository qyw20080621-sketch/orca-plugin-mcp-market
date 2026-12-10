// 面板状态与 Worker 交互层：所有 atom 均为模块级，面板重挂载时回到初始值。
// 约定：只有事件处理器 / 异步回调才调用 set/update（渲染期只读）。
import { atom, files, plugin, set, update } from 'orca'
import {
  AGENT_IDS,
  type AgentId,
  type BackupRecord,
  type CatalogServerDetails,
  type CatalogTransportOption,
  type CheckUpdatesOutput,
  type ConflictPolicy,
  type InstallOutput,
  type InstallPayload,
  type ListInstalledOutput,
  type McpFieldDescriptor,
  type McpMutationKind,
  type McpSecretFieldMode,
  type McpSecretInput,
  type McpServerConfigSpec,
  type PlanInstallOutput,
  type PluginSettings,
  type SearchOutput,
  type SearchSourceFilter,
  type SortMode,
  type TransportKind,
  type UpdateCandidate
} from '../protocol.ts'
import { envVarName, looksSecretKey, splitArgs } from './i18n.ts'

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

// ---------------------------------------------------------------- 安装草稿

export const installerAtom = atom<InstallerDraft | null>(null)

let draftSeq = 0
let currentDraftId: string | null = null
let planToken = 0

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
  set(installedLoadingAtom, true)
  try {
    const out = await plugin.request('mcp.listInstalled')
    set(installedAtom, out)
    set(installedErrorAtom, null)
  } catch (err) {
    set(installedErrorAtom, errorMessage(err))
  } finally {
    set(installedLoadingAtom, false)
  }
}

export async function loadSettings(): Promise<void> {
  try {
    const out = await plugin.request('mcp.getSettings')
    set(settingsAtom, out)
    set(settingsErrorAtom, null)
  } catch (err) {
    set(settingsErrorAtom, errorMessage(err))
  }
}

export async function loadBackups(): Promise<void> {
  set(backupsLoadingAtom, true)
  try {
    const out = await plugin.request('mcp.listBackups')
    set(backupsAtom, out.backups)
    set(backupsErrorAtom, null)
  } catch (err) {
    set(backupsErrorAtom, errorMessage(err))
  } finally {
    set(backupsLoadingAtom, false)
  }
}

export async function patchSettings(patch: Partial<PluginSettings>): Promise<void> {
  set(settingsBusyAtom, true)
  set(settingsErrorAtom, null)
  try {
    const next = await plugin.request('mcp.updateSettings', patch)
    set(settingsAtom, next)
  } catch (err) {
    set(settingsErrorAtom, errorMessage(err))
  } finally {
    set(settingsBusyAtom, false)
  }
}

export async function runSearch(
  query: string,
  source: SearchSourceFilter,
  sort: SortMode
): Promise<void> {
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
    set(searchAtom, out)
  } catch (err) {
    set(searchErrorAtom, errorMessage(err))
    set(searchAtom, null)
  } finally {
    set(searchLoadingAtom, false)
  }
}

/** Discover 首次打开时的“浏览”兜底检索（由 Worker 使用设置里的默认排序）。 */
export async function browseCatalog(): Promise<void> {
  set(searchLoadingAtom, true)
  set(searchErrorAtom, null)
  try {
    const out = await plugin.request('mcp.search', { source: 'all', limit: 20 })
    set(searchAtom, out)
  } catch (err) {
    set(searchErrorAtom, errorMessage(err))
  } finally {
    set(searchLoadingAtom, false)
  }
}

export async function runCheckUpdates(): Promise<void> {
  set(updatesLoadingAtom, true)
  set(updatesErrorAtom, null)
  try {
    const out = await plugin.request('mcp.checkUpdates', {})
    set(updatesAtom, out)
    const changed = out.candidates.filter((candidate) => candidate.hasChanges)
    const [single] = changed
    if (changed.length === 1 && single) {
      // 只有一项更新时直接展开差异视图，减少一次点击
      set(updateDraftAtom, makeUpdateDraft(single))
    }
  } catch (err) {
    set(updatesErrorAtom, errorMessage(err))
  } finally {
    set(updatesLoadingAtom, false)
  }
}

// ---------------------------------------------------------------- 更新

function makeUpdateDraft(candidate: UpdateCandidate): UpdateDraft {
  return {
    key: entryKey(candidate.agentId, candidate.serverName),
    agentId: candidate.agentId,
    serverName: candidate.serverName,
    candidate,
    secrets: defaultSecretDrafts(candidate.latestOption?.fields ?? [])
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
  set(updateDraftAtom, { ...draft, secrets: next })
}

export async function applyUpdate(draft: UpdateDraft): Promise<void> {
  const fields = draft.candidate.latestOption?.fields ?? []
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
      ...(built.secrets.length > 0 ? { secrets: built.secrets } : {})
    })
    announceRestart(res.requiresRestartAgents, 'update')
    set(updateResultAtom, {
      key: draft.key,
      status: res.updated ? 'updated' : 'failed',
      toVersion: res.toVersion
    })
    if (res.updated) {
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
    set(updateResultAtom, { key: draft.key, status: 'failed', message: errorMessage(err) })
  } finally {
    set(updateBusyAtom, false)
  }
}

// ---------------------------------------------------------------- 卸载 / 恢复

export async function uninstallEntry(
  agentId: AgentId,
  serverName: string,
  force = false
): Promise<void> {
  const key = entryKey(agentId, serverName)
  set(uninstallBusyAtom, key)
  set(uninstallResultAtom, null)
  try {
    const res = await plugin.request('mcp.uninstall', {
      agentId,
      serverName,
      ...(force ? { force: true } : {})
    })
    set(uninstallConfirmAtom, null)
    set(uninstallDriftAtom, null)
    announceRestart(res.requiresRestartAgents, 'uninstall')
    set(uninstallResultAtom, {
      key,
      status: res.removed ? 'removed' : 'skipped',
      reason: res.reason
    })
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    set(uninstallResultAtom, { key, status: 'failed', message: errorMessage(err) })
  } finally {
    set(uninstallBusyAtom, null)
  }
}

export async function restoreBackup(backupId: string): Promise<void> {
  set(restoreBusyAtom, backupId)
  set(restoreResultAtom, null)
  try {
    const res = await plugin.request('mcp.restoreBackup', { backupId })
    set(restoreConfirmAtom, null)
    announceRestart(res.requiresRestartAgents, 'restore')
    set(restoreResultAtom, { backupId, status: 'restored' })
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    set(restoreResultAtom, { backupId, status: 'failed', message: errorMessage(err) })
  } finally {
    set(restoreBusyAtom, null)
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
    if (!activeDraftIs(draft.id)) return
    const preferred =
      details.transports.find((option) => option.transport === 'stdio') ?? details.transports[0]
    const withDetails: InstallerDraft = {
      ...draft,
      title: details.title || draft.title,
      version: details.version,
      loadingDetails: false,
      detailsError: null,
      transportId: preferred?.id ?? '',
      serverName: draft.serverName || details.suggestedName,
      secrets: preferred ? defaultSecretDrafts(preferred.fields) : {},
      details
    }
    applyDraft(withDetails)
    void replan(withDetails, true)
  } catch (err) {
    if (!activeDraftIs(draft.id)) return
    applyDraft({ ...draft, loadingDetails: false, detailsError: errorMessage(err) })
  }
}

export async function reloadDetails(draft: InstallerDraft): Promise<void> {
  if (draft.mode !== 'catalog' || draft.source === 'manual') return
  applyDraft({ ...draft, loadingDetails: true, detailsError: null })
  try {
    const details = await plugin.request('mcp.serverDetails', {
      source: draft.source,
      sourceId: draft.sourceId
    })
    if (!activeDraftIs(draft.id)) return
    const preferred =
      details.transports.find((option) => option.id === draft.transportId) ??
      details.transports.find((option) => option.transport === 'stdio') ??
      details.transports[0]
    const next: InstallerDraft = {
      ...draft,
      details,
      loadingDetails: false,
      detailsError: null,
      transportId: preferred?.id ?? '',
      secrets: preferred ? defaultSecretDrafts(preferred.fields) : {}
    }
    applyDraft(next)
    void replan(next, true)
  } catch (err) {
    if (!activeDraftIs(draft.id)) return
    applyDraft({ ...draft, loadingDetails: false, detailsError: errorMessage(err) })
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

  const token = ++planToken
  applyDraft({ ...draft, planning: true, planError: null })
  try {
    const plan = await plugin.request('mcp.planInstall', built.payload)
    if (token !== planToken || !activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id ? { ...prev, plan, planning: false, planError: null } : prev
    )
  } catch (err) {
    if (token !== planToken || !activeDraftIs(draft.id)) return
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
  const built = buildInstallPayload(draft)
  if ('issue' in built) {
    applyDraft({ ...draft, installError: built.issue })
    return
  }
  applyDraft({ ...draft, installing: true, installError: null, result: null })
  try {
    const result = await plugin.request('mcp.install', built.payload)
    if (!activeDraftIs(draft.id)) return
    update(installerAtom, (prev) =>
      prev && prev.id === draft.id ? { ...prev, installing: false, result } : prev
    )
    announceRestart(result.requiresRestartAgents, 'install')
    await Promise.all([loadInstalled(), loadBackups()])
  } catch (err) {
    if (!activeDraftIs(draft.id)) return
    applyDraft({ ...draft, installing: false, installError: { code: 'request', detail: errorMessage(err) } })
  }
}
