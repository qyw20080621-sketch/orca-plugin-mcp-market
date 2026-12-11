// 面板 <-> Worker 强类型通信契约：由 src/panel.tsx 与 src/worker.ts 共享读取。
export {}

/** 支持管理的 8 个本地 Agent 标识 */
export type AgentId =
  | 'codex'
  | 'grok'
  | 'cursor'
  | 'opencode'
  | 'codebuddy'
  | 'copilot'
  | 'antigravity'
  | 'dsh'

export const AGENT_IDS: readonly AgentId[] = [
  'codex',
  'grok',
  'cursor',
  'opencode',
  'codebuddy',
  'copilot',
  'antigravity',
  'dsh'
] as const

export type ConfigFormat = 'toml' | 'json' | 'yaml'

export interface AgentDescriptor {
  id: AgentId
  displayName: string
  format: ConfigFormat
  /** 相对于用户主目录的默认配置路径展示文本 */
  relativeConfigPath: string
}

export type TransportKind = 'stdio' | 'http' | 'sse'

/** 规范化后的 MCP Server 运行配置（不含任何私有扩展字段） */
export interface McpServerConfigSpec {
  transport: TransportKind
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export type McpSecretFieldMode = 'envRef' | 'literal'

/** 安装/更新时用户针对敏感字段提供的配置模式与值 */
export interface McpSecretInput {
  target: 'env' | 'header'
  key: string
  /** envRef: 写入 ${VAR_NAME} 引用；literal: 用户显式确认写入目标配置文件，台账仅存脱敏哈希 */
  mode: McpSecretFieldMode
  /** mode=envRef 时为环境变量名；mode=literal 时为用户提供的字面值 */
  value: string
  /** 可选模板（如 "Bearer {value}"），用于组装 header 等字段 */
  valueTemplate?: string
}

/** 详情页展示给 UI 的环境变量或 Header 字段描述 */
export interface McpFieldDescriptor {
  target: 'env' | 'header'
  key: string
  description?: string
  required: boolean
  isSecret: boolean
  defaultValue?: string
  /** 如 "Bearer {smithery_api_key}" */
  valueTemplate?: string
  suggestedEnvVar?: string
}

/** 已安装条目的归属标签 */
export type OwnershipKind =
  | 'mcp-market'
  | 'mcp-market-modified'
  | 'orca'
  | 'manual'

export type RegistrySource = 'official-registry' | 'smithery' | 'manual'

export interface InstalledMcpEntry {
  agentId: AgentId
  name: string
  ownership: OwnershipKind
  /** 返回给面板的配置已对敏感字面值脱敏（${VAR} 环境变量引用保持原样） */
  config: McpServerConfigSpec
  hasSecrets: boolean
  source?: RegistrySource
  sourceId?: string
  version?: string | null
  installedAt?: number
  updatedAt?: number
  /** 原始配置规范化后的 SHA-256 指纹（不暴露任何明文密钥），用于跨 Agent 比较配置是否一致 */
  configFingerprint?: string
  /** DSH 等配置中保留的原始条目 id */
  originalId?: string
  disabled?: boolean
}

export interface AgentInstallScanResult {
  agentId: AgentId
  displayName: string
  format: ConfigFormat
  configPath: string
  exists: boolean
  entries: InstalledMcpEntry[]
  parseError?: string
}

export interface ActiveAgentHint {
  workspaceId?: string
  workspaceName?: string
  runningAgents: {
    agent: string | null
    mappedAgentId: AgentId | null
    state: 'working' | 'blocked' | 'waiting' | 'done'
    title: string | null
  }[]
}

export interface ListInstalledOutput {
  agents: AgentInstallScanResult[]
  activeHint: ActiveAgentHint | null
  totalInstalled: number
  managedCount: number
}

export type SearchSourceFilter = 'all' | 'official-registry' | 'smithery'
export type SortMode = 'relevance' | 'popular' | 'updated' | 'name'

export interface SearchInput {
  query?: string
  source?: SearchSourceFilter
  sort?: SortMode
  limit?: number
  cursor?: string
  page?: number
}

/** 透明可信度信号（不把 registry status === 'active' 误标为官方认证） */
export interface TrustSignals {
  namespace: string
  isReverseDnsNamespace: boolean
  registryStatus?: string
  repositoryUrl?: string
  websiteUrl?: string
  verifiedOnSmithery?: boolean
  useCount?: number
}

export interface CatalogTransportOption {
  id: string
  label: string
  transport: TransportKind
  spec: McpServerConfigSpec
  fields: McpFieldDescriptor[]
  packageType?: 'npm' | 'pypi' | 'oci' | 'remote'
  packageIdentifier?: string
}

export interface CatalogServerSummary {
  source: Exclude<RegistrySource, 'manual'>
  sourceId: string
  suggestedName: string
  title: string
  description: string
  version: string | null
  transportTypes: TransportKind[]
  trust: TrustSignals
  updatedAt?: string
  iconUrl?: string
  hasRequiredSecrets: boolean
}

export interface CatalogServerDetails extends CatalogServerSummary {
  transports: CatalogTransportOption[]
  readmeHint?: string
}

export interface SearchOutput {
  items: CatalogServerSummary[]
  nextCursor?: string
  nextPage?: number
  warnings: string[]
}

export interface ServerDetailsInput {
  source: Exclude<RegistrySource, 'manual'>
  sourceId: string
}

export type ConflictKind =
  | 'none'
  | 'orca-managed'
  | 'exists-managed'
  | 'exists-manual'

export type ConflictPolicy = 'skip' | 'rename' | 'overwrite'

export interface InstallPayload {
  serverName: string
  source: RegistrySource
  sourceId: string
  version?: string | null
  spec: McpServerConfigSpec
  secrets?: McpSecretInput[]
  targetAgents: AgentId[]
  conflictPolicy?: ConflictPolicy
  /** 当 conflictPolicy='rename' 且发生同名冲突时使用的新名称 */
  renameTo?: string
}

export interface InstallPlanItem {
  agentId: AgentId
  configPath: string
  requestedName: string
  resolvedName: string
  conflict: ConflictKind
  action: 'create' | 'overwrite' | 'rename' | 'skip' | 'blocked'
  reason?: string
  /** 写入前的脱敏配置（若原条目存在） */
  before?: McpServerConfigSpec | null
  /** 写入后的脱敏预览配置 */
  after: McpServerConfigSpec
}

export interface PlanInstallOutput {
  items: InstallPlanItem[]
  hasConflicts: boolean
  hasBlocked: boolean
}

export interface InstallResultItem {
  agentId: AgentId
  serverName: string
  status: 'installed' | 'skipped' | 'blocked' | 'failed'
  conflict: ConflictKind
  backupId?: string
  error?: string
}

export interface InstallOutput {
  results: InstallResultItem[]
  requiresRestartAgents: AgentId[]
}

export interface UninstallInput {
  agentId: AgentId
  serverName: string
  /** 当条目为 mcp-market-modified（发生漂移）时，必须显式传 force: true 才允许卸载 */
  force?: boolean
}

export interface UninstallOutput {
  removed: boolean
  agentId: AgentId
  serverName: string
  backupId?: string
  reason?: string
  requiresRestartAgents: AgentId[]
}

export interface UpdateDiffField {
  field: 'version' | 'transport' | 'command' | 'args' | 'url' | 'env' | 'headers'
  before: string
  after: string
}

export interface UpdateCandidate {
  agentId: AgentId
  serverName: string
  source: Exclude<RegistrySource, 'manual'>
  sourceId: string
  currentVersion: string | null
  latestVersion: string | null
  hasChanges: boolean
  diff: UpdateDiffField[]
  latestOption?: CatalogTransportOption
  warnings?: string[]
}

export interface CheckUpdatesInput {
  agentId?: AgentId
  serverName?: string
}

export interface CheckUpdatesOutput {
  candidates: UpdateCandidate[]
  warnings: string[]
}

export interface ApplyUpdateInput {
  agentId: AgentId
  serverName: string
  /** 可选：若更新引入新敏感字段或用户需替换，传入 secrets */
  secrets?: McpSecretInput[]
  /** 可选：指定要升级到的传输选项索引/id */
  transportId?: string
}

export interface ApplyUpdateOutput {
  updated: boolean
  agentId: AgentId
  serverName: string
  fromVersion: string | null
  toVersion: string | null
  backupId?: string
  reason?: string
  requiresRestartAgents: AgentId[]
}

export interface BackupRecord {
  id: string
  agentId: AgentId
  targetPath: string
  serverName: string
  reason: 'install' | 'overwrite' | 'uninstall' | 'update' | 'restore' | 'move' | 'sync'
  existedBefore: boolean
  createdAt: number
}

export interface ListBackupsOutput {
  backups: BackupRecord[]
}

export interface RestoreBackupInput {
  backupId: string
}

export interface RestoreBackupOutput {
  restored: boolean
  agentId: AgentId
  targetPath: string
  safetyBackupId?: string
  requiresRestartAgents: AgentId[]
}

export interface PluginSettings {
  enableOfficialRegistry: boolean
  enableSmithery: boolean
  defaultSort: SortMode
  defaultConflictPolicy: ConflictPolicy
  defaultTargetAgents: AgentId[]
}

export type McpMutationKind =
  | 'install'
  | 'uninstall'
  | 'update'
  | 'restore'
  | 'sync'
  | 'settings'

export interface SyncInput {
  fromAgentId: AgentId
  serverName: string
  targetAgents: AgentId[]
  conflictPolicy?: ConflictPolicy
  renameTo?: string
  removeSource?: boolean
  forceRemoveSource?: boolean
}

export interface SyncOutput {
  results: InstallResultItem[]
  sourceRemoved: boolean
  sourceBackupId: string | null
  sourceRemovalMessage: string | null
  requiresRestartAgents: AgentId[]
}

export interface ExportGlobalJsonSelection {
  agentId: AgentId
  serverName: string
}

export interface ExportGlobalJsonInput {
  selections: ExportGlobalJsonSelection[]
  includeSecrets?: boolean
}

export interface ExportGlobalJsonOutput {
  jsonText: string
  serverCount: number
  hasRedactedSecrets: boolean
  redactedEnvVars: string[]
  conflicts: string[]
  warnings: string[]
}

export interface McpChangedEvent {
  kind: McpMutationKind
  agents: AgentId[]
  requiresRestartAgents: AgentId[]
  timestamp: number
}

declare module 'orca' {
  interface PluginRequests {
    /** 扫描所有 8 个本地 Agent 的 MCP 配置，结合台账标记归属并附带当前活跃 Agent 提示 */
    'mcp.listInstalled': { output: ListInstalledOutput }
    /** 从 Official MCP Registry v0.1 与 Smithery 检索 MCP Server */
    'mcp.search': { input: SearchInput | undefined; output: SearchOutput }
    /** 获取单个 MCP Server 的完整安装传输选项与所需环境变量/Header 描述 */
    'mcp.serverDetails': { input: ServerDetailsInput; output: CatalogServerDetails }
    /** 安装前预检查冲突并生成脱敏 diff 预览 */
    'mcp.planInstall': { input: InstallPayload; output: PlanInstallOutput }
    /** 执行多 Agent 原子安装（自动备份、写入台账、返回需重启会话的 Agent 列表） */
    'mcp.install': { input: InstallPayload; output: InstallOutput }
    /** 卸载指定 Agent 上的 MCP 条目（Orca 托管块始终禁止卸载；发生哈希漂移需 force: true） */
    'mcp.uninstall': { input: UninstallInput; output: UninstallOutput }
    /** 将指定 Agent 的 MCP 条目同步（复制或迁移）到其他 Agent */
    'mcp.sync': { input: SyncInput; output: SyncOutput }
    /** 将选中的一个或多个 Agent 条目合并导出为标准全局 mcpServers JSON */
    'mcp.exportGlobalJson': { input: ExportGlobalJsonInput; output: ExportGlobalJsonOutput }
    /** 检查台账记录的远程来源条目是否有新版本或配置变更 */
    'mcp.checkUpdates': { input: CheckUpdatesInput | undefined; output: CheckUpdatesOutput }
    /** 应用单个条目的更新（自动备份并更新台账） */
    'mcp.applyUpdate': { input: ApplyUpdateInput; output: ApplyUpdateOutput }
    /** 列出插件私有存储中的历史备份记录 */
    'mcp.listBackups': { output: ListBackupsOutput }
    /** 从指定备份恢复目标 Agent 配置文件 */
    'mcp.restoreBackup': { input: RestoreBackupInput; output: RestoreBackupOutput }
    /** 读取插件设置 */
    'mcp.getSettings': { output: PluginSettings }
    /** 更新插件设置 */
    'mcp.updateSettings': { input: Partial<PluginSettings>; output: PluginSettings }
  }

  interface PluginPanelEvents {
    /** 任一状态变更后广播给所有已打开的面板 */
    'mcp.changed': McpChangedEvent
  }
}
